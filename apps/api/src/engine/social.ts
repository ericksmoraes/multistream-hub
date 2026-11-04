import { createHash, randomBytes, randomUUID } from "node:crypto";
import { openSync, readSync, closeSync, statSync } from "node:fs";
import { log } from "../log.js";
import { writeCaptions, type Network } from "./ai.js";
import type { Clip, ClipRepo } from "./clips.js";
import type { SecretBox } from "./crypto.js";
import type { SettingsService } from "./settings.js";
import type { HistorySink } from "./types.js";

/**
 * Publicação Automática em X, TikTok e Instagram (APIs oficiais, com os aplicativos de desenvolvedor do usuário).
 * Cada rede tem modo próprio: "approval" (espera "Publicar" no painel) ou "auto" (publica assim que o corte é aprovado).
 * TikTok: "direct" publica (privado até o app passar na auditoria do TikTok) ou "draft" envia para a caixa de entrada do app.
 */
export const NETWORKS: readonly Network[] = ["x", "tiktok", "instagram"];
export interface Account {
  network: Network; enabled: boolean; mode: "approval" | "auto"; format: "vertical" | "horizontal";
  tiktokPostMode: "draft" | "direct"; tiktokPrivacy: string;
  clientId: string | null; clientSecretEnc: string | null;
  accessTokenEnc: string | null; refreshTokenEnc: string | null; expiresAt: number | null;
  userId: string | null; username: string | null; updatedAt: string;
}
export type PostStatus = "pending_approval" | "queued" | "publishing" | "published" | "failed" | "canceled";
export interface Post {
  id: string; clipId: string; network: Network; caption: string; status: PostStatus; url: string | null;
  error: string | null; attempts: number; createdAt: string; publishedAt: string | null; externalId: string | null;
}
export interface SocialRepo {
  accounts(): Promise<Account[]>; saveAccount(a: Account): Promise<void>;
  posts(limit: number): Promise<Post[]>; getPost(id: string): Promise<Post | null>; savePost(p: Post): Promise<void>;
}
export class MemorySocialRepo implements SocialRepo {
  a = new Map<Network, Account>(); p = new Map<string, Post>();
  async accounts() { return [...this.a.values()].map((x) => ({ ...x })); }
  async saveAccount(x: Account) { this.a.set(x.network, { ...x }); }
  async posts(limit: number) { return [...this.p.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit); }
  async getPost(id: string) { return this.p.get(id) ?? null; }
  async savePost(x: Post) { this.p.set(x.id, { ...x }); }
}

export const emptyAccount = (n: Network): Account => ({
  network: n, enabled: false, mode: "approval", format: n === "x" ? "horizontal" : "vertical", tiktokPostMode: "draft", tiktokPrivacy: "SELF_ONLY",
  clientId: null, clientSecretEnc: null, accessTokenEnc: null, refreshTokenEnc: null, expiresAt: null, userId: null, username: null, updatedAt: new Date().toISOString(),
});

type Fetch = typeof fetch;
const IG_VER = "v26.0";

export class PublishError extends Error {}

async function jsonOf(r: Response): Promise<Record<string, unknown>> {
  const t = await r.text();
  try { return t ? (JSON.parse(t) as Record<string, unknown>) : {}; } catch { return { raw: t.slice(0, 200) }; }
}
const errText = (j: Record<string, unknown>) => {
  const e = j.error as Record<string, unknown> | string | undefined;
  if (typeof e === "string") return e;
  return String((e && (e.message ?? e.code)) ?? j.detail ?? j.title ?? j.error_description ?? j.raw ?? "");
};

function readChunk(file: string, offset: number, length: number): Buffer {
  const fd = openSync(file, "r");
  try { const b = Buffer.alloc(length); const n = readSync(fd, b, 0, length, offset); return b.subarray(0, n); } finally { closeSync(fd); }
}

export class SocialService {
  private states = new Map<string, { network: Network; verifier: string; redirect: string; at: number }>();
  private runningP: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly o: {
    repo: SocialRepo; clips: ClipRepo; box: SecretBox; settings: SettingsService; history?: HistorySink;
    clipFile: (c: Clip, kind: "horizontal" | "vertical") => string | null; fetch?: Fetch; sleep?: (ms: number) => Promise<void>;
  }) {}

  private get f(): Fetch { return this.o.fetch ?? fetch; }
  private sleep(ms: number) { return this.o.sleep ? this.o.sleep(ms) : new Promise<void>((r) => setTimeout(r, ms)); }

  start(): void {
    const loop = () => {
      void this.processQueue().catch((e: Error) => log("warn", "fila de publicação indisponível", { error: e.message }))
        .finally(() => { this.timer = setTimeout(loop, 15_000); });
    };
    this.timer = setTimeout(loop, 5000);
  }
  stop(): void { if (this.timer) clearTimeout(this.timer); }

  async account(n: Network): Promise<Account> {
    return (await this.o.repo.accounts()).find((a) => a.network === n) ?? emptyAccount(n);
  }

  /** Visão pública das contas (sem segredos nem tokens). */
  async publicAccounts() {
    const out = [];
    for (const n of NETWORKS) {
      const a = await this.account(n);
      out.push({ network: n, enabled: a.enabled, mode: a.mode, format: a.format, tiktokPostMode: a.tiktokPostMode, tiktokPrivacy: a.tiktokPrivacy,
        hasApp: !!a.clientId && !!a.clientSecretEnc, connected: !!a.accessTokenEnc, username: a.username, expiresAt: a.expiresAt ? new Date(a.expiresAt).toISOString() : null });
    }
    return out;
  }

  async configure(n: Network, input: Record<string, unknown>): Promise<void> {
    const a = await this.account(n);
    if (typeof input.enabled === "boolean") a.enabled = input.enabled;
    if (input.mode !== undefined) { if (!["approval", "auto"].includes(String(input.mode))) throw new Error("modo deve ser approval ou auto"); a.mode = input.mode as Account["mode"]; }
    if (input.format !== undefined) { if (!["vertical", "horizontal"].includes(String(input.format))) throw new Error("formato inválido"); a.format = input.format as Account["format"]; }
    if (input.tiktokPostMode !== undefined) { if (!["draft", "direct"].includes(String(input.tiktokPostMode))) throw new Error("modo do TikTok inválido"); a.tiktokPostMode = input.tiktokPostMode as Account["tiktokPostMode"]; }
    if (typeof input.tiktokPrivacy === "string" && /^[A-Z_]{3,40}$/.test(input.tiktokPrivacy)) a.tiktokPrivacy = input.tiktokPrivacy;
    if (typeof input.clientId === "string") { if (!/^[\w.:-]{4,200}$/.test(input.clientId.trim())) throw new Error("Client ID inválido"); a.clientId = input.clientId.trim(); }
    if (typeof input.clientSecret === "string" && input.clientSecret.trim()) a.clientSecretEnc = this.o.box.encrypt(input.clientSecret.trim());
    // token colado à mão (ex.: Instagram quando o login pela Meta não aceita o endereço do painel)
    if (typeof input.accessToken === "string" && input.accessToken.trim()) {
      a.accessTokenEnc = this.o.box.encrypt(input.accessToken.trim());
      if (typeof input.userId === "string") a.userId = input.userId.trim();
      a.expiresAt = typeof input.expiresInDays === "number" ? Date.now() + input.expiresInDays * 86_400_000 : null;
    }
    if (input.disconnect === true) { a.accessTokenEnc = null; a.refreshTokenEnc = null; a.expiresAt = null; a.userId = null; a.username = null; }
    a.updatedAt = new Date().toISOString();
    await this.o.repo.saveAccount(a);
  }

  // ------------------------------------------------------------------ OAuth
  async authorizeUrl(n: Network, redirect: string): Promise<string> {
    const a = await this.account(n);
    if (!a.clientId || !a.clientSecretEnc) throw new Error("cadastre o Client ID e o Client Secret do aplicativo primeiro");
    const state = randomBytes(24).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    this.states.set(state, { network: n, verifier, redirect, at: Date.now() });
    for (const [k, v] of this.states) if (Date.now() - v.at > 600_000) this.states.delete(k);
    const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
    if (n === "x") return `https://x.com/i/oauth2/authorize?${q({ response_type: "code", client_id: a.clientId, redirect_uri: redirect, scope: "tweet.read tweet.write users.read media.write offline.access", state, code_challenge: challenge, code_challenge_method: "S256" })}`;
    if (n === "tiktok") return `https://www.tiktok.com/v2/auth/authorize/?${q({ client_key: a.clientId, response_type: "code", scope: "user.info.basic,video.publish,video.upload", redirect_uri: redirect, state })}`;
    return `https://www.instagram.com/oauth/authorize?${q({ client_id: a.clientId, redirect_uri: redirect, response_type: "code", scope: "instagram_business_basic,instagram_business_content_publish", state })}`;
  }

  /** Volta do login da rede: troca o código pelo token (o "state" protege contra pedidos forjados). */
  async callback(n: Network, code: string, state: string): Promise<Account> {
    const st = this.states.get(state);
    this.states.delete(state);
    if (!st || st.network !== n || Date.now() - st.at > 600_000) throw new Error("pedido de conexão expirado ou inválido; tente conectar de novo");
    const a = await this.account(n);
    const secret = this.o.box.decrypt(a.clientSecretEnc!);
    const form = (o: Record<string, string>) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(o).toString() });
    if (n === "x") {
      const r = await this.f("https://api.x.com/2/oauth2/token", { ...form({ grant_type: "authorization_code", code, redirect_uri: st.redirect, code_verifier: st.verifier, client_id: a.clientId! }),
        headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${Buffer.from(`${a.clientId}:${secret}`).toString("base64")}` } });
      const j = await jsonOf(r);
      if (!r.ok) throw new Error(`X recusou a conexão: ${errText(j)}`);
      this.setTokens(a, j);
      const me = await jsonOf(await this.f("https://api.x.com/2/users/me", { headers: { authorization: `Bearer ${j.access_token as string}` } }));
      const d = me.data as { id?: string; username?: string } | undefined;
      a.userId = d?.id ?? null; a.username = d?.username ? `@${d.username}` : null;
    } else if (n === "tiktok") {
      const r = await this.f("https://open.tiktokapis.com/v2/oauth/token/", form({ client_key: a.clientId!, client_secret: secret, code, grant_type: "authorization_code", redirect_uri: st.redirect }));
      const j = await jsonOf(r);
      if (!r.ok || !j.access_token) throw new Error(`TikTok recusou a conexão: ${errText(j)}`);
      this.setTokens(a, j);
      a.userId = (j.open_id as string) ?? null; a.username = "conta TikTok";
    } else {
      const r = await this.f("https://api.instagram.com/oauth/access_token", form({ client_id: a.clientId!, client_secret: secret, grant_type: "authorization_code", redirect_uri: st.redirect, code }));
      const j = await jsonOf(r);
      if (!r.ok || !j.access_token) throw new Error(`Instagram recusou a conexão: ${errText(j)}`);
      const long = await jsonOf(await this.f(`https://graph.instagram.com/access_token?${new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: secret, access_token: j.access_token as string })}`));
      this.setTokens(a, { access_token: long.access_token ?? j.access_token, expires_in: long.expires_in ?? 3600 });
      a.userId = String(j.user_id ?? "");
      const me = await jsonOf(await this.f(`https://graph.instagram.com/${IG_VER}/me?fields=user_id,username&access_token=${encodeURIComponent((long.access_token ?? j.access_token) as string)}`));
      a.username = me.username ? `@${me.username as string}` : null;
      if (me.user_id) a.userId = String(me.user_id);
    }
    a.enabled = true;
    a.updatedAt = new Date().toISOString();
    await this.o.repo.saveAccount(a);
    return a;
  }

  private setTokens(a: Account, j: Record<string, unknown>): void {
    a.accessTokenEnc = this.o.box.encrypt(String(j.access_token));
    if (j.refresh_token) a.refreshTokenEnc = this.o.box.encrypt(String(j.refresh_token));
    a.expiresAt = j.expires_in ? Date.now() + Number(j.expires_in) * 1000 : null;
  }

  /** Token válido; renova quando está para vencer. */
  private async token(a: Account): Promise<string> {
    if (!a.accessTokenEnc) throw new PublishError("conta não conectada");
    if (!a.expiresAt || a.expiresAt - Date.now() > 5 * 60_000) return this.o.box.decrypt(a.accessTokenEnc);
    const secret = a.clientSecretEnc ? this.o.box.decrypt(a.clientSecretEnc) : "";
    const refresh = a.refreshTokenEnc ? this.o.box.decrypt(a.refreshTokenEnc) : null;
    let r: Response;
    if (a.network === "x" && refresh)
      r = await this.f("https://api.x.com/2/oauth2/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${Buffer.from(`${a.clientId}:${secret}`).toString("base64")}` },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, client_id: a.clientId ?? "" }).toString() });
    else if (a.network === "tiktok" && refresh)
      r = await this.f("https://open.tiktokapis.com/v2/oauth/token/", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_key: a.clientId ?? "", client_secret: secret, grant_type: "refresh_token", refresh_token: refresh }).toString() });
    else if (a.network === "instagram")
      r = await this.f(`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(this.o.box.decrypt(a.accessTokenEnc))}`);
    else throw new PublishError("token vencido: conecte a conta de novo");
    const j = await jsonOf(r);
    if (!r.ok || !j.access_token) throw new PublishError(`não foi possível renovar o acesso: ${errText(j)} (conecte a conta de novo)`);
    this.setTokens(a, j);
    await this.o.repo.saveAccount(a);
    return String(j.access_token);
  }

  // ------------------------------------------------------------------ rascunhos e fila
  /** Corte aprovado: cria um post por rede habilitada, com o texto da IA. Modo "auto" já entra na fila. */
  async draftFor(clip: Clip): Promise<Post[]> {
    const accounts = (await this.o.repo.accounts()).filter((a) => a.enabled && a.accessTokenEnc);
    if (!accounts.length) return [];
    const nets = accounts.map((a) => a.network);
    let captions: Record<Network, string>;
    try { captions = await writeCaptions(this.o.settings.aiConfig(), clip, nets, this.o.settings.get("publish"), this.o.fetch); }
    catch (e) { log("warn", "IA não escreveu as legendas; usando o modelo simples", { error: (e as Error).message }); captions = await writeCaptions(null, clip, nets, this.o.settings.get("publish")); }
    const out: Post[] = [];
    for (const a of accounts) {
      const p: Post = { id: randomUUID(), clipId: clip.id, network: a.network, caption: captions[a.network], status: a.mode === "auto" ? "queued" : "pending_approval",
        url: null, error: null, attempts: 0, createdAt: new Date().toISOString(), publishedAt: null, externalId: null };
      await this.o.repo.savePost(p);
      out.push(p);
    }
    return out;
  }

  async approvePost(id: string, caption?: string): Promise<Post> {
    const p = await this.o.repo.getPost(id);
    if (!p || !["pending_approval", "failed"].includes(p.status)) throw new Error("post indisponível para publicar");
    if (caption !== undefined) {
      const lim = { x: 280, tiktok: 2200, instagram: 2200 }[p.network];
      if ([...caption].length > lim) throw new Error(`texto acima do limite de ${lim} caracteres`);
      p.caption = caption;
    }
    p.status = "queued"; p.error = null;
    await this.o.repo.savePost(p);
    void this.processQueue().catch((e: Error) => log("warn", "fila de publicação indisponível", { error: e.message }));
    return p;
  }

  async editPost(id: string, caption: string): Promise<Post> {
    const p = await this.o.repo.getPost(id);
    if (!p || p.status !== "pending_approval") throw new Error("só posts aguardando aprovação podem ser editados");
    const lim = { x: 280, tiktok: 2200, instagram: 2200 }[p.network];
    if ([...caption].length > lim) throw new Error(`texto acima do limite de ${lim} caracteres`);
    p.caption = caption;
    await this.o.repo.savePost(p);
    return p;
  }

  async cancelPost(id: string): Promise<void> {
    const p = await this.o.repo.getPost(id);
    if (p && ["pending_approval", "queued", "failed"].includes(p.status)) { p.status = "canceled"; await this.o.repo.savePost(p); }
  }

  /** Publica os posts na fila, um por vez, com até 3 tentativas. */
  processQueue(): Promise<void> {
    this.runningP ??= this.drain().finally(() => { this.runningP = null; });
    return this.runningP;
  }

  private async drain(): Promise<void> {
    {
      for (const p of (await this.o.repo.posts(200)).filter((x) => x.status === "queued").reverse()) {
        p.status = "publishing"; p.attempts++;
        await this.o.repo.savePost(p);
        try {
          const clip = await this.o.clips.get(p.clipId);
          if (!clip) throw new PublishError("o corte foi removido");
          const a = await this.account(p.network);
          const file = this.o.clipFile(clip, a.format) ?? this.o.clipFile(clip, a.format === "vertical" ? "horizontal" : "vertical");
          if (!file) throw new PublishError("arquivo do corte não encontrado");
          const r = p.network === "x" ? await this.publishX(a, file, p.caption) : p.network === "tiktok" ? await this.publishTikTok(a, file, p.caption) : await this.publishInstagram(a, file, p.caption);
          p.status = "published"; p.url = r.url; p.externalId = r.id; p.publishedAt = new Date().toISOString(); p.error = r.note ?? null;
          this.o.history?.event({ type: "post_published", message: `${p.network}: ${r.url ?? r.note ?? r.id}` });
        } catch (e) {
          p.error = (e as Error).message.slice(0, 300);
          p.status = p.attempts < 3 && !(e instanceof PublishError) ? "queued" : "failed";
          if (p.status === "failed") this.o.history?.event({ type: "post_failed", message: `${p.network}: ${p.error}` });
          log("warn", "publicação falhou", { network: p.network, attempt: p.attempts, error: p.error });
        }
        await this.o.repo.savePost(p);
      }
    }
  }

  // ------------------------------------------------------------------ publicadores
  private async publishX(a: Account, file: string, text: string): Promise<{ id: string; url: string | null; note?: string }> {
    const token = await this.token(a);
    const auth = { authorization: `Bearer ${token}` };
    const size = statSync(file).size;
    const form = (o: Record<string, string | Blob>) => { const fd = new FormData(); for (const [k, v] of Object.entries(o)) fd.append(k, v); return fd; };
    let r = await this.f("https://api.x.com/2/media/upload", { method: "POST", headers: auth, body: form({ command: "INIT", media_type: "video/mp4", total_bytes: String(size), media_category: "tweet_video" }) });
    let j = await jsonOf(r);
    const mediaId = String((j.data as { id?: string } | undefined)?.id ?? "");
    if (!r.ok || !mediaId) throw new PublishError(`X recusou o envio do vídeo: ${errText(j)}`);
    const CH = 4 * 1024 * 1024;
    for (let off = 0, i = 0; off < size; off += CH, i++) {
      r = await this.f("https://api.x.com/2/media/upload", { method: "POST", headers: auth, body: form({ command: "APPEND", media_id: mediaId, segment_index: String(i), media: new Blob([new Uint8Array(readChunk(file, off, CH))]) }) });
      if (!r.ok) throw new Error(`X: falha ao enviar parte ${i} (HTTP ${r.status})`);
    }
    r = await this.f("https://api.x.com/2/media/upload", { method: "POST", headers: auth, body: form({ command: "FINALIZE", media_id: mediaId }) });
    j = await jsonOf(r);
    if (!r.ok) throw new PublishError(`X recusou o vídeo: ${errText(j)}`);
    let info = (j.data as { processing_info?: { state?: string; check_after_secs?: number } } | undefined)?.processing_info;
    for (let k = 0; info && info.state !== "succeeded" && k < 60; k++) {
      if (info.state === "failed") throw new PublishError("X não conseguiu processar o vídeo");
      await this.sleep((info.check_after_secs ?? 3) * 1000);
      j = await jsonOf(await this.f(`https://api.x.com/2/media/upload?command=STATUS&media_id=${mediaId}`, { headers: auth }));
      info = (j.data as { processing_info?: { state?: string; check_after_secs?: number } } | undefined)?.processing_info;
    }
    r = await this.f("https://api.x.com/2/tweets", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ text, media: { media_ids: [mediaId] } }) });
    j = await jsonOf(r);
    const id = (j.data as { id?: string } | undefined)?.id;
    if (!r.ok || !id) throw new PublishError(`X recusou o post: ${errText(j)}`);
    return { id, url: a.username ? `https://x.com/${a.username.replace(/^@/, "")}/status/${id}` : `https://x.com/i/web/status/${id}` };
  }

  private async publishTikTok(a: Account, file: string, title: string): Promise<{ id: string; url: string | null; note?: string }> {
    const token = await this.token(a);
    const h = { authorization: `Bearer ${token}`, "content-type": "application/json; charset=UTF-8" };
    const size = statSync(file).size;
    const MAX = 64 * 1024 * 1024;
    const chunk = size <= MAX ? size : 10 * 1024 * 1024;
    const count = size <= MAX ? 1 : Math.floor(size / chunk);
    const source_info = { source: "FILE_UPLOAD", video_size: size, chunk_size: chunk, total_chunk_count: count };
    const direct = a.tiktokPostMode === "direct";
    if (direct) {
      const ci = await jsonOf(await this.f("https://open.tiktokapis.com/v2/post/publish/creator_info/query/", { method: "POST", headers: h }));
      const opts = ((ci.data as { privacy_level_options?: string[] } | undefined)?.privacy_level_options) ?? [];
      if (opts.length && !opts.includes(a.tiktokPrivacy)) throw new PublishError(`privacidade ${a.tiktokPrivacy} indisponível nesta conta (opções: ${opts.join(", ")})`);
    }
    const url = direct ? "https://open.tiktokapis.com/v2/post/publish/video/init/" : "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/";
    const body = direct ? { post_info: { title, privacy_level: a.tiktokPrivacy, disable_comment: false, disable_duet: false, disable_stitch: false }, source_info } : { source_info };
    let r = await this.f(url, { method: "POST", headers: h, body: JSON.stringify(body) });
    const j = await jsonOf(r);
    const d = j.data as { publish_id?: string; upload_url?: string } | undefined;
    if (!r.ok || !d?.upload_url || !d.publish_id) throw new PublishError(`TikTok recusou: ${errText(j)}`);
    for (let i = 0; i < count; i++) {
      const from = i * chunk, to = i === count - 1 ? size - 1 : from + chunk - 1;
      r = await this.f(d.upload_url, { method: "PUT", headers: { "content-type": "video/mp4", "content-range": `bytes ${from}-${to}/${size}`, "content-length": String(to - from + 1) }, body: new Uint8Array(readChunk(file, from, to - from + 1)) });
      if (!r.ok) throw new Error(`TikTok: falha ao enviar parte ${i + 1} (HTTP ${r.status})`);
    }
    for (let k = 0; k < 40; k++) {
      const s = await jsonOf(await this.f("https://open.tiktokapis.com/v2/post/publish/status/fetch/", { method: "POST", headers: h, body: JSON.stringify({ publish_id: d.publish_id }) }));
      const st = (s.data as { status?: string; fail_reason?: string } | undefined);
      if (st?.status === "FAILED") throw new PublishError(`TikTok não publicou: ${st.fail_reason ?? "motivo não informado"}`);
      if (st?.status === "PUBLISH_COMPLETE" || st?.status === "SEND_TO_USER_INBOX") break;
      await this.sleep(5000);
    }
    return { id: d.publish_id, url: null, note: direct ? `publicado (${a.tiktokPrivacy === "SELF_ONLY" ? "privado até a auditoria do app no TikTok" : a.tiktokPrivacy})` : "enviado para a caixa de entrada do TikTok: finalize no app" };
  }

  private async publishInstagram(a: Account, file: string, caption: string): Promise<{ id: string; url: string | null; note?: string }> {
    const token = await this.token(a);
    if (!a.userId) throw new PublishError("ID do usuário do Instagram ausente: conecte a conta de novo");
    const base = `https://graph.instagram.com/${IG_VER}`;
    let r = await this.f(`${base}/${a.userId}/media`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ media_type: "REELS", upload_type: "resumable", caption, share_to_feed: true }) });
    let j = await jsonOf(r);
    const container = j.id as string | undefined;
    if (!r.ok || !container) throw new PublishError(`Instagram recusou: ${errText(j)}`);
    const size = statSync(file).size;
    r = await this.f(`https://rupload.facebook.com/ig-api-upload/${IG_VER}/${container}`, { method: "POST", headers: { authorization: `OAuth ${token}`, offset: "0", file_size: String(size) }, body: new Uint8Array(readChunk(file, 0, size)) });
    if (!r.ok) throw new Error(`Instagram: falha no envio do vídeo (HTTP ${r.status})`);
    for (let k = 0; k < 60; k++) {
      j = await jsonOf(await this.f(`${base}/${container}?fields=status_code,status&access_token=${encodeURIComponent(token)}`));
      if (j.status_code === "FINISHED") break;
      if (j.status_code === "ERROR" || j.status_code === "EXPIRED") throw new PublishError(`Instagram não processou o vídeo: ${String(j.status ?? j.status_code)}`);
      await this.sleep(5000);
    }
    r = await this.f(`${base}/${a.userId}/media_publish`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ creation_id: container }) });
    j = await jsonOf(r);
    const id = j.id as string | undefined;
    if (!r.ok || !id) throw new PublishError(`Instagram recusou a publicação: ${errText(j)}`);
    const pl = await jsonOf(await this.f(`${base}/${id}?fields=permalink&access_token=${encodeURIComponent(token)}`));
    return { id, url: (pl.permalink as string) ?? null };
  }
}
