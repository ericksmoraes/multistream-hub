import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { safeEqual } from "./engine/crypto.js";
import type { AuthRequest, Engine } from "./engine/engine.js";
import { ValidationError, validateDestination, type DestinationInput } from "./engine/validate.js";
import { log } from "./log.js";

export const APP_NAME = "multistream-hub-api";
const MAX_BODY = 16 * 1024;

export interface AppDeps {
  engine: Engine;
  adminToken: string;
}

class HttpError extends Error {
  constructor(public readonly status: number, public readonly code: string, message?: string) {
    super(message ?? code);
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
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

function authorized(req: IncomingMessage, token: string): boolean {
  const h = req.headers.authorization ?? "";
  const m = /^Bearer (.+)$/.exec(h);
  return !!m && token.length >= 32 && safeEqual(m[1]!, token);
}

/**
 * API HTTP. Rotas sem o prefixo /api (o Nginx remove o prefixo).
 * /health é público; /engine/* exige "Authorization: Bearer <ADMIN_API_TOKEN>".
 */
export function buildServer(version = process.env.APP_VERSION ?? "dev", deps?: AppDeps): Server {
  return createServer((req, res) => {
    void handle(req, res).catch((e: unknown) => {
      if (e instanceof HttpError) return send(res, e.status, { error: e.code, message: e.message });
      if (e instanceof ValidationError) return send(res, 400, { error: "validation", field: e.field, message: e.message });
      log("error", "request failed", { error: (e as Error).message });
      send(res, 500, { error: "internal" });
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method ?? "GET";

    if (method === "GET" && path === "/health") {
      return send(res, 200, { status: "ok", service: APP_NAME, version });
    }

    if (path.startsWith("/engine")) {
      if (!deps) throw new HttpError(404, "not_found");
      if (!authorized(req, deps.adminToken)) throw new HttpError(401, "unauthorized");
      const e = deps.engine;
      const seg = path.split("/").filter(Boolean); // ["engine", ...]

      if (method === "GET" && path === "/engine/status") return send(res, 200, e.status());
      if (method === "POST" && path === "/engine/arm") { await e.arm(); return send(res, 200, e.status()); }
      if (method === "POST" && path === "/engine/disarm") { await e.disarm(); return send(res, 200, e.status()); }
      if (method === "GET" && path === "/engine/ingest") return send(res, 200, e.status().ingest);
      if (method === "POST" && path === "/engine/ingest/rotate") {
        const r = e.rotateIngestKey();
        return send(res, 200, { ...r, note: "Guarde esta key agora: ela não será mostrada de novo." });
      }
      if (seg[1] === "destinations") {
        const id = seg[2];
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
        if (id && seg[3] === "restart" && method === "POST") {
          return (await e.restartDestination(id)) ? send(res, 200, { restarted: true }) : send(res, 409, { error: "not_running" });
        }
      }
    }
    throw new HttpError(404, "not_found");
  }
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
