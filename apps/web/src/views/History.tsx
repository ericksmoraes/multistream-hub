import { useEffect, useState } from "react";
import { api, duration, when, type EngineEvent, type LiveSession } from "../api";

const EVENT: Record<string, string> = {
  armed: "Motor armado", disarmed: "Motor desarmado", auto_disarmed: "Desarme automático",
  source_online: "OBS conectou", source_offline: "OBS desconectou",
  live_started: "Live começou", live_ended: "Live terminou",
  dest_running: "Destino no ar", dest_exited: "Destino caiu",
  dest_created: "Destino criado", dest_updated: "Destino alterado", dest_removed: "Destino removido",
  ingest_rotated: "Nova key do OBS",
  clip_created: "Corte criado", paused: "Transmissão pausada", resumed: "Transmissão retomada",
  post_published: "Publicado na rede", post_failed: "Falha ao publicar", link_status: "Saúde do link",
  test_started: "Live Test iniciado", test_finished: "Live Test concluído",
};

export function History() {
  const [sessions, setSessions] = useState<LiveSession[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [events, setEvents] = useState<EngineEvent[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<LiveSession[]>("GET", "/engine/history/sessions?limit=30").then(setSessions).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    const q = selected === null ? "" : `&session=${selected}`;
    api<EngineEvent[]>("GET", `/engine/history/events?limit=200${q}`).then(setEvents).catch((e: Error) => setError(e.message));
  }, [selected]);

  if (error) return <p className="error">{error}</p>;
  return (
    <div className="history">
      <section>
        <h2>Lives</h2>
        {!sessions ? <p className="muted">Carregando…</p> : !sessions.length ? <p className="notice">Nenhuma live registrada ainda.</p> : (
          <table className="list">
            <thead><tr><th>Início</th><th>Duração</th><th>Destinos</th><th>Falhas</th><th>Fim</th></tr></thead>
            <tbody>
              {sessions.map((s) => (
                <tr key={s.id} className={selected === s.id ? "selected" : undefined}>
                  <td><button className="link" onClick={() => setSelected(selected === s.id ? null : s.id)}>{when(s.startedAt)}</button></td>
                  <td className="num">{s.endedAt ? duration(s.durationSeconds) : "no ar"}</td>
                  <td>{s.destinations.map((d) => d.name).join(", ")}</td>
                  <td className={`num${s.failures ? " warn" : ""}`}>{s.failures}</td>
                  <td className="muted">{s.endReason ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section>
        <h2>{selected === null ? "Eventos recentes" : "Eventos desta live"}</h2>
        <ol className="events">
          {events.map((e) => (
            <li key={e.id} className={`ev-${e.type}`}>
              <time className="num">{when(e.at)}</time>
              <span>{EVENT[e.type] ?? e.type}{e.destinationName ? `: ${e.destinationName}` : ""}</span>
              {e.message && <span className="muted">{e.message}</span>}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
