import { useState } from "react";
import { api, when, type Status } from "../api";

interface Rotated { user: string; key: string }

export function Ingest({ status }: { status: Status }) {
  const [fresh, setFresh] = useState<Rotated | null>(null);
  const [busy, setBusy] = useState(false);
  const server = status.ingest.server ?? `rtmp://${location.hostname}:1935`;

  async function rotate() {
    const warn = status.ingest.configured
      ? "Gerar uma nova key invalida a atual. O OBS precisará da nova key na próxima conexão. Continuar?"
      : "Gerar a key do OBS?";
    if (!confirm(warn)) return;
    setBusy(true);
    try {
      setFresh(await api<Rotated>("POST", "/engine/ingest/rotate"));
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="narrow">
      <h2>Key do OBS</h2>
      <p hidden={!!fresh}>
        {status.ingest.configured
          ? <>Key configurada em {when(status.ingest.rotatedAt!)}. O servidor guarda só uma impressão dela; não há como exibi-la de novo.</>
          : "Nenhuma key gerada. O OBS não consegue publicar até você gerar uma."}
      </p>
      {fresh && (
        <div className="reveal" role="status">
          <p>No OBS, abra Configurações, Transmissão, e escolha o serviço Personalizado:</p>
          <Copy label="Servidor" value={server} />
          <Copy label="Chave de transmissão" value={`${status.ingest.path}?user=${fresh.user}&pass=${fresh.key}`} />
          <p className="warn">Copie agora. Esta key não aparece de novo depois que você sair desta tela.</p>
        </div>
      )}
      <button className="primary" disabled={busy} onClick={() => void rotate()}>
        {status.ingest.configured ? "Gerar nova key" : "Gerar key"}
      </button>
    </section>
  );
}

function Copy({ label, value }: { label: string; value: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="copy">
      <span>{label}</span>
      <code>{value}</code>
      <button onClick={() => void navigator.clipboard?.writeText(value).then(() => setDone(true))}>{done ? "Copiado" : "Copiar"}</button>
    </div>
  );
}
