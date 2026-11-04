import { test } from "node:test";
import assert from "node:assert/strict";
import { SecretBox, generateIngestKey, hashKey, safeEqual, verifyKey } from "./crypto.js";
import { TEST_KEY_HEX } from "./test-helpers.js";

test("SecretBox: cifra e decifra; texto cifrado não contém a key", () => {
  const box = new SecretBox(TEST_KEY_HEX);
  const enc = box.encrypt("live_abc123_SEGREDO");
  assert.ok(!enc.includes("SEGREDO"));
  assert.match(enc, /^v1:/);
  assert.equal(box.decrypt(enc), "live_abc123_SEGREDO");
  assert.notEqual(box.encrypt("x"), box.encrypt("x"), "IV aleatório");
});

test("SecretBox: adulteração e chave errada são rejeitadas", () => {
  const box = new SecretBox(TEST_KEY_HEX);
  const enc = box.encrypt("abc");
  const parts = enc.split(":");
  parts[3] = Buffer.from("xyz").toString("base64url");
  assert.throws(() => box.decrypt(parts.join(":")));
  assert.throws(() => new SecretBox("22".repeat(32)).decrypt(enc));
  assert.throws(() => new SecretBox("curta"));
});

test("hash da key de ingestão: confere só a key certa", () => {
  const k = generateIngestKey();
  assert.match(k, /^[A-Za-z0-9]{32}$/);
  const h = hashKey(k);
  assert.ok(!h.includes(k));
  assert.equal(verifyKey(k, h), true);
  assert.equal(verifyKey(k + "x", h), false);
  assert.equal(verifyKey("", h), false);
  assert.equal(verifyKey(k, "lixo"), false);
  assert.notEqual(generateIngestKey(), generateIngestKey());
});

test("safeEqual", () => {
  assert.equal(safeEqual("abc", "abc"), true);
  assert.equal(safeEqual("abc", "abd"), false);
  assert.equal(safeEqual("abc", "abcd"), false);
});
