import { test } from "node:test";
import assert from "node:assert/strict";
import { ValidationError, validateDestination } from "./validate.js";

const ok = { name: "YouTube", url: "rtmp://a.rtmp.youtube.com/live2/", streamKey: "abcd-efgh-ijkl" };

test("destino válido (normaliza a barra final)", () => {
  const v = validateDestination(ok, false);
  assert.equal(v.url, "rtmp://a.rtmp.youtube.com/live2");
  assert.equal(v.streamKey, "abcd-efgh-ijkl");
});

test("rtmps aceito; outros protocolos e credenciais na URL recusados", () => {
  assert.equal(validateDestination({ ...ok, url: "rtmps://live-api-s.facebook.com:443/rtmp/" }, false).url, "rtmps://live-api-s.facebook.com:443/rtmp");
  for (const url of ["http://x/y", "file:///etc/passwd", "rtmp://user:pw@host/app", "rtmp://host/a b", "nada"]) {
    assert.throws(() => validateDestination({ ...ok, url }, false), ValidationError, url);
  }
});

test("stream key: obrigatória, sem espaços; a mensagem de erro não contém a key", () => {
  assert.throws(() => validateDestination({ ...ok, streamKey: "" }, false));
  try {
    validateDestination({ ...ok, streamKey: "SEGREDO com espaco" }, false);
    assert.fail("devia falhar");
  } catch (e) {
    assert.ok(!(e as Error).message.includes("SEGREDO"));
  }
});

test("parcial: só valida o que veio; tipos errados recusados", () => {
  assert.deepEqual(validateDestination({ enabled: false }, true), { enabled: false });
  assert.throws(() => validateDestination({ enabled: "sim" }, true));
  assert.throws(() => validateDestination({ mode: "turbo" }, true));
  assert.throws(() => validateDestination({ videoBitrateKbps: 50 }, true));
  assert.equal(validateDestination({ videoBitrateKbps: 4500 }, true).videoBitrateKbps, 4500);
  assert.throws(() => validateDestination({ name: "x".repeat(65) }, true));
});
