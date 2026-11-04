import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { AuthError, type AuthService } from "./auth/service.js";
import { publicUser, ROLE_RANK, type AuditRepo, type Role, type User, type UserRepo } from "./auth/types.js";
import { SESSION_LIMITS, type AdminSessions } from "./db/admin-sessions.js";
import type { HistoryReader } from "./db/history.js";
import type { HealthMonitor } from "./engine/health.js";
import type { LiveTestRunner, TestSpecInput } from "./engine/livetest.js";
import { PLATFORMS } from "./engine/platforms.js";
import { PROVIDERS, type AudienceService, type Provider } from "./engine/audience.js";
import type { PreviewService } from "./engine/preview.js";
import type { SecurityService } from "./engine/security.js";
import type { ServerInfo } from "./engine/server-info.js";
import { createReadStream, statSync } from "node:fs";
import type { ClipService, ClipRepo } from "./engine/clips.js";
import type { SettingsService } from "./engine/settings.js";
import { NETWORKS, type SocialService, type SocialRepo } from "./engine/social.js";
import type { Network } from "./engine/ai.js";
import { safeEqual } from "./engine/crypto.js";
import type { AuthRequest, Engine } from "./engine/engine.js";
import { ConflictError, DuplicateError } from "./engine/types.js";
import { ValidationError, validateDestination, type DestinationInput } from "./engine/validate.js";
import { log } from "./log.js";

export const APP_NAME = "multistream-hub-api";
const MAX_BODY = 16 * 1024;
const COOKIE = "msh_session";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AppDeps {
  engine: Engine;
  adminToken: string;
  sessions: AdminSessions;
  users: UserRepo;
  auth: AuthService;
  audit: AuditRepo;
  history: HistoryReader;
  sseIntervalMs?: number;
  health?: HealthMonitor;
  tests?: LiveTestRunner;
  audience?: AudienceService;
  preview?: PreviewService;
  security?: SecurityService;
  serverInfo?: ServerInfo;
  settings?: SettingsService;
  clips?: ClipService;
  clipRepo?: ClipRepo;
  social?: SocialService;
  socialRepo?: SocialRepo;
}

class HttpError extends Error {
  constructor(public readonly status: number, public readonly code: string, message?: string) {
    super(message ?? code);
  }
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
  res.end(status === 204 ? undefined : JSON.stringify(body));
}

/** Corpos já lidos, para a auditoria (sanitizados antes de gravar). */
const parsedBodies = new WeakMap<IncomingMessage, unknown>();

async function readJson(req: IncomingMessage): Promise<unknown> {
  const v = await readJsonRaw(req);
  parsedBodies.set(req, v);
  return v;
}

async function readJsonRaw(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > MAX_BODY) throw new HttpError(413, "payload_too_large");
    chunks.push(c);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid_json");
  }
}

function cookie(req: IncomingMessage, name: string): string | null {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

/** IP do cliente: o Nginx envia X-Real-IP; só confiamos nele quando a conexão vem de loopback. */
function clientIp(req: IncomingMessage): string {
  const remote = req.socket.remoteAddress ?? "";
  const fwd = req.headers["x-real-ip"];
  if (typeof fwd === "string" && /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(remote)) return fwd;
  return remote;
}

/** Limite de tentativas de login por IP (o bloqueio por usuário fica no AuthService; o fail2ban bane no firewall). */
class LoginLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly max = 10, private readonly windowMs = 60_000) {}
  blocked(ip: string): boolean {
    const now = Date.now();
    const h = (this.hits.get(ip) ?? []).filter((t) => now - t < this.windowMs);
    this.hits.set(ip, h);
    return h.length >= this.max;
  }
  fail(ip: string): void {
    this.hits.set(ip, [...(this.hits.get(ip) ?? []), Date.now()]);
  }
  reset(ip: string): void {
    this.hits.delete(ip);
  }
}

/**
 * API HTTP. Rotas sem o prefixo /api (o Nginx remove o prefixo).
 * /health é público. /engine/* e /admin/* aceitam "Authorization: Bearer <ADMIN_API_TOKEN>" (CLI, como admin)
 * ou o cookie de sessão de um usuário, com papéis viewer < operator < admin. Pelo navegador, toda requisição
 * que altera estado exige X-MSH-CSRF: 1 e Origin do próprio site. Tudo que altera algo vai para a auditoria.
 */
interface Ctx {
  via: "bearer" | "cookie";
  actor: string;
  role: Role;
  user: User | null;
  sessionId: string | null;
}
interface AuditInfo { actor?: string; role?: Role | null; details?: Record<string, unknown>; target?: string }

const mustEnroll = (u: User) => u.role === "admin" && !u.totpSecretEnc;
const SECRET_KEY = /key|password|senha|token|secret|totp|code|current|next/i;

/** Corpo da requisição para a auditoria, sem nenhum campo que possa conter segredo. */
function sanitize(v: unknown, depth = 0): unknown {
  if (depth > 3) return "…";
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => sanitize(x, depth + 1));
  if (v && typeof v === "object")
    return Object.fromEntries(Object.entries(v).filter(([k]) => !SECRET_KEY.test(k)).map(([k, x]) => [k, sanitize(x, depth + 1)]));
  return typeof v === "string" ? v.slice(0, 200) : v;
}

/** Nome estável da ação: método + rota com ids trocados por :id. */
function actionName(method: string, path: string): { action: string; target: string | null } {
  let target: string | null = null;
  const tpl = path.split("/").map((p) => {
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(p) || /^\d+$/.test(p) || /^[A-Za-z0-9_-]{16}$/.test(p) && path.includes("/sessions/")) {
      target = p;
      return ":id";
    }
    return p;
  }).join("/");
  return { action: `${method} ${tpl}`, target };
}

export function buildServer(version = process.env.APP_VERSION ?? "dev", deps?: AppDeps): Server {
  const limiter = new LoginLimiter();
  const audits = new WeakMap<ServerResponse, AuditInfo>();

  /** Registra na auditoria toda requisição que altera algo (e exportações), com o resultado. */
  function record(req: IncomingMessage, res: ServerResponse): void {
    if (!deps) return;
    const method = req.method ?? "GET";
    const path = new URL(req.url ?? "/", "http://localhost").pathname.replace(/\/+$/, "");
    if (path === "/health" || (method === "GET" && !path.startsWith("/admin/audit.csv"))) return;
    if (path === "/auth/me") return;
    const info = audits.get(res) ?? {};
    const { action, target } = actionName(method, path);
    const st = res.statusCode;
    const result = st < 400 ? "ok" : st < 500 ? "denied" : "error";
    const details: Record<string, unknown> = { status: st, ...(info.details ?? {}) };
    const body = parsedBodies.get(req);
    if (body !== undefined) details.body = sanitize(body);
    void deps.audit.append({ actor: info.actor ?? "anônimo", role: info.role ?? null, ip: clientIp(req), action, target: info.target ?? target, result, details })
      .catch((e: Error) => log("error", "audit append failed", { error: e.message }));
  }

  const server = createServer((req, res) => {
    res.once("finish", () => record(req, res));
    void handle(req, res).catch((e: unknown) => {
      if (res.headersSent) return void res.end();
      if (e instanceof AuthError) return send(res, e.status, { error: e.code, message: e.message });
      if (e instanceof HttpError) return send(res, e.status, { error: e.code, message: e.message });
      if (e instanceof ValidationError) return send(res, 400, { error: "validation", field: e.field, message: e.message });
      if (e instanceof DuplicateError) return send(res, 409, { error: "duplicate", message: e.message });
      if (e instanceof ConflictError) return send(res, 409, { error: "conflict", message: e.message });
      log("error", "request failed", { error: (e as Error).message });
      send(res, 500, { error: "internal" });
    });
  });

  /** Quem está chamando: CLI (Bearer, como admin "cli(root)") ou usuário do painel (cookie de sessão). */
  async function identify(req: IncomingMessage): Promise<Ctx | null> {
    if (!deps) return null;
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
    if (m) return deps.adminToken.length >= 32 && safeEqual(m[1]!, deps.adminToken) ? { via: "bearer", actor: "cli(root)", role: "admin", user: null, sessionId: null } : null;
    const c = cookie(req, COOKIE);
    if (!c) return null;
    const s = await deps.sessions.validate(c);
    if (!s) return null;
    const u = await deps.users.byId(s.userId);
    if (!u || u.disabled) return null;
    return { via: "cookie", actor: u.username, role: u.role, user: u, sessionId: s.sessionId };
  }

  /** Requisições do navegador que alteram estado: cabeçalho anti-CSRF + Origin do próprio site. */
  function csrfOk(req: IncomingMessage): boolean {
    if (req.headers["x-msh-csrf"] !== "1") return false;
    const origin = req.headers.origin ?? req.headers.referer;
    const host = req.headers.host;
    if (!origin || !host) return false;
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }

  function need(ctx: Ctx, role: Role): void {
    if (ROLE_RANK[ctx.role] < ROLE_RANK[role]) throw new HttpError(403, "forbidden", `ação permitida só para ${role === "admin" ? "administradores" : "operadores e administradores"}`);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method ?? "GET";

    if (method === "GET" && path === "/health") return send(res, 200, { status: "ok", service: APP_NAME, version });
    if (!deps) throw new HttpError(404, "not_found");
    const ip = clientIp(req);
    const ctx = await identify(req);
    if (ctx) audits.set(res, { actor: ctx.actor, role: ctx.role });
    if (method !== "GET" && ctx?.via !== "bearer" && !csrfOk(req)) throw new HttpError(403, "csrf", "requisição bloqueada (origem inválida)");

    // ---------- login e conta
    if (path.startsWith("/auth/")) {
      const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
      const setCookie = (v: string, maxAge: number) => `${COOKIE}=${v}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`;
      if (method === "GET" && path === "/auth/me") {
        const setupRequired = await deps.auth.setupRequired();
        if (!ctx || !ctx.user) return send(res, 200, { authenticated: false, setupRequired });
        return send(res, 200, { authenticated: true, setupRequired, user: publicUser(ctx.user), mustEnroll2fa: mustEnroll(ctx.user),
          session: { idleMinutes: SESSION_LIMITS.idleMinutes, maxHours: SESSION_LIMITS.maxHours } });
      }
      if (method === "POST" && path === "/auth/login") {
        if (limiter.blocked(ip)) throw new HttpError(429, "too_many_attempts", "muitas tentativas deste endereço; aguarde 1 minuto");
        const body = (await readJson(req)) as { username?: unknown; password?: unknown; totp?: unknown };
        const who = typeof body.username === "string" ? body.username.trim().toLowerCase().slice(0, 40) : "?";
        audits.set(res, { actor: who, role: null, details: { username: who } });
        try {
          const r = await deps.auth.login(body.username, body.password, body.totp, ip, String(req.headers["user-agent"] ?? "") || null);
          limiter.reset(ip);
          audits.set(res, { actor: r.user.username, role: r.user.role, details: { username: who } });
          log("info", "panel login", { ip, user: r.user.username });
          return send(res, 200, { authenticated: true, user: publicUser(r.user), mustEnroll2fa: r.mustEnroll2fa },
            { "set-cookie": setCookie(r.token, SESSION_LIMITS.maxHours * 3600) });
        } catch (e) {
          if (e instanceof AuthError) audits.set(res, { ...audits.get(res), details: { username: who, reason: e.code } });
          if (e instanceof AuthError && e.code !== "totp_required") {
            limiter.fail(ip);
            log("warn", "panel login failed", { ip, user: who, reason: e.code }); // o fail2ban lê esta linha
          }
          throw e;
        }
      }
      if (method === "POST" && path === "/auth/logout") {
        const c = cookie(req, COOKIE);
        if (c) await deps.sessions.destroy(c);
        return send(res, 200, { authenticated: false }, { "set-cookie": setCookie("", 0) });
      }
      if (!ctx?.user) throw new HttpError(401, "unauthorized");
      const u = ctx.user;
      const body = method === "POST" ? ((await readJson(req)) as Record<string, unknown>) : {};
      if (method === "POST" && path === "/auth/password") {
        await deps.auth.changePassword(u, body.current, body.next, ctx.sessionId);
        return send(res, 200, { changed: true });
      }
      if (method === "POST" && path === "/auth/2fa/setup") return send(res, 200, await deps.auth.totpSetup(u));
      if (method === "POST" && path === "/auth/2fa/enable") { await deps.auth.totpEnable(u, body.code); return send(res, 200, { totpEnabled: true }); }
      if (method === "POST" && path === "/auth/2fa/disable") { await deps.auth.totpDisable(u, body.password, body.code); return send(res, 200, { totpEnabled: false }); }
      throw new HttpError(404, "not_found");
    }

    // volta do login das redes sociais: sem sessão (o cookie SameSite=Strict não vem nesse redirecionamento);
    // o parâmetro "state" (aleatório, uso único, 10 min) é o que autoriza.
    const cb = /^\/social\/(x|tiktok|instagram)\/callback$/.exec(path);
    if (cb && method === "GET" && deps.social) {
      const net = cb[1] as Network;
      let msg = "ok";
      try {
        if (url.searchParams.get("error")) throw new Error(url.searchParams.get("error_description") ?? url.searchParams.get("error") ?? "cancelado");
        await deps.social.callback(net, url.searchParams.get("code") ?? "", url.searchParams.get("state") ?? "");
        audits.set(res, { actor: "login-rede", details: { network: net } });
      } catch (e) { msg = (e as Error).message; audits.set(res, { actor: "login-rede", details: { network: net, error: msg.slice(0, 120) } }); }
      res.writeHead(302, { location: `/#publicacao?rede=${net}&resultado=${encodeURIComponent(msg)}`, "cache-control": "no-store" });
      return void res.end();
    }

    if (!path.startsWith("/engine") && !path.startsWith("/admin")) throw new HttpError(404, "not_found");
    if (!ctx) throw new HttpError(401, "unauthorized");
    if (ctx.user && mustEnroll(ctx.user)) throw new HttpError(403, "2fa_required", "ative o 2FA para continuar (obrigatório para administradores)");

    if (path.startsWith("/admin")) {
      need(ctx, "admin");
      return adminRoutes(req, res, url, path, method, ctx);
    }
    if (method !== "GET") need(ctx, "operator");

    const e = deps.engine;
    const seg = path.split("/").filter(Boolean); // ["engine", ...]

    if (method === "GET" && path === "/engine/status") return send(res, 200, e.status());
    if (method === "GET" && path === "/engine/stream") return stream(req, res, e, deps.sseIntervalMs ?? 1000);
    if (method === "POST" && path === "/engine/arm") { await e.arm(); return send(res, 200, e.status()); }
    if (method === "POST" && path === "/engine/disarm") { await e.disarm(); return send(res, 200, e.status()); }
    if (method === "GET" && path === "/engine/ingest") return send(res, 200, e.status().ingest);
    if (method === "POST" && path === "/engine/ingest/rotate") {
      need(ctx, "admin");
      const r = await e.rotateIngestKey();
      return send(res, 200, { ...r, note: "Guarde esta key agora: ela não será mostrada de novo." });
    }
    if (method === "GET" && path === "/engine/history/sessions") {
      return send(res, 200, await deps.history.sessions(limitParam(url, 20, 200)));
    }
    if (method === "GET" && path === "/engine/history/events") {
      const dest = url.searchParams.get("destination") ?? undefined;
      const sess = url.searchParams.get("session");
      if (dest && !UUID.test(dest)) throw new HttpError(400, "invalid_destination");
      if (sess !== null && !/^\d{1,18}$/.test(sess)) throw new HttpError(400, "invalid_session");
      return send(res, 200, await deps.history.events({
        limit: limitParam(url, 100, 500),
        ...(dest ? { destinationId: dest } : {}),
        ...(sess !== null ? { sessionId: Number(sess) } : {}),
      }));
    }
    if (method === "GET" && path === "/engine/platforms") return send(res, 200, PLATFORMS);
    if (method === "POST" && path === "/engine/pause") { await e.pause(); return send(res, 200, e.status()); }
    if (method === "POST" && path === "/engine/resume") { await e.resume(); return send(res, 200, e.status()); }
    if (path === "/engine/settings" && deps.settings) {
      if (method === "GET") return send(res, 200, deps.settings.public());
      if (method === "PUT") {
        need(ctx, "admin");
        try { await deps.settings.update((await readJson(req)) as Record<string, unknown>); } catch (err) { throw new HttpError(400, "invalid_settings", (err as Error).message); }
        e.setSlateText(deps.settings.get("live").slateText);
        return send(res, 200, deps.settings.public());
      }
    }
    if (seg[1] === "clips" && deps.clips && deps.clipRepo) {
      const id = seg[2];
      if (!id && method === "GET") return send(res, 200, (await deps.clipRepo.list(limitParam(url, 50, 200))).filter((c) => c.status !== "discarded").map(pubClip));
      if (!id && method === "POST") {
        const b = (await readJson(req)) as { lastSeconds?: unknown };
        const n = Number(b.lastSeconds ?? 60);
        if (![30, 60, 120].includes(n)) throw new HttpError(400, "invalid", "escolha 30, 60 ou 120 segundos");
        try { return send(res, 201, pubClip(await deps.clips.manual(n))); }
        catch (err) { throw new HttpError(409, "clip_failed", (err as Error).message); }
      }
      if (id && !/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(404, "not_found");
      const c = id ? await deps.clipRepo.get(id) : null;
      if (!c) throw new HttpError(404, "not_found");
      if (seg[3] === "file" && method === "GET") {
        const kind = url.searchParams.get("kind") ?? "horizontal";
        if (!["horizontal", "vertical", "thumb"].includes(kind)) throw new HttpError(400, "invalid");
        const f = deps.clips.file(c, kind as "horizontal");
        if (!f) throw new HttpError(404, "not_found");
        return sendFile(req, res, f, kind === "thumb" ? "image/jpeg" : "video/mp4");
      }
      if (seg[3] === "approve" && method === "POST") { try { return send(res, 200, pubClip(await deps.clips.approve(id!))); } catch (err) { throw new HttpError(409, "invalid", (err as Error).message); } }
      if (seg[3] === "discard" && method === "POST") { await deps.clips.discard(id!); return send(res, 200, { discarded: true }); }
      if (!seg[3] && method === "PATCH") {
        const b = (await readJson(req)) as { title?: unknown };
        if (typeof b.title !== "string" || !b.title.trim()) throw new HttpError(400, "invalid", "título obrigatório");
        return send(res, 200, pubClip((await deps.clips.rename(id!, b.title.trim()))!));
      }
    }
    if (seg[1] === "social" && deps.social) {
      const s = deps.social;
      if (seg[2] === "accounts" && !seg[3] && method === "GET") return send(res, 200, await s.publicAccounts());
      const net = seg[3] as Network;
      if (seg[2] === "accounts" && NETWORKS.includes(net) && method === "PUT") {
        need(ctx, "admin");
        try { await s.configure(net, (await readJson(req)) as Record<string, unknown>); } catch (err) { throw new HttpError(400, "invalid", (err as Error).message); }
        return send(res, 200, await s.publicAccounts());
      }
      if (seg[2] === "connect" && NETWORKS.includes(net) && method === "POST") {
        need(ctx, "admin");
        const proto = req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
        const redirect = `${proto}://${req.headers.host}/api/social/${net}/callback`;
        try { return send(res, 200, { url: await s.authorizeUrl(net, redirect), redirectUri: redirect }); } catch (err) { throw new HttpError(400, "invalid", (err as Error).message); }
      }
      if (seg[2] === "posts" && !seg[3] && method === "GET" && deps.socialRepo) return send(res, 200, await deps.socialRepo.posts(limitParam(url, 50, 200)));
      const pid = seg[3];
      if (seg[2] === "posts" && pid && /^[0-9a-f-]{36}$/.test(pid)) {
        try {
          if (seg[4] === "publish" && method === "POST") { need(ctx, "admin"); const b = (await readJson(req)) as { caption?: unknown }; return send(res, 200, await s.approvePost(pid, typeof b.caption === "string" ? b.caption : undefined)); }
          if (!seg[4] && method === "PATCH") { need(ctx, "admin"); const b = (await readJson(req)) as { caption?: unknown }; return send(res, 200, await s.editPost(pid, String(b.caption ?? ""))); }
          if (seg[4] === "cancel" && method === "POST") { await s.cancelPost(pid); return send(res, 200, { canceled: true }); }
        } catch (err) { if (err instanceof HttpError) throw err; throw new HttpError(409, "invalid", (err as Error).message); }
      }
    }
    if (method === "GET" && path === "/engine/preview.jpg") {
      const jpeg = await deps.preview?.get(e.previewPath());
      if (!jpeg) return void res.writeHead(204, { "cache-control": "no-store" }).end();
      res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "no-store", "content-length": String(jpeg.length) });
      return void res.end(jpeg);
    }
    if (method === "GET" && path === "/engine/server") {
      const si = deps.serverInfo;
      return send(res, 200, { localIps: si?.localIps() ?? [], publicIp: (await si?.publicIp()) ?? null });
    }
    if (method === "GET" && path === "/engine/security") {
      const issues = (await deps.security?.issues()) ?? [];
      if (req.headers["x-forwarded-proto"] !== "https" && ctx.via === "cookie")
        issues.unshift({ id: "no_https", level: "critical", message: "Conexão sem HTTPS: use https:// no endereço" });
      return send(res, 200, { secure: issues.length === 0, issues });
    }
    if (path === "/engine/audience/providers") {
      if (!deps.audience) throw new HttpError(404, "not_found");
      if (method === "GET") return send(res, 200, deps.audience.configured());
      if (method === "PUT") {
        need(ctx, "admin");
        const b = (await readJson(req)) as { provider?: unknown; apiKey?: unknown; clientId?: unknown; clientSecret?: unknown; remove?: unknown };
        if (!PROVIDERS.includes(b.provider as Provider)) throw new HttpError(400, "invalid_provider", "plataforma deve ser youtube, twitch ou kick");
        try {
          await deps.audience.setCredentials(b.provider as Provider, b.remove === true ? null : { apiKey: b.apiKey as string, clientId: b.clientId as string, clientSecret: b.clientSecret as string });
        } catch (err) { throw new HttpError(400, "invalid_credentials", (err as Error).message); }
        return send(res, 200, deps.audience.configured());
      }
    }
    if (seg[1] === "tests") {
      const t = deps.tests;
      if (!t) throw new HttpError(404, "not_found");
      if (method === "POST" && seg.length === 2) {
        const body = (await readJson(req)) as TestSpecInput;
        if (Array.isArray(body.targets) && body.targets.some((x) => (x as { output?: unknown })?.output === "real")) need(ctx, "admin");
        return send(res, 201, await t.start(body));
      }
      if (method === "GET" && seg.length === 2) return send(res, 200, await t.list(limitParam(url, 20, 100)));
      if (method === "GET" && seg[2] === "current" && seg.length === 3) return send(res, 200, { current: t.status(), last: t.last });
      if (method === "POST" && seg[2] === "current" && seg[3] === "cancel") {
        const r = await t.cancel();
        return r ? send(res, 200, r) : send(res, 409, { error: "no_test", message: "nenhum teste em andamento" });
      }
      if (method === "GET" && seg[2] && /^\d{1,18}$/.test(seg[2]) && seg.length === 3) {
        const r = await t.get(Number(seg[2]));
        return r ? send(res, 200, r) : send(res, 404, { error: "not_found" });
      }
      throw new HttpError(404, "not_found");
    }
    if (method === "POST" && path === "/engine/check") {
      if (!deps.health) throw new HttpError(404, "not_found");
      await deps.health.checkAll();
      return send(res, 200, e.listDestinations().map((d) => ({ id: d.id, name: d.name, health: d.health })));
    }
    if (seg[1] === "destinations") {
      const id = seg[2];
      if (id && !UUID.test(id)) throw new HttpError(404, "not_found");
      if (!id && method === "GET") return send(res, 200, e.listDestinations());
      if (!id && method === "POST") {
        need(ctx, "admin");
        const v = validateDestination((await readJson(req)) as DestinationInput, false);
        return send(res, 201, await e.addDestination(v));
      }
      if (id && seg.length === 3) {
        if (method === "GET") {
          const d = e.listDestinations().find((x) => x.id === id);
          return d ? send(res, 200, d) : send(res, 404, { error: "not_found" });
        }
        if (method === "PATCH") {
          const raw = (await readJson(req)) as DestinationInput;
          if (Object.keys(raw ?? {}).some((k) => k !== "enabled")) need(ctx, "admin"); // operador só habilita/desabilita
          const v = validateDestination(raw, true);
          const d = await e.updateDestination(id, v);
          return d ? send(res, 200, d) : send(res, 404, { error: "not_found" });
        }
        if (method === "DELETE") {
          need(ctx, "admin");
          return (await e.removeDestination(id)) ? send(res, 204, {}) : send(res, 404, { error: "not_found" });
        }
      }
      if (id && seg[3] === "check" && method === "POST") {
        if (!deps.health) throw new HttpError(404, "not_found");
        if (!e.listDestinations().some((x) => x.id === id)) throw new HttpError(404, "not_found");
        if (e.isRunning(id)) return send(res, 200, { skipped: "no ar", health: deps.health.effective(id) });
        await deps.health.checkOne(id);
        return send(res, 200, { health: deps.health.effective(id) });
      }
      if (id && seg[3] === "checks" && method === "GET") {
        if (!deps.health) throw new HttpError(404, "not_found");
        const hours = Math.min(Math.max(Number(url.searchParams.get("hours") ?? 24) || 24, 1), 24 * 30);
        return send(res, 200, await deps.health.history(id, hours));
      }
      if (id && seg[3] === "restart" && method === "POST") {
        return (await e.restartDestination(id)) ? send(res, 200, { restarted: true }) : send(res, 409, { error: "not_running" });
      }
    }
    throw new HttpError(404, "not_found");
  }

  async function adminRoutes(req: IncomingMessage, res: ServerResponse, url: URL, path: string, method: string, ctx: Ctx): Promise<void> {
    const d = deps!;
    const seg = path.split("/").filter(Boolean); // ["admin", ...]
    // ----- usuários
    if (seg[1] === "users") {
      const id = seg[2];
      if (!id && method === "GET") return send(res, 200, (await d.users.list()).map(publicUser));
      if (!id && method === "POST") {
        const b = (await readJson(req)) as { username?: unknown; role?: unknown; password?: unknown };
        const r = await d.auth.createUser(b.username, b.role, b.password);
        audits.set(res, { ...audits.get(res), target: r.user.username });
        return send(res, 201, { user: publicUser(r.user), generatedPassword: r.generatedPassword });
      }
      const u = id ? await d.users.byId(id) : null;
      if (!u) throw new HttpError(404, "not_found");
      audits.set(res, { ...audits.get(res), target: u.username });
      if (method === "PATCH") {
        const b = (await readJson(req)) as { role?: unknown; disabled?: unknown; resetPassword?: unknown; reset2fa?: unknown; unlock?: unknown };
        let generatedPassword: string | null = null;
        if (b.role !== undefined && b.role !== u.role) {
          await d.auth.assertNotLastAdmin(u);
          await d.users.update(u.id, { role: d.auth.validateRole(b.role) });
          await d.sessions.destroyUser(u.id); // papel novo vale a partir do próximo login
        }
        if (b.disabled !== undefined) {
          if (typeof b.disabled !== "boolean") throw new HttpError(400, "invalid", "disabled deve ser true/false");
          if (b.disabled) {
            if (ctx.user?.id === u.id) throw new HttpError(409, "self", "você não pode desativar a si mesmo");
            await d.auth.assertNotLastAdmin(u);
            await d.sessions.destroyUser(u.id);
          }
          await d.users.update(u.id, { disabled: b.disabled });
        }
        if (b.unlock === true) await d.users.update(u.id, { failedLogins: 0, lockedUntil: null });
        if (b.reset2fa === true) {
          await d.users.update(u.id, { totpSecretEnc: null, totpPendingEnc: null, totpLastStep: null });
          await d.sessions.destroyUser(u.id);
        }
        if (b.resetPassword === true) generatedPassword = await d.auth.resetPassword(u);
        return send(res, 200, { user: publicUser((await d.users.byId(u.id))!), generatedPassword });
      }
      if (method === "DELETE") {
        if (ctx.user?.id === u.id) throw new HttpError(409, "self", "você não pode remover a si mesmo");
        await d.auth.assertNotLastAdmin(u);
        await d.users.remove(u.id);
        return send(res, 204, {});
      }
    }
    // ----- sessões
    if (seg[1] === "sessions") {
      if (!seg[2] && method === "GET") {
        const names = new Map((await d.users.list()).map((u) => [u.id, u.username]));
        return send(res, 200, (await d.sessions.list()).map((x) => ({ ...x, username: names.get(x.userId) ?? "?", current: x.id === ctx.sessionId })));
      }
      if (seg[2] && method === "DELETE") return (await d.sessions.destroyById(seg[2])) ? send(res, 204, {}) : send(res, 404, { error: "not_found" });
    }
    // ----- auditoria
    if (path === "/admin/audit" && method === "GET") {
      return send(res, 200, await d.audit.query(auditQuery(url, 200, 1000)));
    }
    if (path === "/admin/audit/verify" && method === "GET") return send(res, 200, await d.audit.verify());
    // ações feitas fora da API pela CLI (como root no servidor) e registradas por ela
    if (path === "/admin/audit/note" && method === "POST" && ctx.via === "bearer") {
      const b = (await readJson(req)) as { action?: unknown };
      if (!["token.rotate", "backup.ok", "backup.copy_failed", "backup.restored"].includes(String(b.action))) throw new HttpError(400, "invalid_action");
      audits.set(res, { ...audits.get(res), details: { note: b.action } });
      return send(res, 200, { noted: true });
    }
    if (path === "/admin/audit.csv" && method === "GET") {
      const rows = await d.audit.query(auditQuery(url, 10000, 100000));
      const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
      const csv = ["id,at,actor,role,ip,action,target,result,details,hash",
        ...rows.map((r) => [r.id, r.at, r.actor, r.role, r.ip, r.action, r.target, r.result, JSON.stringify(r.details), r.hash].map(esc).join(","))].join("\n");
      res.writeHead(200, { "content-type": "text/csv; charset=utf-8", "content-disposition": "attachment; filename=auditoria.csv", "cache-control": "no-store" });
      return void res.end(csv);
    }
    throw new HttpError(404, "not_found");
  }

  return server;
}

/** Corte como aparece na API (sem o caminho interno dos arquivos). */
function pubClip(c: import("./engine/clips.js").Clip) {
  const o: Record<string, unknown> = { ...c };
  delete o.dir;
  return o;
}

/** Envia arquivo com suporte a Range (o player do navegador pede trechos do vídeo). */
function sendFile(req: IncomingMessage, res: ServerResponse, file: string, type: string): void {
  const size = statSync(file).size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
  if (m) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
    if (start >= size || start > end) { res.writeHead(416, { "content-range": `bytes */${size}` }); return void res.end(); }
    res.writeHead(206, { "content-type": type, "content-range": `bytes ${start}-${end}/${size}`, "accept-ranges": "bytes", "content-length": String(end - start + 1), "cache-control": "private, max-age=300" });
    createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { "content-type": type, "content-length": String(size), "accept-ranges": "bytes", "cache-control": "private, max-age=300" });
  createReadStream(file).pipe(res);
}

function auditQuery(url: URL, def: number, max: number) {
  const q = url.searchParams;
  const iso = (v: string | null) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : undefined);
  const since = iso(q.get("since")), until = iso(q.get("until"));
  return {
    limit: limitParam(url, def, max),
    ...(q.get("actor") ? { actor: q.get("actor")!.slice(0, 100) } : {}),
    ...(q.get("action") ? { action: q.get("action")!.slice(0, 100) } : {}),
    ...(since ? { since } : {}),
    ...(until ? { until } : {}),
  };
}

function limitParam(url: URL, def: number, max: number): number {
  const n = Number(url.searchParams.get("limit") ?? def);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : def;
}

/** Server-Sent Events: envia o status a cada intervalo. O navegador reconecta sozinho se cair. */
function stream(req: IncomingMessage, res: ServerResponse, engine: Engine, intervalMs: number): void {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-store",
    connection: "keep-alive",
    "x-accel-buffering": "no", // o Nginx não acumula a resposta
  });
  res.write("retry: 2000\n\n");
  let last = "";
  let beat = 0;
  const push = () => {
    const data = JSON.stringify(engine.status());
    if (data !== last) {
      res.write(`event: status\ndata: ${data}\n\n`);
      last = data;
    } else if (++beat % 15 === 0) res.write(": ping\n\n");
  };
  push();
  const t = setInterval(push, intervalMs);
  req.on("close", () => clearInterval(t));
}

/** Servidor de autenticação do MediaMTX (authMethod: http). Escuta só em loopback. */
export function buildAuthServer(engine: Engine): Server {
  return createServer((req, res) => {
    void (async () => {
      if (req.method !== "POST" || req.url !== "/mediamtx/auth") return send(res, 404, { error: "not_found" });
      let body: AuthRequest;
      try {
        body = (await readJson(req)) as AuthRequest;
      } catch {
        return send(res, 400, { error: "invalid_json" });
      }
      const ok = engine.authorize(body);
      if (body.action === "publish" || !ok)
        log(ok ? "info" : "warn", ok ? "ingest authorized" : "ingest denied", { action: body.action, path: body.path, ip: body.ip, user: body.user });
      res.writeHead(ok ? 200 : 401).end();
    })().catch(() => res.writeHead(500).end());
  });
}
