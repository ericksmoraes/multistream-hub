import { useEffect, useState } from "react";
import { api, when } from "../api";
import { useCan } from "../role";
import { Card } from "../ui";

type Net = "x" | "tiktok" | "instagram";
interface Acc { network: Net; enabled: boolean; mode: "approval" | "auto"; format: "vertical" | "horizontal"; tiktokPostMode: "draft" | "direct"; tiktokPrivacy: string; hasApp: boolean; connected: boolean; username: string | null; expiresAt: string | null }
interface Post { id: string; clipId: string; network: Net; caption: string; status: string; url: string | null; error: string | null; attempts: number; createdAt: string; publishedAt: string | null }
const NAME: Record<Net, string> = { x: "X (Twitter)", tiktok: "TikTok", instagram: "Instagram" };
const LIMIT: Record<Net, number> = { x: 280, tiktok: 2200, instagram: 2200 };
const HELP: Record<Net, string> = {
  x: "developer.x.com > Projects & Apps > seu app > User authentication settings: tipo Web App, permissão Read and write. Cobrança por uso (cerca de US$ 0,015 por post).",
  tiktok: "developers.tiktok.com > Manage apps > adicione Login Kit e Content Posting API. Até a auditoria do TikTok, posts diretos ficam privados; o modo Rascunho envia para a caixa de entrada do app.",
  instagram: "developers.facebook.com > app do tipo Business > produto Instagram (login do Instagram). Exige conta Profissional (Empresa ou Criador).",
};
const PST: Record<string, string> = { pending_approval: "Aguardando aprovação", queued: "Na fila", publishing: "Publicando", published: "Publicado", failed: "Falhou", canceled: "Cancelado" };

/** Publ. Automática: contas das redes, modo de cada uma e a fila de posts com os textos da IA. */
export function Publish() {
  const can = useCan();
  const [accs, setAccs] = useState<Acc[]>([]);
  const [posts, setPosts] = useState<Post[]>([]);
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [form, setForm] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(() => {
    const q = new URLSearchParams(location.hash.split("?")[1] ?? "");
    const r = q.get("resultado");
    return r ? (r === "ok" ? `${NAME[q.get("rede") as Net] ?? "Rede"} conectado.` : `Não foi possível conectar: ${r}`) : null;
  });
  const load = () => {
    api<Acc[]>("GET", "/engine/social/accounts").then(setAccs).catch(() => undefined);
    api<Post[]>("GET", "/engine/social/posts?limit=60").then(setPosts).catch(() => undefined);
  };
  useEffect(() => { load(); const t = setInterval(load, 10_000); return () => clearInterval(t); }, []);

  async function put(n: Net, body: Record<string, unknown>) {
    setMsg(null);
    try { setAccs(await api<Acc[]>("PUT", `/engine/social/accounts/${n}`, body)); } catch (e) { setMsg((e as Error).message); }
  }
  async function connect(n: Net) {
    try {
      const r = await api<{ url: string; redirectUri: string }>("POST", `/engine/social/connect/${n}`);
      location.href = r.url;
    } catch (e) { setMsg((e as Error).message); }
  }
  async function act(fn: () => Promise<unknown>) { setMsg(null); try { await fn(); } catch (e) { setMsg((e as Error).message); } load(); }
  const redirect = (n: Net) => `${location.origin}/api/social/${n}/callback`;

  return (
    <div className="publish-page">
      <h2>Publicação Automática</h2>
      <p className="muted">Quando um corte é aprovado, a IA escreve o texto de cada rede ativa. Em cada rede, escolha: <b>Com aprovação</b> (você revisa e clica em Publicar) ou <b>Automática</b> (publica sozinho).</p>
      {msg && <p className="notice" role="status">{msg}</p>}
      <div className="aud-grid">
        {accs.map((a) => (
          <Card key={a.network} title={<>{NAME[a.network]} <span className={a.connected ? "ok small" : "muted small"}>{a.connected ? `conectado${a.username ? ` · ${a.username}` : ""}` : "não conectado"}</span></>}>
            <div className="form">
              <label className="check"><input type="checkbox" checked={a.enabled} disabled={!can("admin") || !a.connected} onChange={(e) => void put(a.network, { enabled: e.target.checked })} /> Publicar nesta rede</label>
              <label>Modo
                <select value={a.mode} disabled={!can("admin")} onChange={(e) => void put(a.network, { mode: e.target.value })}>
                  <option value="approval">Com aprovação</option><option value="auto">Automática</option>
                </select></label>
              <label>Formato
                <select value={a.format} disabled={!can("admin")} onChange={(e) => void put(a.network, { format: e.target.value })}>
                  <option value="vertical">Vertical 9:16</option><option value="horizontal">Horizontal 16:9</option>
                </select></label>
              {a.network === "tiktok" && (
                <label>No TikTok
                  <select value={a.tiktokPostMode} disabled={!can("admin")} onChange={(e) => void put("tiktok", { tiktokPostMode: e.target.value })}>
                    <option value="draft">Rascunho (finalizo no app)</option><option value="direct">Publicar direto</option>
                  </select></label>
              )}
              {a.network === "tiktok" && a.tiktokPostMode === "direct" && (
                <label>Privacidade
                  <select value={a.tiktokPrivacy} disabled={!can("admin")} onChange={(e) => void put("tiktok", { tiktokPrivacy: e.target.value })}>
                    <option value="SELF_ONLY">Só eu (obrigatório até a auditoria)</option><option value="FOLLOWER_OF_CREATOR">Seguidores</option><option value="MUTUAL_FOLLOW_FRIENDS">Amigos</option><option value="PUBLIC_TO_EVERYONE">Todos</option>
                  </select></label>
              )}
              {can("admin") && (
                <details>
                  <summary>Aplicativo e conexão</summary>
                  <small>{HELP[a.network]}</small>
                  <small>URL de redirecionamento para cadastrar no app: <code>{redirect(a.network)}</code></small>
                  <label>{a.network === "tiktok" ? "Client Key" : "Client ID"}<input value={form[`${a.network}.id`] ?? ""} onChange={(e) => setForm({ ...form, [`${a.network}.id`]: e.target.value })} placeholder={a.hasApp ? "deixe em branco para manter" : ""} /></label>
                  <label>Client Secret<input type="password" autoComplete="off" value={form[`${a.network}.secret`] ?? ""} onChange={(e) => setForm({ ...form, [`${a.network}.secret`]: e.target.value })} placeholder={a.hasApp ? "deixe em branco para manter" : ""} /></label>
                  <div className="form-actions">
                    <button onClick={() => void put(a.network, { ...(form[`${a.network}.id`] ? { clientId: form[`${a.network}.id`] } : {}), ...(form[`${a.network}.secret`] ? { clientSecret: form[`${a.network}.secret`] } : {}) })}>Salvar app</button>
                    <button className="primary" disabled={!a.hasApp} onClick={() => void connect(a.network)}>{a.connected ? "Reconectar" : "Conectar"}</button>
                    {a.connected && <button className="danger" onClick={() => void put(a.network, { disconnect: true, enabled: false })}>Desconectar</button>}
                  </div>
                  {a.network === "instagram" && (
                    <>
                      <small>Se o login da Meta não aceitar o endereço do painel, cole um token de longa duração (Instagram API) e o ID da conta:</small>
                      <label>Token<input type="password" autoComplete="off" value={form["ig.token"] ?? ""} onChange={(e) => setForm({ ...form, "ig.token": e.target.value })} /></label>
                      <label>ID da conta do Instagram<input value={form["ig.uid"] ?? ""} onChange={(e) => setForm({ ...form, "ig.uid": e.target.value })} /></label>
                      <button disabled={!form["ig.token"] || !form["ig.uid"]} onClick={() => void put("instagram", { accessToken: form["ig.token"], userId: form["ig.uid"], expiresInDays: 60, enabled: true })}>Salvar token</button>
                    </>
                  )}
                </details>
              )}
            </div>
          </Card>
        ))}
      </div>
      <section>
        <h2>Posts</h2>
        {!posts.length && <p className="notice">Nenhum post ainda. Aprove um corte em <a href="#corte">Corte Automático</a>.</p>}
        <div className="posts">
          {posts.map((p) => (
            <div key={p.id} className={`post ps-${p.status}`}>
              <img className="postthumb" src={`/api/engine/clips/${p.clipId}/file?kind=thumb`} alt="" loading="lazy" />
              <div className="post-body">
                <div className="post-head"><b>{NAME[p.network]}</b><span className="small">{PST[p.status] ?? p.status}</span><span className="muted small">{when(p.publishedAt ?? p.createdAt)}</span></div>
                {p.status === "pending_approval" && can("admin") ? (
                  <>
                    <textarea value={edit[p.id] ?? p.caption} maxLength={LIMIT[p.network]} rows={3} onChange={(e) => setEdit({ ...edit, [p.id]: e.target.value })} />
                    <span className="muted small">{[...(edit[p.id] ?? p.caption)].length}/{LIMIT[p.network]}</span>
                  </>
                ) : <p className="post-caption">{p.caption}</p>}
                {p.url && <a href={p.url} target="_blank" rel="noreferrer noopener">Ver post</a>}
                {p.error && <p className={p.status === "failed" ? "error small" : "muted small"}>{p.error}</p>}
                <div className="form-actions">
                  {can("admin") && (p.status === "pending_approval" || p.status === "failed") && <button className="primary sm" onClick={() => void act(() => api("POST", `/engine/social/posts/${p.id}/publish`, { caption: edit[p.id] ?? p.caption }))}>Publicar</button>}
                  {can("operator") && ["pending_approval", "queued", "failed"].includes(p.status) && <button className="sm" onClick={() => void act(() => api("POST", `/engine/social/posts/${p.id}/cancel`))}>Cancelar</button>}
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
