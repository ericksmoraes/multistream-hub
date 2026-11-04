import { useEffect, useState } from "react";
import { api, when, type Status } from "../api";
import { useCan } from "../role";
import { Card } from "../ui";

interface Clip { id: string; createdAt: string; wallStart: string; duration: number; origin: "auto" | "manual"; status: "processing" | "ready" | "approved" | "failed"; title: string; reason: string; score: number | null; transcript: string | null; error: string | null }
const ST: Record<Clip["status"], string> = { processing: "Processando", ready: "Pronto para revisar", approved: "Aprovado", failed: "Falhou" };

/** Corte Automático: lista de cortes com player, aprovar (vai para a Publicação), renomear e descartar. */
export function Clips({ status }: { status: Status }) {
  const can = useCan();
  const [clips, setClips] = useState<Clip[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [fmt, setFmt] = useState<"vertical" | "horizontal">("vertical");
  const [msg, setMsg] = useState<string | null>(null);
  const load = () => api<Clip[]>("GET", "/engine/clips?limit=60").then(setClips).catch(() => undefined);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 10_000); return () => clearInterval(t); }, []);
  const cur = clips.find((c) => c.id === sel) ?? null;

  async function act(fn: () => Promise<unknown>, q?: string) {
    if (q && !confirm(q)) return;
    setMsg(null);
    try { await fn(); } catch (e) { setMsg((e as Error).message); }
    void load();
  }

  return (
    <div className="clips-page">
      <div className="section-head">
        <h2>Corte Automático <span className="beta">BETA</span></h2>
        {can("operator") && (
          <div className="form-actions">
            {[30, 60, 120].map((s) => (
              <button key={s} disabled={!status.ai?.recording} onClick={() => void act(async () => { setMsg("Gerando o corte…"); await api("POST", "/engine/clips", { lastSeconds: s }); setMsg("Corte pronto."); })}>
                Cortar últimos {s < 60 ? `${s} s` : `${s / 60} min`}
              </button>
            ))}
          </div>
        )}
      </div>
      <p className="muted">
        {status.ai?.recording ? "Gravando a live para os cortes." : "A gravação para os cortes acontece durante a live."}{" "}
        Corte automático: <b>{status.ai?.autoClip ? "ligado" : "desligado"}</b> · IA: <b>{({ none: "não configurada", claude: "Claude", openai: "OpenAI", ollama: "modelo local" } as Record<string, string>)[status.ai?.provider ?? "none"]}</b>.
        Aprovar um corte cria os posts na <a href="#publicacao">Publ. Automática</a>.
      </p>
      {msg && <p className="notice" role="status">{msg}</p>}
      {!clips.length && <p className="notice">Nenhum corte ainda. Durante a live, use "Corte IA" no topo ou ligue o corte automático.</p>}
      <div className="clips-grid">
        {clips.map((c) => (
          <button key={c.id} className={`clipcard${sel === c.id ? " sel" : ""}`} onClick={() => setSel(c.id)}>
            {c.status === "processing" || c.status === "failed" ? <div className="clipthumb ph">{ST[c.status]}</div>
              : <img className="clipthumb" src={`/api/engine/clips/${c.id}/file?kind=thumb`} alt="" loading="lazy" />}
            <strong>{c.title}</strong>
            <span className="muted small">{when(c.wallStart)} · {Math.round(c.duration)} s · {c.origin === "auto" ? "automático" : "manual"}{c.score !== null ? ` · nota ${c.score}` : ""}</span>
            <span className={`small cst cst-${c.status}`}>{ST[c.status]}</span>
          </button>
        ))}
      </div>
      {cur && (
        <Card title={cur.title} action={<button className="iconbtn" onClick={() => setSel(null)} aria-label="Fechar">×</button>}>
          <div className="clip-detail">
            {cur.status === "ready" || cur.status === "approved" ? (
              <div>
                <div className="form-actions">
                  <button className={fmt === "vertical" ? "primary sm" : "sm"} onClick={() => setFmt("vertical")}>9:16 (TikTok, Reels)</button>
                  <button className={fmt === "horizontal" ? "primary sm" : "sm"} onClick={() => setFmt("horizontal")}>16:9</button>
                </div>
                <video key={`${cur.id}-${fmt}`} className={`player ${fmt}`} controls preload="metadata" src={`/api/engine/clips/${cur.id}/file?kind=${fmt}`} />
              </div>
            ) : <p className="error">{cur.error ?? ST[cur.status]}</p>}
            <div>
              <p><b>Por que este momento:</b> {cur.reason}</p>
              {cur.transcript && <p className="small muted">“{cur.transcript.slice(0, 400)}{cur.transcript.length > 400 ? "…" : ""}”</p>}
              {can("operator") && cur.status !== "processing" && (
                <div className="form-actions">
                  {cur.status === "ready" && <button className="primary" onClick={() => void act(() => api("POST", `/engine/clips/${cur.id}/approve`))}>Aprovar</button>}
                  <button onClick={() => { const t = prompt("Novo título", cur.title); if (t) void act(() => api("PATCH", `/engine/clips/${cur.id}`, { title: t })); }}>Renomear</button>
                  <a className="button" href={`/api/engine/clips/${cur.id}/file?kind=${fmt}`} download={`${cur.title}.mp4`}>Baixar</a>
                  <button className="danger" onClick={() => void act(async () => { await api("POST", `/engine/clips/${cur.id}/discard`); setSel(null); }, "Descartar este corte? Os arquivos serão apagados.")}>Descartar</button>
                </div>
              )}
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}
