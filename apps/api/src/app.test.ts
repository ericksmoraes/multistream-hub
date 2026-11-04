import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createServer as tcpServer, type Server as TcpServer } from "node:net";
import { join } from "node:path";
import { buildServer } from "./app.js";
import { AuthService } from "./auth/service.js";
import { currentStep, totpAt } from "./auth/totp.js";
import { MemoryAdminSessions } from "./db/admin-sessions.js";
import { MemoryAuditRepo } from "./db/audit.js";
import { MemoryHistory } from "./db/history.js";
import { MemoryUserRepo } from "./db/users.js";
import { SecretBox } from "./engine/crypto.js";
import { Engine } from "./engine/engine.js";
import { HealthMonitor, MemoryHealthRepo } from "./engine/health.js";
import { EngineStore } from "./engine/store.js";
import { LiveTestRunner, MemoryLiveTestRepo } from "./engine/livetest.js";
import { TEST_KEY_HEX, fakeFfmpeg, tmp } from "./engine/test-helpers.js";

process.env.MSH_SILENT = "1";
const TOKEN = "t".repeat(40);
const PW = "Senha-forte-de-teste-1";

type Call = (m: string, p: string, b?: unknown, o?: { bearer?: boolean; cookie?: string; headers?: Record<string, string> }) => Promise<Response>;
interface Env { call: Call; base: string; users: MemoryUserRepo; sessions: MemoryAdminSessions; audit: MemoryAuditRepo; box: SecretBox }

async function withApi(fn: (env: Env) => Promise<void>) {
  const dir = tmp();
  const box = new SecretBox(TEST_KEY_HEX);
  const store = new EngineStore(join(dir, "data"), box);
  const history = new MemoryHistory();
  const engine = new Engine({
    store, history, probe: async () => ({ ready: false, tracks: [], readyTime: null, reachable: true }),
    ffmpegPath: fakeFfmpeg(dir), inputUrl: "rtmp://127.0.0.1/live", ingestPath: "live", ingestUser: "obs",
    liveLockPath: join(dir, "live.lock"), disarmAfterSeconds: 120, pollIntervalMs: 1_000_000,
  });
  const health = new HealthMonitor({ store, repo: new MemoryHealthRepo(), history, isRunning: (id) => engine.isRunning(id),
    intervalSeconds: 300, staleSeconds: 900, concurrency: 4, check: { timeoutMs: 500 } });
  engine.attachHealth(health);
  const users = new MemoryUserRepo(), sessions = new MemoryAdminSessions(), audit = new MemoryAuditRepo();
  const tests = new LiveTestRunner({ engine, store, repo: new MemoryLiveTestRepo(), probe: async () => ({ ready: false, tracks: [], readyTime: null, reachable: true }),
    ffmpegPath: "ffmpeg", rtmpBase: "rtmp://127.0.0.1:1", ingestPath: "live" });
  const server = buildServer("test", { engine, adminToken: TOKEN, sessions, users, auth: new AuthService(users, sessions, box), audit, history, health, tests, sseIntervalMs: 50 });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  const call: Call = (m, p, b, o = {}) =>
    fetch(base + p, {
      method: m,
      headers: {
        "content-type": "application/json",
        ...(o.bearer !== false && !o.cookie ? { authorization: `Bearer ${TOKEN}` } : {}),
        ...(o.cookie ? { cookie: o.cookie, origin: base, "x-msh-csrf": "1" } : {}),
        ...(o.bearer === false && !o.cookie ? { origin: base, "x-msh-csrf": "1" } : {}),
        ...(o.headers ?? {}),
      },
      ...(b !== undefined ? { body: JSON.stringify(b) } : {}),
    });
  try {
    await fn({ call, base, users, sessions, audit, box });
  } finally {
    await engine.stop();
    server.close();
  }
}

/** Cria usuário pela CLI (Bearer) e faz login pelo navegador; admin já sai com 2FA ativo. */
async function userSession(env: Env, username: string, role: string): Promise<{ cookie: string; secret: string | null }> {
  assert.equal((await env.call("POST", "/admin/users", { username, role, password: PW })).status, 201);
  let r = await env.call("POST", "/auth/login", { username, password: PW }, { bearer: false });
  assert.equal(r.status, 200);
  let cookie = r.headers.get("set-cookie")!.split(";")[0]!;
  if (role !== "admin") return { cookie, secret: null };
  const setup = (await (await env.call("POST", "/auth/2fa/setup", {}, { cookie })).json()) as { secret: string };
  assert.equal((await env.call("POST", "/auth/2fa/enable", { code: totpAt(setup.secret, currentStep()) }, { cookie })).status, 200);
  // novo login (com código de outro passo, para não ser "reuso")
  r = await env.call("POST", "/auth/login", { username, password: PW, totp: totpAt(setup.secret, currentStep() + 1) }, { bearer: false });
  assert.equal(r.status, 200, await r.clone().text());
  cookie = r.headers.get("set-cookie")!.split(";")[0]!;
  return { cookie, secret: setup.secret };
}

test("GET /health responde ok; rota inexistente 404", async () => {
  await withApi(async ({ call }) => {
    const r = await call("GET", "/health", undefined, { bearer: false });
    assert.equal(((await r.json()) as { status: string }).status, "ok");
    assert.equal((await call("GET", "/nada")).status, 404);
  });
});

test("/engine exige identificação; o token da CLI vale como admin", async () => {
  await withApi(async ({ call }) => {
    assert.equal((await call("GET", "/engine/status", undefined, { bearer: false })).status, 401);
    assert.equal((await call("GET", "/engine/status", undefined, { headers: { authorization: "Bearer " + "x".repeat(40) } })).status, 401);
    assert.equal((await call("GET", "/engine/status")).status, 200);
  });
});

test("CRUD de destinos nunca devolve a stream key; duplicado 409; validação 400", async () => {
  await withApi(async ({ call }) => {
    const r = await call("POST", "/engine/destinations", { name: "YT", url: "rtmp://a.rtmp.youtube.com/live2", streamKey: "SEGREDO-XYZ" });
    assert.equal(r.status, 201);
    const d = (await r.json()) as { id: string };
    const all = [
      await (await call("GET", "/engine/destinations")).text(),
      await (await call("GET", "/engine/status")).text(),
      await (await call("PATCH", `/engine/destinations/${d.id}`, { streamKey: "OUTRO-SEGREDO", name: "YouTube" })).text(),
    ].join("\n");
    assert.ok(!all.includes("SEGREDO"));
    assert.equal((await call("POST", "/engine/destinations", { name: "B", url: "rtmp://a.rtmp.youtube.com/live2", streamKey: "OUTRO-SEGREDO" })).status, 409);
    const bad = await call("POST", "/engine/destinations", { name: "X", url: "http://x", streamKey: "k" });
    assert.equal(((await bad.json()) as { field: string }).field, "url");
    assert.equal((await call("DELETE", `/engine/destinations/${d.id}`)).status, 204);
  });
});

test("sem usuários: setupRequired; o primeiro admin é criado pela CLI", async () => {
  await withApi(async ({ call }) => {
    assert.equal(((await (await call("GET", "/auth/me", undefined, { bearer: false })).json()) as { setupRequired: boolean }).setupRequired, true);
    const r = await call("POST", "/admin/users", { username: "erick", role: "admin" });
    const j = (await r.json()) as { generatedPassword: string };
    assert.equal(r.status, 201);
    assert.ok(j.generatedPassword.length >= 20, "senha gerada devolvida uma vez");
    assert.equal(((await (await call("GET", "/auth/me", undefined, { bearer: false })).json()) as { setupRequired: boolean }).setupRequired, false);
    assert.equal((await call("POST", "/admin/users", { username: "fraca", role: "viewer", password: "123" })).status, 400);
    assert.equal((await call("POST", "/admin/users", { username: "Com Espaço", role: "viewer", password: PW })).status, 400);
  });
});

test("login: cookie HttpOnly/SameSite=Strict, Secure atrás de HTTPS; o token não abre mais o painel", async () => {
  await withApi(async (env) => {
    await env.call("POST", "/admin/users", { username: "ana", role: "viewer", password: PW });
    assert.equal((await env.call("POST", "/auth/login", { token: TOKEN }, { bearer: false })).status, 401);
    const r = await env.call("POST", "/auth/login", { username: "ana", password: PW }, { bearer: false, headers: { "x-forwarded-proto": "https" } });
    const sc = r.headers.get("set-cookie") ?? "";
    assert.match(sc, /msh_session=[^;]+; HttpOnly; SameSite=Strict; Path=\/; Max-Age=43200; Secure/);
    const cookie = sc.split(";")[0]!;
    const me = (await (await env.call("GET", "/auth/me", undefined, { cookie })).json()) as { user: { username: string; role: string } };
    assert.deepEqual([me.user.username, me.user.role], ["ana", "viewer"]);
  });
});

test("CSRF: sem cabeçalho ou com Origin de outro site => 403", async () => {
  await withApi(async (env) => {
    const { cookie } = await userSession(env, "op", "operator");
    assert.equal((await env.call("POST", "/engine/arm", undefined, { cookie, headers: { "x-msh-csrf": "" } })).status, 403);
    assert.equal((await env.call("POST", "/engine/arm", undefined, { cookie, headers: { origin: "https://atacante.example" } })).status, 403);
    assert.equal((await env.call("POST", "/auth/login", { username: "op", password: PW }, { bearer: false, headers: { origin: "https://atacante.example" } })).status, 403);
    assert.equal((await env.call("POST", "/engine/disarm", undefined, { cookie })).status, 200);
  });
});

test("papéis: leitura só lê; operador opera mas não mexe em destinos nem publica de verdade", async () => {
  await withApi(async (env) => {
    const d = (await (await env.call("POST", "/engine/destinations", { name: "YT", url: "rtmp://yt/live2", streamKey: "K" })).json()) as { id: string };
    const viewer = (await userSession(env, "leitor", "viewer")).cookie;
    const op = (await userSession(env, "operador", "operator")).cookie;
    assert.equal((await env.call("GET", "/engine/status", undefined, { cookie: viewer })).status, 200);
    assert.equal((await env.call("POST", "/engine/arm", undefined, { cookie: viewer })).status, 403);
    assert.equal((await env.call("POST", "/engine/arm", undefined, { cookie: op })).status, 200);
    await env.call("POST", "/engine/disarm", undefined, { cookie: op });
    assert.equal((await env.call("PATCH", `/engine/destinations/${d.id}`, { enabled: false }, { cookie: op })).status, 200);
    assert.equal((await env.call("PATCH", `/engine/destinations/${d.id}`, { name: "X" }, { cookie: op })).status, 403);
    assert.equal((await env.call("POST", "/engine/destinations", { name: "N", url: "rtmp://n/app", streamKey: "k" }, { cookie: op })).status, 403);
    assert.equal((await env.call("POST", "/engine/ingest/rotate", undefined, { cookie: op })).status, 403);
    assert.equal((await env.call("GET", "/admin/users", undefined, { cookie: op })).status, 403);
    // teste real: o operador é barrado antes de qualquer validação
    assert.equal((await env.call("POST", "/engine/tests", { targets: [{ destinationId: d.id, output: "real", confirm: "YT" }] }, { cookie: op })).status, 403, "publicação real só admin");
  });
});

test("2FA: admin precisa ativar antes de operar; depois o login exige código; código reutilizado é recusado", async () => {
  await withApi(async (env) => {
    await env.call("POST", "/admin/users", { username: "chefe", role: "admin", password: PW });
    let r = await env.call("POST", "/auth/login", { username: "chefe", password: PW }, { bearer: false });
    const cookie = r.headers.get("set-cookie")!.split(";")[0]!;
    assert.equal(((await r.json()) as { mustEnroll2fa: boolean }).mustEnroll2fa, true);
    assert.equal((await env.call("GET", "/engine/status", undefined, { cookie })).status, 403, "bloqueado até ativar o 2FA");
    const { secret } = (await (await env.call("POST", "/auth/2fa/setup", {}, { cookie })).json()) as { secret: string };
    assert.equal((await env.call("POST", "/auth/2fa/enable", { code: "000000" }, { cookie })).status, 400);
    const code = totpAt(secret, currentStep());
    assert.equal((await env.call("POST", "/auth/2fa/enable", { code }, { cookie })).status, 200);
    assert.equal((await env.call("GET", "/engine/status", undefined, { cookie })).status, 200);
    r = await env.call("POST", "/auth/login", { username: "chefe", password: PW }, { bearer: false });
    assert.equal(((await r.json()) as { error: string }).error, "totp_required");
    assert.equal((await env.call("POST", "/auth/login", { username: "chefe", password: PW, totp: code }, { bearer: false })).status, 401, "mesmo código de novo");
    assert.equal((await env.call("POST", "/auth/2fa/disable", { password: PW, code: totpAt(secret, currentStep() + 1) }, { cookie })).status, 403, "admin não desliga 2FA");
  });
});

test("força bruta: 5 senhas erradas bloqueiam o usuário (423), mesmo com a senha certa depois; por IP => 429", async () => {
  await withApi(async (env) => {
    await env.call("POST", "/admin/users", { username: "alvo", role: "viewer", password: PW });
    for (let i = 0; i < 5; i++) assert.equal((await env.call("POST", "/auth/login", { username: "alvo", password: "errada-errada" }, { bearer: false })).status, 401);
    const locked = await env.call("POST", "/auth/login", { username: "alvo", password: PW }, { bearer: false });
    assert.equal(locked.status, 423);
    const u = (await (await env.call("GET", "/admin/users")).json()) as Array<{ id: string; locked: boolean }>;
    assert.equal(u[0]!.locked, true);
    assert.equal((await env.call("PATCH", `/admin/users/${u[0]!.id}`, { unlock: true })).status, 200);
    for (let i = 0; i < 5; i++) await env.call("POST", "/auth/login", { username: "ninguem", password: "x" }, { bearer: false });
    assert.equal((await env.call("POST", "/auth/login", { username: "alvo", password: PW }, { bearer: false })).status, 429, "10 falhas do mesmo IP no minuto");
  });
});

test("sessões: expiram parado; trocar a senha encerra as outras; admin encerra sessão; sempre sobra um admin", async () => {
  await withApi(async (env) => {
    const a = await userSession(env, "admin1", "admin");
    await env.call("POST", "/admin/users", { username: "bia", role: "operator", password: PW });
    const login = async () => (await env.call("POST", "/auth/login", { username: "bia", password: PW }, { bearer: false })).headers.get("set-cookie")!.split(";")[0]!;
    const s1 = await login(), s2 = await login();
    env.sessions.age(s1.split("=")[1]!, 31 * 60_000);
    assert.equal((await env.call("GET", "/engine/status", undefined, { cookie: s1 })).status, 401, "30 min parado");
    const s3 = await login();
    assert.equal((await env.call("POST", "/auth/password", { current: PW, next: "Outra-senha-forte-2" }, { cookie: s3 })).status, 200);
    assert.equal((await env.call("GET", "/engine/status", undefined, { cookie: s2 })).status, 401, "outras sessões encerradas");
    assert.equal((await env.call("GET", "/engine/status", undefined, { cookie: s3 })).status, 200, "a atual continua");
    const list = (await (await env.call("GET", "/admin/sessions", undefined, { cookie: a.cookie })).json()) as Array<{ id: string; username: string }>;
    const bia = list.find((x) => x.username === "bia")!;
    assert.equal((await env.call("DELETE", `/admin/sessions/${bia.id}`, undefined, { cookie: a.cookie })).status, 204);
    assert.equal((await env.call("GET", "/engine/status", undefined, { cookie: s3 })).status, 401);
    const users = (await (await env.call("GET", "/admin/users")).json()) as Array<{ id: string; username: string }>;
    const me = users.find((x) => x.username === "admin1")!;
    assert.equal((await env.call("PATCH", `/admin/users/${me.id}`, { role: "viewer" })).status, 409, "único admin");
    assert.equal((await env.call("DELETE", `/admin/users/${me.id}`)).status, 409);
  });
});

test("auditoria: ações registradas sem segredos; cadeia íntegra; adulteração detectada", async () => {
  await withApi(async (env) => {
    await env.call("POST", "/admin/users", { username: "auditado", role: "operator", password: PW });
    await env.call("POST", "/auth/login", { username: "auditado", password: "senha-errada-123" }, { bearer: false });
    await env.call("POST", "/engine/destinations", { name: "YT", url: "rtmp://yt/live2", streamKey: "SEGREDO-AUDIT" });
    await new Promise((r) => setTimeout(r, 50));
    const rows = (await (await env.call("GET", "/admin/audit?limit=50")).json()) as Array<{ actor: string; action: string; result: string }>;
    const text = JSON.stringify(rows);
    assert.ok(!text.includes("SEGREDO-AUDIT") && !text.includes(PW) && !text.includes("senha-errada"), "sem segredos");
    assert.ok(rows.some((r) => r.action === "POST /auth/login" && r.actor === "auditado" && r.result === "denied"));
    assert.ok(rows.some((r) => r.action === "POST /engine/destinations" && r.actor === "cli(root)" && r.result === "ok"));
    assert.deepEqual((await (await env.call("GET", "/admin/audit/verify")).json()), { ok: true, count: env.audit.rows.length, brokenAt: null });
    env.audit.rows[1]!.actor = "outra-pessoa";
    const v = (await (await env.call("GET", "/admin/audit/verify")).json()) as { ok: boolean; brokenAt: number };
    assert.deepEqual([v.ok, v.brokenAt], [false, 2]);
    const csv = await (await env.call("GET", "/admin/audit.csv")).text();
    assert.match(csv, /^id,at,actor/);
  });
});

test("IPs do servidor e avaliação de segurança; sem HTTPS pelo navegador = crítico", async () => {
  await withApi(async (env) => {
    const s = (await (await env.call("GET", "/engine/server")).json()) as { localIps: string[]; publicIp: string | null };
    assert.ok(Array.isArray(s.localIps));
    const viewer = (await userSession(env, "vendo", "viewer")).cookie;
    const sec = (await (await env.call("GET", "/engine/security", undefined, { cookie: viewer })).json()) as { secure: boolean; issues: Array<{ id: string }> };
    assert.equal(sec.secure, false);
    assert.equal(sec.issues[0]!.id, "no_https");
    const via = (await (await env.call("GET", "/engine/security", undefined, { cookie: viewer, headers: { "x-forwarded-proto": "https" } })).json()) as { issues: Array<{ id: string }> };
    assert.ok(!via.issues.some((i) => i.id === "no_https"));
  });
});

test("SSE envia o status e exige identificação", async () => {
  await withApi(async ({ call, base }) => {
    assert.equal((await call("GET", "/engine/stream", undefined, { bearer: false })).status, 401);
    const ac = new AbortController();
    const r = await fetch(base + "/engine/stream", { headers: { authorization: `Bearer ${TOKEN}` }, signal: ac.signal });
    assert.equal(r.headers.get("x-accel-buffering"), "no");
    const reader = r.body!.getReader();
    let text = "";
    while (!text.includes("event: status")) text += new TextDecoder().decode((await reader.read()).value);
    assert.match(text, /data: \{"armed":false/);
    ac.abort();
  });
});

test("health check pela API", async () => {
  const rtmp: TcpServer = tcpServer((c) => { c.on("data", () => c.write(Buffer.concat([Buffer.from([3]), Buffer.alloc(3072)]))); c.on("error", () => undefined); });
  await new Promise<void>((r) => rtmp.listen(0, "127.0.0.1", r));
  const port = (rtmp.address() as AddressInfo).port;
  await withApi(async ({ call }) => {
    const d = (await (await call("POST", "/engine/destinations", { name: "Local", url: `rtmp://127.0.0.1:${port}/app`, streamKey: "k" })).json()) as { id: string };
    const one = (await (await call("POST", `/engine/destinations/${d.id}/check`)).json()) as { health: { status: string } };
    assert.equal(one.health.status, "healthy");
    assert.equal((await call("GET", "/engine/history/events?destination=xx")).status, 400);
  });
  rtmp.close();
});
