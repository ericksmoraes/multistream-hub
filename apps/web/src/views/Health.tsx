import { useEffect, useState } from "react";
import { useCan } from "../role";
import { api, when, type CheckResult, type Destination, type Health, type HealthPoint, type HealthStatus } from "../api";

const LABEL: Record<HealthStatus, string> = { healthy: "Link ok", degraded: "Link com alerta", unreachable: "Link fora", unknown: "Link não verificado" };

export function HealthBadge({ h }: { h: Health | null }) {
  if (!h) return null;
  const title = h.source === "live" ? "Transmitindo agora" : h.reasons.join("; ") || (h.checkedAt ? `Verificado em ${when(h.checkedAt)}` : "");
  return <span className={`hb hb-${h.status}`} title={title}>{h.source === "running_check" && h.status === "unknown" ? "Verificando…" : LABEL[h.status]}</span>;
}

function Step({ label, s, extra }: { label: string; s: { ok: boolean; ms: number | null; error?: string } | null; extra?: string }) {
  if (!s) return <li className="step step-na"><span>{label}</span><span className="muted">não se aplica</span></li>;
  return (
    <li className={`step ${s.ok ? "step-ok" : "step-fail"}`}>
      <span>{label}</span>
      <span className="num">{s.ok ? (s.ms !== null ? `${s.ms} ms` : "ok") : "falhou"}</span>
      <span className="muted">{s.error ?? extra ?? ""}</span>
    </li>
  );
}

function Steps({ r }: { r: CheckResult }) {
  const skipped = (prev: { ok: boolean } | null) => prev !== null && !prev.ok;
  return (
    <ol className="steps">
      <Step label="DNS" s={r.dns} extra={r.dns.addresses.join(", ")} />
      {skipped(r.dns) ? null : <Step label="TCP" s={r.tcp} extra={r.tcp ? `porta ${r.target.port}${r.tcp.tried > 1 ? `, ${r.tcp.reachable} de ${r.tcp.tried} endereços` : ""}` : ""} />}
      {r.target.tls && !skipped(r.tcp) && <Step label="TLS" s={r.tls} extra={r.tls?.daysLeft != null ? `certificado vale mais ${r.tls.daysLeft} dias (${r.tls.protocol})` : ""} />}
      {!skipped(r.tcp) && !skipped(r.tls) && <Step label="RTMP" s={r.rtmp} extra="handshake sem publicar" />}
    </ol>
  );
}

/** Latência TCP das últimas 24 h; pontos coloridos pelo estado. */
function Chart({ points }: { points: HealthPoint[] }) {
  const W = 560, H = 90, pad = 6;
  const pts = points.filter((p) => p.tcpMs !== null);
  if (pts.length < 2) return <p className="muted">O gráfico aparece depois de algumas verificações.</p>;
  const t0 = Date.now() - 24 * 3600_000;
  const max = Math.max(...pts.map((p) => p.tcpMs!), 50);
  const x = (at: string) => pad + ((Date.parse(at) - t0) / (24 * 3600_000)) * (W - 2 * pad);
  const y = (ms: number) => H - pad - (ms / max) * (H - 2 * pad);
  return (
    <figure className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Latência TCP nas últimas 24 horas">
        <polyline points={pts.map((p) => `${x(p.at)},${y(p.tcpMs!)}`).join(" ")} />
        {points.map((p, i) => <circle key={i} className={`pt-${p.status}`} cx={x(p.at)} cy={p.tcpMs === null ? H - pad : y(p.tcpMs)} r="2.6" />)}
      </svg>
      <figcaption className="muted">Latência TCP, últimas 24 h (máx. {Math.round(max)} ms)</figcaption>
    </figure>
  );
}

export function HealthDetail({ d, onClose }: { d: Destination; onClose: () => void }) {
  const [points, setPoints] = useState<HealthPoint[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const can = useCan();
  const h = d.health;

  const load = () => api<HealthPoint[]>("GET", `/engine/destinations/${d.id}/checks?hours=24`).then(setPoints).catch(() => undefined);
  useEffect(() => { void load(); }, [d.id, h?.checkedAt]); // recarrega a cada nova verificação

  async function check() {
    setBusy(true);
    setError(null);
    try {
      await api("POST", `/engine/destinations/${d.id}/check`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="detail" aria-label={`Saúde do link de ${d.name}`}>
      <div className="section-head">
        <h3>{d.name} <HealthBadge h={h} /></h3>
        <div className="form-actions">
          {can("operator") && <button onClick={() => void check()} disabled={busy || h?.source === "live"}>{busy ? "Verificando…" : "Verificar agora"}</button>}
          <button onClick={onClose}>Fechar</button>
        </div>
      </div>
      {h?.source === "live" && <p>Este destino está transmitindo agora: o próprio envio confirma o link, por isso ele não é sondado.</p>}
      {h?.last && (
        <>
          <p className="muted">Última verificação: {when(h.last.checkedAt)}, {h.last.totalMs} ms no total. Nenhuma key é enviada e nada é publicado.</p>
          <Steps r={h.last} />
          {h.reasons.length > 0 && <p className={h.status === "unreachable" ? "error" : "warn"}>{h.reasons.join("; ")}</p>}
        </>
      )}
      {!h?.last && h?.source !== "live" && <p className="muted">Ainda não verificado.</p>}
      {error && <p className="error">{error}</p>}
      <Chart points={points} />
    </section>
  );
}

/** Página Health Check: todos os destinos com o resultado de cada etapa. */
export function HealthPage({ status }: { status: import("../api").Status }) {
  const can = useCan();
  const fromHash = new URLSearchParams(location.hash.split("?")[1] ?? "").get("d");
  const [sel, setSel] = useState<string | null>(fromHash);
  const [busy, setBusy] = useState(false);
  const dests = status.destinations.filter((d) => !d.flaggedDuplicate);
  const cur = dests.find((d) => d.id === sel) ?? null;
  return (
    <section>
      <div className="section-head">
        <h2>Health Check</h2>
        {can("operator") && <button className="btn-outline-ok" disabled={busy} onClick={() => { setBusy(true); void api("POST", "/engine/check").finally(() => setBusy(false)); }}>{busy ? "Verificando…" : "Verificar todos"}</button>}
      </div>
      <p className="muted">DNS, conexão, certificado (RTMPS) e handshake RTMP, sem publicar nada e sem enviar a stream key. Automático a cada 5 minutos.</p>
      <table className="list">
        <thead><tr><th>Destino</th><th>Link</th><th>DNS</th><th>TCP</th><th>TLS</th><th>RTMP</th><th>Verificado</th></tr></thead>
        <tbody>
          {dests.map((d) => {
            const l = d.health?.last;
            const ms = (s: { ok: boolean; ms: number | null } | null | undefined) => (!s ? "–" : s.ok ? `${s.ms ?? 0} ms` : "falhou");
            return (
              <tr key={d.id} className={sel === d.id ? "selected" : undefined} onClick={() => setSel(d.id)} style={{ cursor: "pointer" }}>
                <td>{d.name}</td>
                <td><HealthBadge h={d.health} /></td>
                <td className="num">{d.health?.source === "live" ? "no ar" : ms(l?.dns)}</td>
                <td className="num">{d.health?.source === "live" ? "–" : ms(l?.tcp)}</td>
                <td className="num">{d.health?.source === "live" ? "–" : l?.target.tls ? ms(l?.tls) : "n/a"}</td>
                <td className="num">{d.health?.source === "live" ? "–" : ms(l?.rtmp)}</td>
                <td className="muted">{d.health?.checkedAt ? when(d.health.checkedAt) : "nunca"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {cur && <HealthDetail d={cur} onClose={() => setSel(null)} />}
    </section>
  );
}
