import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AdminSessions } from "./db/admin-sessions.js";
import { SESSION_TTL_HOURS } from "./db/admin-sessions.js";
import type { HistoryReader } from "./db/history.js";
import type { HealthMonitor } from "./engine/health.js";
import type { LiveTestRunner, TestSpecInput } from "./engine/livetest.js";
import { PLATFORMS } from "./engine/platforms.js";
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
  history: HistoryReader;
  sseIntervalMs?: number;
  health?: HealthMonitor;
  tests?: LiveTestRunner;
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

async function readJson(req: IncomingMessage): Promise<unknown> {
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

/** Limite simples de tentativas de login por IP (Etapa 6 traz o tratamento completo de força bruta). */
class LoginLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly max = 5, private readonly windowMs = 60_000) {}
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
 * /health é público. /engine/* aceita "Authorization: Bearer <ADMIN_API_TOKEN>" (CLI) ou o cookie de sessão
 * do painel; com cookie, toda requisição que altera estado exige o cabeçalho X-MSH-CSRF: 1.
 */
export function buildServer(version = process.env.APP_VERSION ?? "dev", deps?: AppDeps): Server {
  const limiter = new LoginLimiter();
  const server = createServer((req, res) => {
    void handle(req, res).catch((e: unknown) => {
      if (res.headersSent) return void res.end();
      if (e instanceof HttpError) return send(res, e.status, { error: e.code, message: e.message });
      if (e instanceof ValidationError) return send(res, 400, { error: "validation", field: e.field, message: e.message });
      if (e instanceof DuplicateError) return send(res, 409, { error: "duplicate", message: e.message });
      if (e instanceof ConflictError) return send(res, 409, { error: "conflict", message: e.message });
      log("error", "request failed", { error: (e as Error).message });
      send(res, 500, { error: "internal" });
    });
  });

  async function authenticate(req: IncomingMessage): Promise<"bearer" | "cookie" | null> {
    if (!deps) return null;
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
    if (m) return deps.adminToken.length >= 32 && safeEqual(m[1]!, deps.adminToken) ? "bearer" : null;
    const c = cookie(req, COOKIE);
    if (c && (await deps.sessions.valid(c))) return "cookie";
    return null;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method ?? "GET";

    if (method === "GET" && path === "/health") return send(res, 200, { status: "ok", service: APP_NAME, version });
    if (!deps) throw new HttpError(404, "not_found");

    // ---------- login do painel
    if (path.startsWith("/auth/")) {
      const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
      if (method === "POST" && path === "/auth/login") {
        const ip = clientIp(req);
        if (limiter.blocked(ip)) throw new HttpError(429, "too_many_attempts", "muitas tentativas; aguarde 1 minuto");
        const body = (await readJson(req)) as { token?: unknown };
        if (typeof body.token !== "string" || deps.adminToken.length < 32 || !safeEqual(body.token, deps.adminToken)) {
          limiter.fail(ip);
          log("warn", "panel login failed", { ip });
          throw new HttpError(401, "invalid_token", "token inválido");
        }
        limiter.reset(ip);
        const t = await deps.sessions.create(ip);
        log("info", "panel login", { ip });
        return send(res, 200, { authenticated: true }, {
          "set-cookie": `${COOKIE}=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_HOURS * 3600}${secure}`,
        });
      }
      if (method === "POST" && path === "/auth/logout") {
        const c = cookie(req, COOKIE);
        if (c) await deps.sessions.destroy(c);
        return send(res, 200, { authenticated: false }, { "set-cookie": `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}` });
      }
      if (method === "GET" && path === "/auth/me") return send(res, 200, { authenticated: (await authenticate(req)) !== null });
      throw new HttpError(404, "not_found");
    }

    if (!path.startsWith("/engine")) throw new HttpError(404, "not_found");
    const auth = await authenticate(req);
    if (!auth) throw new HttpError(401, "unauthorized");
    if (auth === "cookie" && method !== "GET" && req.headers["x-msh-csrf"] !== "1") throw new HttpError(403, "csrf");

    const e = deps.engine;
    const seg = path.split("/").filter(Boolean); // ["engine", ...]

    if (method === "GET" && path === "/engine/status") return send(res, 200, e.status());
    if (method === "GET" && path === "/engine/stream") return stream(req, res, e, deps.sseIntervalMs ?? 1000);
    if (method === "POST" && path === "/engine/arm") { await e.arm(); return send(res, 200, e.status()); }
    if (method === "POST" && path === "/engine/disarm") { await e.disarm(); return send(res, 200, e.status()); }
    if (method === "GET" && path === "/engine/ingest") return send(res, 200, e.status().ingest);
    if (method === "POST" && path === "/engine/ingest/rotate") {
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
    if (seg[1] === "tests") {
      const t = deps.tests;
      if (!t) throw new HttpError(404, "not_found");
      if (method === "POST" && seg.length === 2) return send(res, 201, await t.start((await readJson(req)) as TestSpecInput));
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
        const v = validateDestination((await readJson(req)) as DestinationInput, false);
        return send(res, 201, await e.addDestination(v));
      }
      if (id && seg.length === 3) {
        if (method === "GET") {
          const d = e.listDestinations().find((x) => x.id === id);
          return d ? send(res, 200, d) : send(res, 404, { error: "not_found" });
        }
        if (method === "PATCH") {
          const v = validateDestination((await readJson(req)) as DestinationInput, true);
          const d = await e.updateDestination(id, v);
          return d ? send(res, 200, d) : send(res, 404, { error: "not_found" });
        }
        if (method === "DELETE") {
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

  return server;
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
