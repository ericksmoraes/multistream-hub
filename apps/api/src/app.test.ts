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
