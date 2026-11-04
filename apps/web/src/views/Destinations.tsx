import { useState, type FormEvent } from "react";
import { api, ApiError, host, PRESETS, type Destination, type Mode, type Status } from "../api";
import { HealthBadge, HealthDetail } from "./Health";

export function Destinations({ status }: { status: Status }) {
  const [editing, setEditing] = useState<Destination | "new" | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const detailDest = status.destinations.find((d) => d.id === detail) ?? null;

  async function checkAll() {
    setChecking(true);
    try {
      await api("POST", "/engine/check");
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setChecking(false);
    }
  }

  async function remove(d: Destination) {
    const onAir = status.live && d.worker;
    if (!confirm(onAir ? `${d.name} está no ar. Remover encerra a transmissão para ele. Continuar?` : `Remover ${d.name}?`)) return;
    try {
      await api("DELETE", `/engine/destinations/${d.id}`);
    } catch (e) {
      alert((e as Error).message);
    }
  }

  if (editing) return <DestinationForm initial={editing === "new" ? null : editing} live={status.live} onDone={() => setEditing(null)} />;

  return (
    <section>
      <div className="section-head">
        <h2>Destinos</h2>
        <div className="form-actions">
          <button onClick={() => void checkAll()} disabled={checking || !status.destinations.length}>{checking ? "Verificando…" : "Verificar todos os links"}</button>
          <button className="primary" onClick={() => setEditing("new")}>Adicionar destino</button>
        </div>
      </div>
      {!status.destinations.length ? <p className="notice">Nenhum destino ainda.</p> : (
        <table className="list">
          <thead><tr><th>Nome</th><th>Servidor</th><th>Modo</th><th>Situação</th><th>Link</th><th /></tr></thead>
          <tbody>
            {status.destinations.map((d) => (
              <tr key={d.id}>
                <td>{d.name}</td>
                <td className="muted">{host(d.url)}</td>
                <td>{d.mode === "auto" ? "Automático" : d.mode === "copy" ? "Sem recodificar" : `Recodificar ${d.videoBitrateKbps ?? 6000} kbps`}</td>
                <td>{d.flaggedDuplicate ? <span className="warn">Duplicado</span> : d.enabled ? "Habilitado" : "Desabilitado"}</td>
                <td><button className="link-plain" onClick={() => setDetail(detail === d.id ? null : d.id)}><HealthBadge h={d.health} /></button></td>
                <td className="actions">
                  <button onClick={() => setDetail(detail === d.id ? null : d.id)}>Saúde</button>
                  <button onClick={() => setEditing(d)}>Editar</button>
                  <button className="danger" onClick={() => void remove(d)}>Remover</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {detailDest && <HealthDetail d={detailDest} onClose={() => setDetail(null)} />}
    </section>
  );
}

function DestinationForm({ initial, live, onDone }: { initial: Destination | null; live: boolean; onDone: () => void }) {
  const [name, setName] = useState(initial?.name ?? "");
  const [url, setUrl] = useState(initial?.url ?? "");
  const [key, setKey] = useState("");
  const [mode, setMode] = useState<Mode>(initial?.mode ?? "auto");
  const [bitrate, setBitrate] = useState(String(initial?.videoBitrateKbps ?? 6000));
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [error, setError] = useState<{ msg: string; field?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  function preset(label: string) {
    const p = PRESETS.find((x) => x.label === label);
    if (!p) return;
    if (!name) setName(p.label.replace(/ \(RTMPS\)$/, ""));
    setUrl(p.url);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const body: Record<string, unknown> = { name, url, mode, enabled };
    if (key) body.streamKey = key;
    if (mode === "transcode") body.videoBitrateKbps = Number(bitrate);
    if (initial && live && initial.worker && (key || url !== initial.url || mode !== initial.mode) &&
      !confirm(`${initial.name} está no ar. Salvar reinicia a conexão com ele. Continuar?`)) return;
    setBusy(true);
    setError(null);
    try {
      if (initial) await api("PATCH", `/engine/destinations/${initial.id}`, body);
      else await api("POST", "/engine/destinations", body);
      setKey("");
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? { msg: err.message, ...(err.field ? { field: err.field } : {}) } : { msg: "Falha ao salvar." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h2>{initial ? `Editar ${initial.name}` : "Novo destino"}</h2>
      <form className="form" onSubmit={(e) => void submit(e)}>
        {!initial && (
          <label>Plataforma
            <select defaultValue="" onChange={(e) => preset(e.target.value)}>
              <option value="" disabled>Escolha para preencher o servidor</option>
              {PRESETS.map((p) => <option key={p.label}>{p.label}</option>)}
            </select>
          </label>
        )}
        <label>Nome
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} required aria-invalid={error?.field === "name"} />
        </label>
        <label>Servidor (URL RTMP ou RTMPS)
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="rtmp://… ou rtmps://…" required aria-invalid={error?.field === "url"} />
          <small>Para Kick e TikTok, copie o servidor mostrado no painel de transmissão da plataforma.</small>
        </label>
        <label>Stream key
          <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} required={!initial}
            placeholder={initial ? "Deixe em branco para manter a atual" : ""} aria-invalid={error?.field === "streamKey"} />
          <small>A key é gravada criptografada e nunca é mostrada de volta.</small>
        </label>
        <label>Envio
          <select value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
            <option value="auto">Automático: sem recodificar quando o OBS manda H.264 + AAC</option>
            <option value="copy">Sempre sem recodificar</option>
            <option value="transcode">Sempre recodificar (usa CPU do servidor)</option>
          </select>
        </label>
        {mode === "transcode" && (
          <label>Bitrate de vídeo (kbps)
            <input type="number" min={300} max={20000} step={100} value={bitrate} onChange={(e) => setBitrate(e.target.value)} aria-invalid={error?.field === "videoBitrateKbps"} />
          </label>
        )}
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Habilitado
        </label>
        {error && <p className="error" role="alert">{error.msg}</p>}
        <div className="form-actions">
          <button className="primary" disabled={busy}>{initial ? "Salvar alterações" : "Adicionar destino"}</button>
          <button type="button" onClick={onDone}>Cancelar</button>
        </div>
      </form>
    </section>
  );
}
