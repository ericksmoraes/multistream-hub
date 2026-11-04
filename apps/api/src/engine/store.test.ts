import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { SecretBox } from "./crypto.js";
import { EngineStore } from "./store.js";
import { TEST_KEY_HEX, tmp } from "./test-helpers.js";

test("store: arquivo 0600, key só cifrada, persiste entre instâncias", () => {
  const dir = tmp();
  const box = new SecretBox(TEST_KEY_HEX);
  const s = new EngineStore(dir, box);
  const d = s.create({ name: "YT", url: "rtmp://a/live2", streamKey: "SEGREDO-123" });
  assert.equal(statSync(s.file).mode & 0o777, 0o600);
  assert.ok(!readFileSync(s.file, "utf8").includes("SEGREDO-123"));
  assert.equal(s.streamKey(d.id), "SEGREDO-123");

  const s2 = new EngineStore(dir, box);
  assert.equal(s2.list().length, 1);
  assert.equal(s2.streamKey(d.id), "SEGREDO-123");
  s2.update(d.id, { streamKey: "NOVA-456", enabled: false });
  assert.equal(new EngineStore(dir, box).get(d.id)?.enabled, false);
  assert.equal(s2.remove(d.id), true);
  assert.equal(s2.remove(d.id), false);
});

test("store: chave de criptografia errada impede a abertura (falha cedo)", () => {
  const dir = tmp();
  new EngineStore(dir, new SecretBox(TEST_KEY_HEX)).create({ name: "A", url: "rtmp://a/b", streamKey: "k" });
  assert.throws(() => new EngineStore(dir, new SecretBox("22".repeat(32))));
});
