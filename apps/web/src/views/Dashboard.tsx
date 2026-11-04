import { useState } from "react";
import { api, duration, host, type Destination, type Status } from "../api";
import { HealthBadge } from "./Health";
import { useCan } from "../role";

const LABEL: Record<string, string> = { running: "No ar", starting: "Conectando", backoff: "Tentando de novo", stopped: "Parado" };

export function Dashboard({ status }: { status: Status }) {
  if (!status.ingest.configured)
    return <p className="notice">Gere a key do OBS em <a href="#obs">Key do OBS</a> antes de transmitir.</p>;
  if (!status.destinations.length)
    return <p className="notice">Nenhum destino cadastrado. <a href="#destinos">Cadastre o primeiro</a>.</p>;
  return (
    <ul className="rows" aria-label="Destinos">
      {status.destinations.map((d) => <Row key={d.id} d={d} live={status.live} />)}
    </ul>
  );
}

function stateOf(d: Destination): string {
  if (d.flaggedDuplicate) return "dup";
  if (!d.enabled) return "disabled";
  return d.worker?.state ?? "idle";
}

function Row({ d, live }: { d: Destination; live: boolean }) {
  const [busy, setBusy] = useState(false);
  const can = useCan();
  const st = stateOf(d);
  const w = d.worker;
  const text = st === "dup" ? "Duplicado" : st === "disabled" ? "Desabilitado" : st === "idle" ? "Aguardando" : LABEL[st];

  async function act(fn: () => Promise<unknown>, question?: string) {
    if (question && !confirm(question)) return;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className={`row st-${st}`}>
      <div className="row-main">
        <strong>{d.name}</strong>
        <span className="muted">{host(d.url)} {d.health && d.health.source !== "live" && <a href="#destinos"><HealthBadge h={d.health} /></a>}</span>
      </div>
      <div className="row-state">
        <span className="badge">{text}</span>
        {w?.state === "backoff" && w.nextRetryInMs !== null && <span className="muted"> em {Math.ceil(w.nextRetryInMs / 1000)}s</span>}
      </div>
      <div className="row-metrics num">
        {w?.state === "running" ? (
          <>
            <span>{w.bitrateKbps ?? "–"} kbps</span>
            {w.fps ? <span>{w.fps} fps</span> : null}
            <span>{duration(w.uptimeSeconds)}</span>
            <span>{w.mode === "copy" ? "sem recodificar" : "recodificando"}</span>
          </>
        ) : <span className="muted">{d.mode === "auto" ? "modo automático" : d.mode === "copy" ? "sem recodificar" : "recodificando"}</span>}
        {w && w.restarts > 0 && <span className="warn">{w.restarts} reinício(s)</span>}
      </div>
      <div className="row-actions">
        {can("operator") && w && (
          <button disabled={busy} onClick={() => void act(() => api("POST", `/engine/destinations/${d.id}/restart`),
            live ? `Reiniciar a conexão com ${d.name}? A transmissão para esse destino cai por alguns segundos.` : undefined)}>
            Reiniciar
          </button>
        )}
        {can("operator") && !d.flaggedDuplicate && (
          <button disabled={busy} onClick={() => void act(() => api("PATCH", `/engine/destinations/${d.id}`, { enabled: !d.enabled }),
            d.enabled && live && w ? `Tirar ${d.name} do ar agora?` : undefined)}>
            {d.enabled ? "Desabilitar" : "Habilitar"}
          </button>
        )}
      </div>
      {w && w.state !== "running" && w.lastError && <p className="row-error">{w.lastError}</p>}
      {d.flaggedDuplicate && <p className="row-error">Mesma URL e key de outro destino. Troque a URL ou a key em <a href="#destinos">Destinos</a>, ou remova.</p>}
    </li>
  );
}
