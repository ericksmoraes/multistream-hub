import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "../api";
import { Card } from "../ui";

type Prov = "youtube" | "twitch" | "kick";
const INFO: Record<Prov, { name: string; fields: Array<{ k: "apiKey" | "clientId" | "clientSecret"; label: string }>; how: string }> = {
  youtube: { name: "YouTube", fields: [{ k: "apiKey", label: "Chave de API (YouTube Data API v3)" }],
    how: "Google Cloud Console > APIs e serviços > ative a YouTube Data API v3 > Credenciais > Criar chave de API (restrinja à YouTube Data API)." },
  twitch: { name: "Twitch", fields: [{ k: "clientId", label: "Client ID" }, { k: "clientSecret", label: "Client Secret" }],
    how: "dev.twitch.tv/console > Registrar seu aplicativo (categoria: outro; URL de redirecionamento: http://localhost) > copie o Client ID e gere um segredo." },
  kick: { name: "Kick", fields: [{ k: "clientId", label: "Client ID" }, { k: "clientSecret", label: "Client Secret" }],
    how: "kick.com > Configurações > Desenvolvedor > criar aplicativo > copie o Client ID e o Client Secret." },
};

/** Credenciais das APIs de contagem de público (só leitura; gravadas cifradas; nunca exibidas de volta). */
export function AudienceSettings() {
  const [cfg, setCfg] = useState<Record<Prov, boolean> | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ p: Prov; ok: boolean; text: string } | null>(null);
  useEffect(() => { api<Record<Prov, boolean>>("GET", "/engine/audience/providers").then(setCfg).catch(() => undefined); }, []);

  async function save(p: Prov, e: FormEvent, remove = false) {
    e.preventDefault();
    try {
      const body: Record<string, unknown> = { provider: p };
      if (remove) body.remove = true;
      else for (const f of INFO[p].fields) body[f.k] = form[`${p}.${f.k}`] ?? "";
      setCfg(await api<Record<Prov, boolean>>("PUT", "/engine/audience/providers", body));
      setForm({});
      setMsg({ p, ok: true, text: remove ? "Credenciais removidas." : "Credenciais salvas (cifradas). A soma aparece na próxima live." });
    } catch (err) {
      setMsg({ p, ok: false, text: err instanceof ApiError ? err.message : "Falha ao salvar." });
    }
  }

  return (
    <Card title="Contagem de público">
      <p className="muted">O painel soma os espectadores das plataformas que oferecem essa informação. Cadastre as credenciais
        uma vez e, em cada destino, informe o canal (aba Destinos &gt; Editar). TikTok, Instagram, Facebook e X não oferecem
        essa contagem publicamente.</p>
      <div className="aud-grid">
        {(Object.keys(INFO) as Prov[]).map((p) => (
          <form key={p} className="form aud" onSubmit={(e) => void save(p, e)}>
            <h3>{INFO[p].name} <span className={cfg?.[p] ? "ok small" : "muted small"}>{cfg?.[p] ? "configurado" : "não configurado"}</span></h3>
            {INFO[p].fields.map((f) => (
              <label key={f.k}>{f.label}
                <input type="password" autoComplete="off" value={form[`${p}.${f.k}`] ?? ""} onChange={(e) => setForm({ ...form, [`${p}.${f.k}`]: e.target.value })} placeholder={cfg?.[p] ? "deixe em branco para manter" : ""} required />
              </label>
            ))}
            <small>{INFO[p].how}</small>
            {msg?.p === p && <p className={msg.ok ? "ok small" : "error small"}>{msg.text}</p>}
            <div className="form-actions">
              <button className="primary">Salvar</button>
              {cfg?.[p] && <button type="button" onClick={(e) => void save(p, e as unknown as FormEvent, true)}>Remover</button>}
            </div>
          </form>
        ))}
      </div>
    </Card>
  );
}
