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

process.env.MSH_SILENT = "1";
const TOKEN = "t".repeat(40);

async function withApi(fn: (call: (m: string, p: string, b?: unknown, tok?: string) => Promise<Response>, dir: string) => Promise<void>) {
  const dir = tmp();
  const engine = new Engine({
    store: new EngineStore(join(dir, "data"), new SecretBox(TEST_KEY_HEX)),
    probe: async () => ({ ready: false, tracks: [], readyTime: null, reachable: true }),
    ffmpegPath: fakeFfmpeg(dir), inputUrl: "rtmp://127.0.0.1/live", ingestPath: "live", ingestUser: "obs",
    liveLockPath: join(dir, "live.lock"), disarmAfterSeconds: 120, pollIntervalMs: 1_000_000,
  });
  const server = buildServer("test", { engine, adminToken: TOKEN });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  const call = (m: string, p: string, b?: unknown, tok = TOKEN) =>
    fetch(`http://127.0.0.1:${port}${p}`, {
      method: m,
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      ...(b !== undefined ? { body: JSON.stringify(b) } : {}),
    });
  try {
    await fn(call, dir);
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
