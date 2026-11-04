import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { buildServer } from "./app.js";

test("GET /health retorna ok", async () => {
  const server = buildServer("test");
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: "ok", service: "multistream-hub-api", version: "test" });
  server.close();
});

test("rota inexistente retorna 404", async () => {
  const server = buildServer("test");
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}/nada`);
  assert.equal(res.status, 404);
  server.close();
});

import { join } from "node:path";
import { SecretBox } from "./engine/crypto.js";
import { Engine } from "./engine/engine.js";
import { EngineStore } from "./engine/store.js";
import { TEST_KEY_HEX, fakeFfmpeg, tmp } from "./engine/test-helpers.js";
import { MemoryAdminSessions } from "./db/admin-sessions.js";
import { MemoryHistory } from "./db/history.js";

process.env.MSH_SILENT = "1";
const TOKEN = "t".repeat(40);

type Call = (m: string, p: string, b?: unknown, tok?: string, headers?: Record<string, string>) => Promise<Response>;
async function withApi(fn: (call: Call, base: string) => Promise<void>) {
  const dir = tmp();
  const history = new MemoryHistory();
  const engine = new Engine({
    history,
    store: new EngineStore(join(dir, "data"), new SecretBox(TEST_KEY_HEX)),
    probe: async () => ({ ready: false, tracks: [], readyTime: null, reachable: true }),
    ffmpegPath: fakeFfmpeg(dir), inputUrl: "rtmp://127.0.0.1/live", ingestPath: "live", ingestUser: "obs",
    liveLockPath: join(dir, "live.lock"), disarmAfterSeconds: 120, pollIntervalMs: 1_000_000,
  });
  const server = buildServer("test", { engine, adminToken: TOKEN, sessions: new MemoryAdminSessions(), history, sseIntervalMs: 50 });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  const call: Call = (m, p, b, tok = TOKEN, headers = {}) =>
    fetch(base + p, {
      method: m,
      headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), "content-type": "application/json", ...headers },
      ...(b !== undefined ? { body: JSON.stringify(b) } : {}),
    });
  try {
    await fn(call, base);
  } finally {
    await engine.stop();
    server.close();
  }
}

test("/engine exige token", async () => {
  await withApi(async (call) => {
    assert.equal((await call("GET", "/engine/status", undefined, "errado".repeat(8))).status, 401);
    assert.equal((await call("GET", "/engine/status", undefined, "")).status, 401);
    assert.equal((await call("GET", "/engine/status")).status, 200);
  });
});

test("CRUD de destinos nunca devolve a stream key", async () => {
  await withApi(async (call) => {
    const r = await call("POST", "/engine/destinations", { name: "YT", url: "rtmp://a.rtmp.youtube.com/live2", streamKey: "SEGREDO-XYZ" });
    assert.equal(r.status, 201);
    const created = (await r.json()) as { id: string; hasStreamKey: boolean };
    assert.equal(created.hasStreamKey, true);
    const all = [
      await (await call("GET", "/engine/destinations")).text(),
      await (await call("GET", `/engine/destinations/${created.id}`)).text(),
      await (await call("GET", "/engine/status")).text(),
      await (await call("PATCH", `/engine/destinations/${created.id}`, { streamKey: "OUTRO-SEGREDO", name: "YouTube" })).text(),
    ].join("\n");
    assert.ok(!all.includes("SEGREDO"), all);
    assert.ok(all.includes("YouTube"));
    assert.equal((await call("DELETE", `/engine/destinations/${created.id}`)).status, 204);
    assert.equal((await call("DELETE", `/engine/destinations/${created.id}`)).status, 404);
  });
});

test("validação e JSON inválido => 400", async () => {
  await withApi(async (call) => {
    const r = await call("POST", "/engine/destinations", { name: "X", url: "http://x", streamKey: "k" });
    assert.equal(r.status, 400);
    assert.equal(((await r.json()) as { field: string }).field, "url");
  });
});

test("rotação da key do OBS: mostrada uma vez, depois só metadados", async () => {
  await withApi(async (call) => {
    const r = (await (await call("POST", "/engine/ingest/rotate")).json()) as { key: string; user: string };
    assert.match(r.key, /^[A-Za-z0-9]{32}$/);
    const ing = await (await call("GET", "/engine/ingest")).text();
    assert.ok(!ing.includes(r.key));
    assert.ok(ing.includes('"configured":true'));
  });
});

test("destino duplicado => 409", async () => {
  await withApi(async (call) => {
    const d = { name: "YT", url: "rtmp://a.rtmp.youtube.com/live2", streamKey: "MESMA" };
    assert.equal((await call("POST", "/engine/destinations", d)).status, 201);
    const r = await call("POST", "/engine/destinations", { ...d, name: "YT de novo" });
    assert.equal(r.status, 409);
    assert.equal(((await r.json()) as { error: string }).error, "duplicate");
  });
});

test("painel: login por cookie HttpOnly/SameSite=Strict, CSRF em mutações, logout", async () => {
  await withApi(async (call) => {
    assert.equal((await call("POST", "/auth/login", { token: "errado" }, "")).status, 401);
    const ok = await call("POST", "/auth/login", { token: TOKEN }, "");
    assert.equal(ok.status, 200);
    const setCookie = ok.headers.get("set-cookie") ?? "";
    assert.match(setCookie, /msh_session=[^;]+; HttpOnly; SameSite=Strict; Path=\//);
    assert.ok(!setCookie.includes(TOKEN), "o cookie não é o token");
    const ck = { cookie: setCookie.split(";")[0]! };
    assert.equal((await call("GET", "/engine/status", undefined, "", ck)).status, 200);
    assert.equal(((await (await call("GET", "/auth/me", undefined, "", ck)).json()) as { authenticated: boolean }).authenticated, true);
    assert.equal((await call("POST", "/engine/arm", undefined, "", ck)).status, 403, "sem cabeçalho CSRF");
    assert.equal((await call("POST", "/engine/disarm", undefined, "", { ...ck, "x-msh-csrf": "1" })).status, 200);
    await call("POST", "/auth/logout", undefined, "", ck);
    assert.equal((await call("GET", "/engine/status", undefined, "", ck)).status, 401);
  });
});

test("login: 5 erros por minuto bloqueiam o IP (429)", async () => {
  await withApi(async (call) => {
    for (let i = 0; i < 5; i++) assert.equal((await call("POST", "/auth/login", { token: "x" }, "")).status, 401);
    assert.equal((await call("POST", "/auth/login", { token: TOKEN }, "")).status, 429);
  });
});

test("SSE envia o status e exige autenticação", async () => {
  await withApi(async (call, base) => {
    assert.equal((await call("GET", "/engine/stream", undefined, "")).status, 401);
    const ac = new AbortController();
    const r = await fetch(base + "/engine/stream", { headers: { authorization: `Bearer ${TOKEN}` }, signal: ac.signal });
    assert.equal(r.headers.get("content-type"), "text/event-stream");
    assert.equal(r.headers.get("x-accel-buffering"), "no");
    const reader = r.body!.getReader();
    let text = "";
    while (!text.includes("event: status")) text += new TextDecoder().decode((await reader.read()).value);
    assert.match(text, /data: \{"armed":false/);
    ac.abort();
  });
});

test("histórico: rotas respondem e validam parâmetros", async () => {
  await withApi(async (call) => {
    await call("POST", "/engine/arm");
    const ev = (await (await call("GET", "/engine/history/events?limit=10")).json()) as Array<{ type: string }>;
    assert.equal(ev[0]?.type, "armed");
    assert.equal((await call("GET", "/engine/history/sessions")).status, 200);
    assert.equal((await call("GET", "/engine/history/events?destination=xx")).status, 400);
  });
});
