import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { SecretBox } from "./crypto.js";
import { EngineStore } from "./store.js";
import { TEST_KEY_HEX, tmp } from "./test-helpers.js";

test("store: arquivo 0600, key só cifrada, persiste entre instâncias", async () => {
  const dir = tmp();
  const box = new SecretBox(TEST_KEY_HEX);
  const s = new EngineStore(dir, box);
  const d = await s.create({ name: "YT", url: "rtmp://a/live2", streamKey: "SEGREDO-123" });
  assert.equal(statSync(s.file).mode & 0o777, 0o600);
  assert.ok(!readFileSync(s.file, "utf8").includes("SEGREDO-123"));
  assert.equal(s.streamKey(d.id), "SEGREDO-123");

  const s2 = new EngineStore(dir, box);
  assert.equal(s2.list().length, 1);
  assert.equal(s2.streamKey(d.id), "SEGREDO-123");
  await s2.update(d.id, { streamKey: "NOVA-456", enabled: false });
  assert.equal(new EngineStore(dir, box).get(d.id)?.enabled, false);
  assert.equal(await s2.remove(d.id), true);
  assert.equal(await s2.remove(d.id), false);
});

test("store: chave de criptografia errada impede a abertura (falha cedo)", async () => {
  const dir = tmp();
  await new EngineStore(dir, new SecretBox(TEST_KEY_HEX)).create({ name: "A", url: "rtmp://a/b", streamKey: "k" });
  assert.throws(() => new EngineStore(dir, new SecretBox("22".repeat(32))));
});

test("store: mesma URL + key é recusada; key diferente ou URL diferente é aceita", async () => {
  const s = new EngineStore(tmp(), new SecretBox(TEST_KEY_HEX));
  const a = await s.create({ name: "A", url: "rtmp://yt/live2", streamKey: "K1" });
  await assert.rejects(s.create({ name: "B", url: "rtmp://yt/live2", streamKey: "K1" }), /mesma URL/);
  await s.create({ name: "C", url: "rtmp://yt/live2", streamKey: "K2" });
  const d = await s.create({ name: "D", url: "rtmp://outro/app", streamKey: "K1" });
  await assert.rejects(s.update(d.id, { url: "rtmp://yt/live2" }), /mesma URL/);
  await s.update(a.id, { name: "A2" }); // alterar outros campos não acusa duplicado consigo mesmo
});
