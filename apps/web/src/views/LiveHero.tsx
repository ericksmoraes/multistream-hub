import { useEffect, useRef, useState } from "react";
import { api, duration, fmtViewers, type Status } from "../api";
import { IBroadcast, IClock, IPlay, IStop } from "../icons";
import { useCan } from "../role";
import { Sparkline } from "../ui";

function since(iso: string | null | undefined): number { return iso ? Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000)) : 0; }
function hms(s: number): string { return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, "0")).join(":"); }
const IPause = () => <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" /><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" /></svg>;
const ISpark = () => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></svg>;
const IEye = () => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" /><circle cx="12" cy="12" r="3" /></svg>;
const IRobot = () => <svg width="92" height="92" viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id="rbg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#8b5cf6" /><stop offset="1" stopColor="#22d3ee" /></linearGradient></defs><rect x="14" y="18" width="36" height="28" rx="12" fill="url(#rbg)" opacity=".9" /><circle cx="26" cy="32" r="4.5" fill="#0b1124" /><circle cx="38" cy="32" r="4.5" fill="#0b1124" /><circle cx="26" cy="32" r="2" fill="#22d3ee" /><circle cx="38" cy="32" r="2" fill="#22d3ee" /><path d="M32 10v8" stroke="#8b5cf6" strokeWidth="3" strokeLinecap="round" /><circle cx="32" cy="8" r="3" fill="#22d3ee" /><rect x="22" y="48" width="20" height="8" rx="4" fill="#4c1d95" /></svg>;

/** Topo do painel no estilo "Transmissão Ativa": estado, tempo, bitrate e FPS reais, gráfico e controles. */
export function LiveHero({ status }: { status: Status }) {
  const can = useCan();
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const series = useRef<number[]>([]);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const br = status.source.bitrateKbps ?? null;
  useEffect(() => { if (br !== null) series.current = [...series.current.slice(-89), br]; }, [br, status]);

  const { armed, live, source } = status;
  const paused = !!status.paused;
  const title = paused ? "Transmissão em pausa" : live ? "Transmissão Ativa" : armed ? "Aguardando o OBS" : status.test ? "Live Test em andamento" : "Fora do ar";
  const pill = paused ? { t: "PAUSADO", c: "pill-warn" } : live ? { t: "AO VIVO", c: "pill-live" } : armed ? { t: "ARMADO", c: "pill-warn" } : { t: "OFFLINE", c: "pill-off" };

  async function act(path: string, q?: string) {
    if (q && !confirm(q)) return;
    setBusy(true); setMsg(null);
    try { await api("POST", path); } catch (e) { alert((e as Error).message); } finally { setBusy(false); }
  }
  async function cut(sec: number) {
    setMenu(false); setBusy(true); setMsg("Gerando o corte…");
    try { const c = await api<{ title: string }>("POST", "/engine/clips", { lastSeconds: sec }); setMsg(`Corte pronto: ${c.title}. Veja em Corte Automático.`); }
    catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  }
  function play() {
    const bad = status.destinations.filter((d) => d.enabled && !d.flaggedDuplicate && d.health?.status === "unreachable").map((d) => d.name);
    void act("/engine/arm", `Iniciar? Os destinos habilitados começam a transmitir assim que o OBS publicar.${status.test ? "\n\nO Live Test em andamento será encerrado." : ""}${bad.length ? `\n\nAtenção: ${bad.join(", ")} não respondeu na última verificação.` : ""}`);
  }

  return (
    <div className="hero2">
      <section className="live2">
        <div className="live2-main">
          <div className="live2-icon"><IBroadcast size={64} /></div>
          <div className="live2-body">
            <h1>{title} <span className={`pill ${pill.c}`}><i />{pill.t}</span></h1>
            <div className="live2-stats num">
              <span><IClock size={18} /> {hms(since(paused ? status.pausedSince : status.liveSince))}</span>
              <span className="sep2" />
              <span>Bitrate: <b>{br !== null ? `${(br / 1000).toFixed(1)} Mbps` : "–"}</b></span>
              <span className="sep2" />
              <span>FPS: <b>{source.fps ? Math.round(source.fps) : "–"}</b></span>
              {source.width && <><span className="sep2" /><span className="muted">{source.width}×{source.height}</span></>}
            </div>
            <Sparkline values={series.current} />
          </div>
        </div>
        {can("operator") && (
          <div className="live2-actions">
            {!armed && <button className="btn-play" disabled={busy} onClick={play}><IPlay size={16} /> Play</button>}
            {armed && (paused
              ? <button className="btn-ghost" disabled={busy || !source.ready} title={source.ready ? "" : "O OBS precisa estar publicando"} onClick={() => void act("/engine/resume")}><IPlay size={16} /> Voltar</button>
              : <button className="btn-ghost" disabled={busy || !live} onClick={() => void act("/engine/pause", "Pausar? As plataformas passam a mostrar a tela de intervalo; a live continua aberta.")}><IPause /> Pausar</button>)}
            {armed && <button className="btn-danger" disabled={busy} onClick={() => void act("/engine/disarm", live ? "Encerrar a transmissão para todos os destinos?" : "Encerrar?")}><IStop size={16} /> Encerrar</button>}
            <div className="usermenu">
              <button className="btn-ghost" disabled={busy || !status.ai?.recording} title={status.ai?.recording ? "" : "Disponível durante a live (gravação ativa)"} onClick={() => setMenu(!menu)}><ISpark /> Corte IA ▾</button>
              {menu && (
                <div className="menu">
                  {[30, 60, 120].map((s) => <button key={s} onClick={() => void cut(s)}>Cortar os últimos {s < 60 ? `${s} s` : `${s / 60} min`}</button>)}
                  <a href="#corte">Ver cortes</a>
                </div>
              )}
            </div>
          </div>
        )}
        {msg && <p className="small muted live2-msg" role="status">{msg}</p>}
      </section>
      <Preview status={status} />
      <AiCard status={status} />
    </div>
  );
}

function Preview({ status }: { status: Status }) {
  const { source, live } = status;
  const hasSignal = source.ready || status.test?.source === "synthetic" || !!status.paused;
  const [tick, setTick] = useState(0);
  const [ok, setOk] = useState(false);
  useEffect(() => {
    if (!hasSignal) { setOk(false); return; }
    const t = setInterval(() => setTick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, [hasSignal]);
  const a = status.audience;
  const tip = a?.destinations.map((d) => `${d.name}: ${d.status === "ok" ? fmtViewers(d.viewers ?? 0) : { offline: "fora do ar", unsupported: "sem contagem", no_channel: "canal não configurado", no_credentials: "sem credencial", error: d.message ?? "erro" }[d.status as Exclude<typeof d.status, "ok">]}`).join("\n");
  return (
    <div className={`preview2${ok && hasSignal ? " has-img" : ""}`}>
      {hasSignal && <img src={`/api/engine/preview.jpg?t=${tick}`} alt="Tela do OBS" onLoad={() => setOk(true)} onError={() => setOk(false)} />}
      {live && <span className="badge-live">{status.paused ? "PAUSA" : "LIVE"}</span>}
      {(!ok || !hasSignal) && (
        <div className="preview2-empty">
          <IBroadcast size={44} />
          <strong>{source.ready ? "OBS publicando" : source.reachable ? "OBS sem sinal" : "MediaMTX inacessível"}</strong>
          <span className="muted small">{source.ready ? `há ${duration(since(source.readyTime))}` : "inicie a transmissão no OBS"}</span>
        </div>
      )}
      {live && <span className="viewers" title={tip || "Configure a contagem de público em Configurações"}><IEye /> {a?.total != null ? fmtViewers(a.total) : "–"}</span>}
    </div>
  );
}

function AiCard({ status }: { status: Status }) {
  const can = useCan();
  const [busy, setBusy] = useState(false);
  const on = !!status.ai?.autoClip;
  const provider = status.ai?.provider ?? "none";
  async function toggle() {
    setBusy(true);
    try { await api("PUT", "/engine/settings", { clips: { auto: !on } }); } catch (e) { alert((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <section className="aicard">
      <span className="chip"><ISpark /> IA</span>
      <h2>Corte Automático Inteligente</h2>
      <p>{provider === "none"
        ? "Sem IA configurada: os cortes saem pelos picos de áudio e de público. Configure Claude, OpenAI ou um modelo local para a IA escolher os melhores momentos e escrever as legendas."
        : "A IA identifica os melhores momentos da sua live e cria cortes para as redes sociais automaticamente."}</p>
      <div className="aicard-row">
        <button className={`switch${on ? " on" : ""}`} role="switch" aria-checked={on} aria-label="Corte automático" disabled={!can("admin") || busy} onClick={() => void toggle()}><i /></button>
        <span className="small muted">{on ? "ligado" : "desligado"}{status.ai?.recording ? " · gravando" : ""}</span>
      </div>
      <a className="btn-primary sm" href="#config">Configurar Agente de IA →</a>
      <div className="aicard-art"><IRobot /></div>
    </section>
  );
}
