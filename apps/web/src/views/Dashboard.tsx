import { useEffect, useState } from "react";
import { api, duration, fmtViewers, type Destination, type Status } from "../api";
import { IAlert, IBroadcast, ICheck, IChart, IClock, IDots, IFlask, IGauge, IHeart, IInfo, IPlay, IPlus, IRefresh, IStop, ITargets, Logo } from "../icons";
import { useCan } from "../role";
import { AreaChart, Card, Donut, PlatformBadge, Signal, Sparkline } from "../ui";
import type { Point } from "../useSeries";

const mbps = (k: number | null | undefined) => (k ? (k / 1000).toFixed(1) : "–");

function since(iso: string | null): number {
  return iso ? Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000)) : 0;
}
function hms(s: number): string {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return [h, m, x].map((n) => String(n).padStart(2, "0")).join(":");
}
/** Atualiza a cada segundo (cronômetros). */
function useTick() {
  const [, set] = useState(0);
  useEffect(() => { const t = setInterval(() => set((n) => n + 1), 1000); return () => clearInterval(t); }, []);
}

export function Dashboard({ status, series, user }: { status: Status; series: Point[]; user: string }) {
  useTick();
  const can = useCan();
  const dests = status.destinations.filter((d) => !d.flaggedDuplicate);
  const active = dests.filter((d) => d.worker);
  const running = dests.filter((d) => d.worker?.state === "running");
  const errors = dests.filter((d) => d.worker?.state === "backoff" || (!d.worker && d.enabled && d.health?.status === "unreachable"));
  const avgKbps = running.length ? running.reduce((a, d) => a + (d.worker!.bitrateKbps ?? 0), 0) / running.length : 0;
  const upload = running.reduce((a, d) => a + (d.worker!.bitrateKbps ?? 0), 0) / 1000;
  const pctOnline = active.length ? Math.round((running.length / active.length) * 100) : 0;

  return (
    <div className="dash">
      <Hero status={status} user={user} canOperate={can("operator")} />
      {!status.ingest.configured && <p className="notice">Gere a key do OBS em <a href="#config">Configurações</a> antes de transmitir.</p>}
      <div className="stats">
        <Stat icon={<IBroadcast size={30} />} tone="violet" value={dests.length} label="Destinos configurados" foot={<a href="#destinos">Gerenciar →</a>} />
        <Stat icon={<ICheck size={26} />} tone="green" value={running.length} label="Destinos online"
          foot={<Progress pct={pctOnline} tone="green" label={active.length ? `${pctOnline}%` : "fora do ar"} />} />
        <Stat icon={<IAlert size={28} />} tone="red" value={errors.length} label="Destinos com erro"
          foot={<Progress pct={dests.length ? (errors.length / dests.length) * 100 : 0} tone="red" label={dests.length ? `${Math.round((errors.length / dests.length) * 100)}%` : "0%"} />} />
        <Stat icon={<IGauge size={28} />} tone="cyan" value={<>{mbps(avgKbps)}<small> Mbps</small></>} label="Bitrate por destino"
          foot={<Sparkline values={series.slice(-60).map((p) => p.bitrate)} />} />
        <Stat icon={<IChart size={28} />} tone="violet" value={<>{upload.toFixed(1)}<small> Mbps</small></>} label="Upload total"
          foot={<Sparkline values={series.slice(-60).map((p) => p.upload)} color="var(--violet)" />} />
      </div>
      <div className="grid-main">
        <DestCard dests={dests} live={status.live} />
        <HealthCard dests={dests} />
        <TestCard />
        <Analytics status={status} series={series} />
        <Activity />
      </div>
    </div>
  );
}

function Hero({ status, user, canOperate }: { status: Status; user: string; canOperate: boolean }) {
  const [busy, setBusy] = useState(false);
  const { armed, live, source } = status;
  const title = live ? "Transmissão ativa" : armed ? (source.ready ? "Armado: conectando destinos" : "Armado: aguardando o OBS") : status.test ? "Live Test em andamento" : "Fora do ar";
  async function toggle() {
    if (armed && !confirm(live ? "Parar a transmissão para todos os destinos? O OBS pode continuar publicando." : "Parar (desarmar o motor)?")) return;
    if (!armed) {
      const bad = status.destinations.filter((d) => d.enabled && !d.flaggedDuplicate && d.health?.status === "unreachable").map((d) => d.name);
      const msg = `Iniciar? Os destinos habilitados começam a transmitir assim que o OBS publicar.${status.test ? "\n\nO Live Test em andamento será encerrado." : ""}${bad.length ? `\n\nAtenção: ${bad.join(", ")} não respondeu na última verificação de link.` : ""}`;
      if (!confirm(msg)) return;
    }
    setBusy(true);
    try { await api("POST", armed ? "/engine/disarm" : "/engine/arm"); } catch (e) { alert((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <section className="hero">
      <div className="hero-brand">
        <Logo size={120} />
        <div>
          <p className="hero-hello">Olá, {user}. Bem-vindo ao</p>
          <h1>MultiStream Hub</h1>
          <p className="muted">Sua transmissão, em múltiplas plataformas, com total controle.</p>
        </div>
      </div>
      <div className={`livebox ${live ? "is-live" : armed ? "is-armed" : ""}`}>
        <div className="livebox-info">
          <p className="livebox-title"><span className={`dot ${live ? "dot-ok pulse" : armed ? "dot-warn" : "dot-off"}`} />{title}</p>
          <p className="timer num">{hms(since(status.liveSince))} <IClock size={20} /></p>
          {canOperate && (
            <div className="livebox-actions">
              {armed
                ? <button className="btn-danger" disabled={busy} onClick={() => void toggle()}><IStop size={16} /> Stop</button>
                : <button className="btn-play" disabled={busy} onClick={() => void toggle()}><IPlay size={16} /> Play</button>}
            </div>
          )}
        </div>
        <Preview status={status} />
      </div>
    </section>
  );
}

/** Tela do OBS (um quadro a cada 5 s) e o público somado das plataformas. */
function Preview({ status }: { status: Status }) {
  const { source, live } = status;
  const hasSignal = source.ready || status.test?.source === "synthetic";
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
    <div className={`livebox-src${ok && hasSignal ? " has-img" : ""}`}>
      {hasSignal && <img src={`/api/engine/preview.jpg?t=${tick}`} alt="Tela do OBS" onLoad={() => setOk(true)} onError={() => setOk(false)} />}
      {live && <span className="badge-live">LIVE</span>}
      {(!ok || !hasSignal) && (
        <>
          <IBroadcast size={44} />
          <strong>{source.ready ? "OBS publicando" : source.reachable ? "OBS sem sinal" : "MediaMTX inacessível"}</strong>
          <span className="muted small">{source.ready ? `${source.tracks.map((t) => (t === "MPEG-4 Audio" ? "AAC" : t === "H264" ? "H.264" : t)).join(" + ")} · há ${duration(since(source.readyTime))}` : "inicie a transmissão no OBS"}</span>
        </>
      )}
      {ok && hasSignal && source.ready && <span className="src-caption small">{source.tracks.map((t) => (t === "MPEG-4 Audio" ? "AAC" : t === "H264" ? "H.264" : t)).join(" + ")} · há {duration(since(source.readyTime))}</span>}
      {source.disarmInSeconds !== null && <span className="warn small src-warn">para em {source.disarmInSeconds}s sem o OBS</span>}
      {live && (
        <span className="viewers" title={tip || "Configure a contagem de público em Configurações"}>
          <IEye /> {a?.total !== null && a?.total !== undefined ? fmtViewers(a.total) : "–"}
        </span>
      )}
    </div>
  );
}
const IEye = () => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" /><circle cx="12" cy="12" r="3" /></svg>;

function Stat({ icon, tone, value, label, foot }: { icon: React.ReactNode; tone: string; value: React.ReactNode; label: string; foot?: React.ReactNode }) {
  return (
    <div className={`stat stat-${tone}`}>
      <div className="stat-icon">{icon}</div>
      <div className="stat-body"><strong className="num">{value}</strong><span>{label}</span></div>
      {foot && <div className="stat-foot">{foot}</div>}
    </div>
  );
}

function Progress({ pct, tone, label }: { pct: number; tone: string; label: string }) {
  return <div className={`progress-mini p-${tone}`}><span className="num">{label}</span><div><i style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} /></div></div>;
}

const STATE: Record<string, { t: string; c: string }> = {
  running: { t: "Online", c: "ok" }, starting: { t: "Conectando", c: "warn" }, backoff: { t: "Erro", c: "bad" }, stopped: { t: "Parado", c: "off" },
};

function DestCard({ dests, live }: { dests: Destination[]; live: boolean }) {
  const can = useCan();
  const [open, setOpen] = useState<string | null>(null);
  async function act(fn: () => Promise<unknown>, q?: string) {
    setOpen(null);
    if (q && !confirm(q)) return;
    try { await fn(); } catch (e) { alert((e as Error).message); }
  }
  return (
    <Card className="c-dest" title="Destinos" icon={<ITargets />}
      action={can("admin") ? <a className="btn-primary sm" href="#destinos"><IPlus size={16} /> Adicionar destino</a> : undefined}>
      {!dests.length ? <p className="muted">Nenhum destino ainda. <a href="#destinos">Cadastre o primeiro</a>.</p> : (
        <table className="dtable">
          <tbody>
            {dests.map((d) => {
              const w = d.worker;
              const st = !d.enabled ? { t: "Desabilitado", c: "off" } : w ? STATE[w.state]! : d.health?.status === "unreachable" ? { t: "Link fora", c: "bad" } : { t: "Aguardando", c: "off" };
              const level = !d.enabled ? 0 : w?.state === "running" ? 4 : w?.state === "starting" ? 2 : w?.state === "backoff" ? 1 : d.health?.status === "healthy" ? 3 : d.health?.status === "degraded" ? 2 : d.health?.status === "unreachable" ? 1 : 0;
              const tone = st.c === "ok" ? "ok" : st.c === "bad" ? "bad" : d.health?.status === "degraded" ? "warn" : level >= 3 ? "ok" : "off";
              return (
                <tr key={d.id} title={w?.lastError && w.state !== "running" ? w.lastError : undefined}>
                  <td className="dname"><PlatformBadge d={d} /><span>{d.name}</span></td>
                  <td><span className={`st st-${st.c}`}><i />{st.t}</span></td>
                  <td className="num">{w?.state === "running" ? `${mbps(w.bitrateKbps)} Mbps` : "–"}</td>
                  <td className="num">{w?.state === "running" ? (w.fps ? `${Math.round(w.fps)} FPS` : duration(w.uptimeSeconds)) : "–"}</td>
                  <td><Signal level={level as 0 | 1 | 2 | 3 | 4} tone={tone as "ok" | "warn" | "bad" | "off"} /></td>
                  <td className="rowmenu">
                    <button className="iconbtn sm" aria-label={`Ações de ${d.name}`} onClick={() => setOpen(open === d.id ? null : d.id)}><IDots size={18} /></button>
                    {open === d.id && (
                      <div className="menu right">
                        {can("operator") && w && <button onClick={() => void act(() => api("POST", `/engine/destinations/${d.id}/restart`), live ? `Reiniciar a conexão com ${d.name}?` : undefined)}><IRefresh size={16} /> Reiniciar</button>}
                        {can("operator") && <button onClick={() => void act(() => api("PATCH", `/engine/destinations/${d.id}`, { enabled: !d.enabled }), d.enabled && live && w ? `Tirar ${d.name} do ar agora?` : undefined)}>{d.enabled ? "Desabilitar" : "Habilitar"}</button>}
                        <a href={`#saude?d=${d.id}`}><IHeart size={16} /> Saúde do link</a>
                        {can("admin") && <a href="#destinos">Editar</a>}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Card>
  );
}

function HealthCard({ dests }: { dests: Destination[] }) {
  const can = useCan();
  const [busy, setBusy] = useState(false);
  const h = dests.map((d) => d.health?.status ?? "unknown");
  const ok = h.filter((x) => x === "healthy").length, bad = h.filter((x) => x === "degraded" || x === "unreachable").length, unk = h.filter((x) => x === "unknown").length;
  const lastCheck = dests.map((d) => d.health?.checkedAt).filter(Boolean).sort().pop() as string | undefined;
  return (
    <Card className="c-health" title="Health Check" icon={<IHeart />}
      action={can("operator") ? <button className="btn-outline-ok sm" disabled={busy} onClick={() => { setBusy(true); void api("POST", "/engine/check").finally(() => setBusy(false)); }}><IRefresh size={16} /> {busy ? "Verificando…" : "Verificar todos"}</button> : undefined}>
      <div className="health-body">
        <Donut value={ok} total={dests.length} label="destinos saudáveis" />
        <ul className="legend">
          <li><i className="lg-ok" />Saudável<b className="num">{ok}</b></li>
          <li><i className="lg-bad" />Com problemas<b className="num">{bad}</b></li>
          <li><i className="lg-off" />Não verificado<b className="num">{unk}</b></li>
        </ul>
      </div>
      <p className="muted small center"><IClock size={14} /> Última verificação: {lastCheck ? new Date(lastCheck).toLocaleTimeString("pt-BR") : "–"}</p>
    </Card>
  );
}

function TestCard() {
  return (
    <Card className="c-test" title="Live Test" icon={<IFlask />}>
      <div className="test-body">
        <p>Teste seus destinos antes de ir ao ar: fonte sintética ou o OBS, com relatório por destino.</p>
        <a className="btn-primary" href="#teste"><IPlay size={16} /> Iniciar teste</a>
        <div className="flask" aria-hidden="true"><IFlask size={96} /></div>
      </div>
    </Card>
  );
}

function Analytics({ status, series }: { status: Status; series: Point[] }) {
  const [win, setWin] = useState(120);
  const pts = series.filter((p) => Date.now() - p.t < win * 60_000);
  const avg = pts.length ? pts.reduce((a, p) => a + p.bitrate, 0) / pts.length : 0;
  const restarts = status.destinations.reduce((a, d) => a + (d.worker?.restarts ?? 0), 0);
  const fmt = (t: number) => new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  const labels = pts.length > 1 ? [fmt(pts[0]!.t), fmt(pts[Math.floor(pts.length / 2)]!.t), fmt(pts[pts.length - 1]!.t)] : [];
  return (
    <Card className="c-analytics" title="Analytics da transmissão" icon={<IChart />}
      action={<select className="sm" value={win} onChange={(e) => setWin(Number(e.target.value))} aria-label="Período"><option value={120}>Últimas 2 h</option><option value={30}>Últimos 30 min</option><option value={10}>Últimos 10 min</option></select>}>
      <div className="kpis">
        <div><IChart size={22} /><strong className="num">{avg.toFixed(1)} Mbps</strong><span>Bitrate médio</span></div>
        <div><IClock size={22} /><strong className="num">{hms(since(status.liveSince))}</strong><span>Tempo no ar</span></div>
        <div title="Soma do público nas plataformas com contagem (YouTube, Twitch, Kick)"><IEye /><strong className="num">{status.audience?.total != null ? fmtViewers(status.audience.total) : "–"}</strong><span>Público total</span></div>
        <div><IRefresh size={22} /><strong className="num">{restarts}</strong><span>Reconexões</span></div>
      </div>
      {pts.length > 1 ? <AreaChart points={pts.map((p) => p.bitrate)} labels={labels} /> : <p className="muted small center">O gráfico aparece com o painel aberto durante a transmissão.</p>}
    </Card>
  );
}

interface Ev { id: number; at: string; type: string; destinationName: string | null; message: string | null }
const EV: Record<string, { t: (e: Ev) => string; k: "ok" | "bad" | "info" }> = {
  dest_running: { t: (e) => `${e.destinationName} está online`, k: "ok" },
  dest_exited: { t: (e) => `${e.destinationName}: conexão caiu`, k: "bad" },
  live_started: { t: () => "Live iniciada", k: "info" },
  live_ended: { t: () => "Live encerrada", k: "info" },
  source_online: { t: () => "OBS conectou", k: "ok" },
  source_offline: { t: () => "OBS desconectou", k: "bad" },
  armed: { t: () => "Motor armado", k: "info" },
  disarmed: { t: () => "Motor desarmado", k: "info" },
  auto_disarmed: { t: () => "Desarme automático (sem OBS)", k: "bad" },
  dest_created: { t: (e) => `Destino adicionado: ${e.destinationName}`, k: "info" },
  dest_removed: { t: (e) => `Destino removido: ${e.destinationName}`, k: "info" },
  dest_updated: { t: (e) => `Destino alterado: ${e.destinationName}`, k: "info" },
  link_status: { t: (e) => `Link de ${e.destinationName}: ${e.message?.split(":")[0] === "healthy" ? "ok" : e.message?.split(":")[0]}`, k: "info" },
  test_started: { t: () => "Live Test iniciado", k: "info" },
  test_finished: { t: (e) => `Live Test: ${e.message?.split(" ")[0]}`, k: "info" },
  ingest_rotated: { t: () => "Nova key do OBS", k: "info" },
};
function ago(iso: string): string {
  const s = since(iso);
  return s < 60 ? "agora" : s < 3600 ? `há ${Math.floor(s / 60)} min` : s < 86400 ? `há ${Math.floor(s / 3600)} h` : `há ${Math.floor(s / 86400)} d`;
}

function Activity() {
  const [evs, setEvs] = useState<Array<Ev & { n: number }>>([]);
  useEffect(() => {
    // agrupa repetições seguidas (ex.: o mesmo destino caindo várias vezes) para a lista não virar ruído
    const load = () => api<Ev[]>("GET", "/engine/history/events?limit=40").then((xs) => {
      const out: Array<Ev & { n: number }> = [];
      for (const e of xs) {
        const prev = out[out.length - 1];
        if (prev && prev.type === e.type && prev.destinationName === e.destinationName) prev.n++;
        else out.push({ ...e, n: 1 });
      }
      setEvs(out.slice(0, 6));
    }).catch(() => undefined);
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, []);
  return (
    <Card className="c-activity" title="Atividade recente" icon={<IList2 />} action={<a className="small" href="#historico">Ver tudo</a>}>
      <ul className="activity">
        {evs.map((e) => {
          const m = EV[e.type] ?? { t: () => e.type, k: "info" as const };
          const bad = m.k === "bad" || (e.type === "link_status" && /unreachable/.test(e.message ?? ""));
          return (
            <li key={e.id}>
              <span className={`ai ai-${bad ? "bad" : m.k}`}>{bad ? <IAlert size={14} /> : m.k === "ok" ? <ICheck size={14} /> : <IInfo size={14} />}</span>
              <span className="at">{m.t(e)}{e.n > 1 && <span className="muted"> ({e.n}×)</span>}</span>
              <span className="muted small">{ago(e.at)}</span>
            </li>
          );
        })}
        {!evs.length && <li className="muted">Sem atividade ainda.</li>}
      </ul>
    </Card>
  );
}
const IList2 = () => <IChartList />;
function IChartList() { return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 9h6M7 13h10M7 17h4" /></svg>; }
