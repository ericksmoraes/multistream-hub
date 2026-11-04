import { log } from "../log.js";
import type { SecretBox } from "./crypto.js";
import { detectPlatform } from "./platforms.js";
import type { Store } from "./types.js";

/**
 * Contagem de público por plataforma, pelas APIs oficiais (só leitura, credenciais do próprio usuário):
 *  - YouTube Data API v3: chave de API + ID do canal (UC...) -> vídeo ao vivo -> liveStreamingDetails.concurrentViewers
 *  - Twitch Helix: aplicativo (client id/secret, token de app) + login do canal -> streams.viewer_count
 *  - Kick API pública: aplicativo (client id/secret, token de app) + slug do canal -> livestreams.viewer_count
 * TikTok, Instagram, Facebook e X não oferecem contagem pública: aparecem como "sem contagem".
 */
export type Provider = "youtube" | "twitch" | "kick";
export const PROVIDERS: readonly Provider[] = ["youtube", "twitch", "kick"];
export interface ProviderCreds { apiKey?: string; clientId?: string; clientSecret?: string }

export interface AudienceRepo {
  getCreds(): Promise<Partial<Record<Provider, string>>>; // valores cifrados
  setCreds(p: Provider, enc: string | null): Promise<void>;
}
export class MemoryAudienceRepo implements AudienceRepo {
  m: Partial<Record<Provider, string>> = {};
  async getCreds() { return { ...this.m }; }
  async setCreds(p: Provider, enc: string | null) { if (enc) this.m[p] = enc; else delete this.m[p]; }
}

export interface DestAudience { destinationId: string; name: string; platform: string | null; viewers: number | null; status: "ok" | "offline" | "unsupported" | "no_channel" | "no_credentials" | "error"; message?: string }
export interface AudienceSnapshot { total: number | null; counted: number; updatedAt: string | null; destinations: DestAudience[] }

type Fetch = typeof fetch;
const sec = (s: number) => s * 1000;

export class AudienceService {
  private creds: Partial<Record<Provider, ProviderCreds>> = {};
  private tokens: Partial<Record<"twitch" | "kick", { token: string; exp: number }>> = {};
  private ytVideo = new Map<string, { id: string | null; at: number }>();
  private kickIds = new Map<string, number>();
  private snap: AudienceSnapshot = { total: null, counted: 0, updatedAt: null, destinations: [] };
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly o: {
    store: Store; repo: AudienceRepo; box: SecretBox; isLive: () => boolean; activeIds: () => string[];
    intervalMs?: number; fetch?: Fetch; timeoutMs?: number;
  }) {}

  private get f(): Fetch { return this.o.fetch ?? fetch; }

  async start(): Promise<void> {
    await this.reload();
    const loop = async () => {
      if (this.o.isLive()) await this.poll().catch((e: Error) => log("warn", "audience poll failed", { error: e.message }));
      else if (this.snap.updatedAt) { this.snap = { total: null, counted: 0, updatedAt: null, destinations: [] }; this.ytVideo.clear(); }
      this.timer = setTimeout(() => void loop(), this.o.intervalMs ?? 30_000);
    };
    this.timer = setTimeout(() => void loop(), 3000);
  }
  stop(): void { if (this.timer) clearTimeout(this.timer); }

  async reload(): Promise<void> {
    const enc = await this.o.repo.getCreds();
    this.creds = {};
    for (const p of PROVIDERS) if (enc[p]) this.creds[p] = JSON.parse(this.o.box.decrypt(enc[p]!)) as ProviderCreds;
    this.tokens = {};
  }

  /** Quais plataformas têm credenciais (nunca devolve os valores). */
  configured(): Record<Provider, boolean> {
    return { youtube: !!this.creds.youtube?.apiKey, twitch: !!this.creds.twitch?.clientId, kick: !!this.creds.kick?.clientId };
  }

  async setCredentials(p: Provider, c: ProviderCreds | null): Promise<void> {
    if (c) {
      const need = p === "youtube" ? ["apiKey"] : ["clientId", "clientSecret"];
      for (const k of need) {
        const v = (c as Record<string, unknown>)[k];
        if (typeof v !== "string" || v.trim().length < 4 || v.length > 300 || /\s/.test(v.trim())) throw new Error(`${k} inválido`);
      }
      const clean: ProviderCreds = p === "youtube" ? { apiKey: c.apiKey!.trim() } : { clientId: c.clientId!.trim(), clientSecret: c.clientSecret!.trim() };
      await this.o.repo.setCreds(p, this.o.box.encrypt(JSON.stringify(clean)));
    } else await this.o.repo.setCreds(p, null);
    await this.reload();
  }

  snapshot(): AudienceSnapshot { return this.snap; }

  private async get(url: string, init: RequestInit = {}): Promise<{ status: number; body: Record<string, unknown> }> {
    const r = await this.f(url, { ...init, signal: AbortSignal.timeout(this.o.timeoutMs ?? 8000) });
    const t = await r.text();
    let body: Record<string, unknown> = {};
    try { body = t ? (JSON.parse(t) as Record<string, unknown>) : {}; } catch { /* corpo não JSON */ }
    return { status: r.status, body };
  }

  private async appToken(p: "twitch" | "kick"): Promise<string> {
    const cached = this.tokens[p];
    if (cached && cached.exp > Date.now() + 60_000) return cached.token;
    const c = this.creds[p]!;
    const url = p === "twitch" ? "https://id.twitch.tv/oauth2/token" : "https://id.kick.com/oauth/token";
    const form = new URLSearchParams({ client_id: c.clientId!, client_secret: c.clientSecret!, grant_type: "client_credentials" });
    const r = await this.get(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
    const token = r.body.access_token;
    if (r.status !== 200 || typeof token !== "string") throw new Error(`credenciais recusadas pela ${p === "twitch" ? "Twitch" : "Kick"} (HTTP ${r.status})`);
    this.tokens[p] = { token, exp: Date.now() + sec(Number(r.body.expires_in) || 3600) };
    return token;
  }

  private async youtube(destId: string, channel: string): Promise<number | null> {
    const key = encodeURIComponent(this.creds.youtube!.apiKey!);
    let v = this.ytVideo.get(destId);
    // a busca custa 100 unidades da cota diária: no máximo uma a cada 5 min por destino
    if (!v || (!v.id && Date.now() - v.at > sec(300))) {
      const s = await this.get(`https://www.googleapis.com/youtube/v3/search?part=id&channelId=${encodeURIComponent(channel)}&eventType=live&type=video&maxResults=1&key=${key}`);
      if (s.status !== 200) throw new Error(`YouTube recusou a consulta (HTTP ${s.status})`);
      const items = (s.body.items as Array<{ id?: { videoId?: string } }> | undefined) ?? [];
      v = { id: items[0]?.id?.videoId ?? null, at: Date.now() };
      this.ytVideo.set(destId, v);
    }
    if (!v.id) return null;
    const r = await this.get(`https://www.googleapis.com/youtube/v3/videos?part=liveStreamingDetails&id=${encodeURIComponent(v.id)}&key=${key}`);
    if (r.status !== 200) throw new Error(`YouTube recusou a consulta (HTTP ${r.status})`);
    const d = ((r.body.items as Array<{ liveStreamingDetails?: { concurrentViewers?: string; actualEndTime?: string } }> | undefined) ?? [])[0]?.liveStreamingDetails;
    if (!d || d.actualEndTime) { this.ytVideo.delete(destId); return null; }
    return d.concurrentViewers !== undefined ? Number(d.concurrentViewers) : 0;
  }

  private async twitch(login: string): Promise<number | null> {
    const token = await this.appToken("twitch");
    const r = await this.get(`https://api.twitch.tv/helix/streams?user_login=${encodeURIComponent(login.toLowerCase())}`, {
      headers: { authorization: `Bearer ${token}`, "client-id": this.creds.twitch!.clientId! },
    });
    if (r.status === 401) delete this.tokens.twitch;
    if (r.status !== 200) throw new Error(`Twitch recusou a consulta (HTTP ${r.status})`);
    const s = ((r.body.data as Array<{ viewer_count?: number }> | undefined) ?? [])[0];
    return s ? Number(s.viewer_count ?? 0) : null;
  }

  private async kick(slug: string): Promise<number | null> {
    const token = await this.appToken("kick");
    const h = { authorization: `Bearer ${token}` };
    let id = this.kickIds.get(slug);
    if (id === undefined) {
      const c = await this.get(`https://api.kick.com/public/v1/channels?slug=${encodeURIComponent(slug.toLowerCase())}`, { headers: h });
      if (c.status === 401) delete this.tokens.kick;
      if (c.status !== 200) throw new Error(`Kick recusou a consulta (HTTP ${c.status})`);
      const ch = ((c.body.data as Array<{ broadcaster_user_id?: number }> | undefined) ?? [])[0];
      if (!ch?.broadcaster_user_id) throw new Error("canal do Kick não encontrado");
      id = ch.broadcaster_user_id;
      this.kickIds.set(slug, id);
    }
    const r = await this.get(`https://api.kick.com/public/v1/livestreams?broadcaster_user_id=${id}`, { headers: h });
    if (r.status !== 200) throw new Error(`Kick recusou a consulta (HTTP ${r.status})`);
    const s = ((r.body.data as Array<{ viewer_count?: number }> | undefined) ?? [])[0];
    return s ? Number(s.viewer_count ?? 0) : null;
  }

  /** Uma rodada: consulta cada destino no ar e soma. Exposto para testes. */
  async poll(): Promise<AudienceSnapshot> {
    const active = new Set(this.o.activeIds());
    const out: DestAudience[] = [];
    for (const d of this.o.store.list().filter((x) => active.has(x.id))) {
      const platform = detectPlatform(d.url)?.id ?? null;
      const base = { destinationId: d.id, name: d.name, platform };
      if (platform !== "youtube" && platform !== "twitch" && platform !== "kick") { out.push({ ...base, viewers: null, status: "unsupported" }); continue; }
      const configured = this.configured()[platform];
      if (!configured) { out.push({ ...base, viewers: null, status: "no_credentials" }); continue; }
      if (!d.audienceChannel) { out.push({ ...base, viewers: null, status: "no_channel" }); continue; }
      try {
        const v = platform === "youtube" ? await this.youtube(d.id, d.audienceChannel) : platform === "twitch" ? await this.twitch(d.audienceChannel) : await this.kick(d.audienceChannel);
        out.push({ ...base, viewers: v, status: v === null ? "offline" : "ok" });
      } catch (e) {
        out.push({ ...base, viewers: null, status: "error", message: (e as Error).message });
      }
    }
    const counted = out.filter((x) => x.status === "ok");
    this.snap = { total: counted.length ? counted.reduce((a, x) => a + (x.viewers ?? 0), 0) : null, counted: counted.length, updatedAt: new Date().toISOString(), destinations: out };
    return this.snap;
  }
}
