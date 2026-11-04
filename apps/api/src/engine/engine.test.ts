import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SecretBox } from "./crypto.js";
import { Engine } from "./engine.js";
import type { SourceState } from "./mediamtx.js";
import { EngineStore } from "./store.js";
import { TEST_KEY_HEX, fakeFfmpeg, tmp, waitFor } from "./test-helpers.js";

process.env.MSH_SILENT = "1";

function setup(disarmAfterSeconds = 120) {
  const dir = tmp();
  const store = new EngineStore(join(dir, "data"), new SecretBox(TEST_KEY_HEX));
  const source: SourceState = { ready: false, tracks: [], readyTime: null, reachable: true };
  const lock = join(dir, "live.lock");
  const engine = new Engine({
    store, probe: async () => ({ ...source }), ffmpegPath: fakeFfmpeg(dir),
    inputUrl: "rtmp://127.0.0.1:1935/live", ingestPath: "live", ingestUser: "obs",
    liveLockPath: lock, disarmAfterSeconds, pollIntervalMs: 1_000_000,
    workerTuning: { backoffBaseMs: 50, backoffMaxMs: 200 },
  });
  return { engine, store, source, lock };
}

test("só transmite com motor armado E fonte publicando; live.lock acompanha", async () => {
  const { engine, source, lock } = setup();
  const a = await engine.addDestination({ name: "A", url: "rtmp://ok/app", streamKey: "KEY-A" });
  await engine.addDestination({ name: "B", url: "rtmp://ok/app", streamKey: "KEY-B" });
  await engine.addDestination({ name: "C", url: "rtmp://ok/app", streamKey: "KEY-C", enabled: false });

  source.ready = true; source.tracks = ["H264", "MPEG-4 Audio"];
  await engine.tick();
  assert.ok(engine.listDestinations().every((d) => d.worker === null), "desarmado: nada sai");
  assert.equal(existsSync(lock), false);

  await engine.arm();
  const st = engine.listDestinations();
  assert.equal(st.filter((d) => d.worker).length, 2, "C desabilitado fica de fora");
  assert.equal(st.find((d) => d.id === a.id)?.worker?.mode, "copy");
  assert.equal(existsSync(lock), true);

  await engine.disarm();
  assert.ok(engine.listDestinations().every((d) => d.worker === null));
  assert.equal(existsSync(lock), false);
  await engine.stop();
});

test("queda de um destino não afeta os outros", async () => {
  const { engine, source } = setup();
  await engine.addDestination({ name: "OK", url: "rtmp://ok/app", streamKey: "K1" });
  const bad = await engine.addDestination({ name: "RUIM", url: "rtmp://fail/app", streamKey: "K2" });
  source.ready = true; source.tracks = ["H264", "MPEG-4 Audio"];
  await engine.arm();
  const okWorker = () => engine.listDestinations().find((d) => d.name === "OK")!.worker!;
  await waitFor(() => okWorker().state === "running");
  const pid = okWorker().pid;
  await waitFor(() => (engine.listDestinations().find((d) => d.id === bad.id)!.worker!.restarts) >= 3);
  assert.equal(okWorker().pid, pid, "o destino bom nunca reiniciou");
  assert.equal(okWorker().restarts, 0);
  await engine.stop();
});

test("fonte ausente por mais que o limite => desarma sozinho", async () => {
  const { engine, source } = setup(0.2);
  await engine.addDestination({ name: "A", url: "rtmp://ok/app", streamKey: "K" });
  source.ready = true;
  await engine.arm();
  source.ready = false;
  await engine.tick();
  assert.equal(engine.status().armed, true, "ainda dentro da tolerância");
  await new Promise((r) => setTimeout(r, 250));
  await engine.tick();
  assert.equal(engine.status().armed, false);
  source.ready = true;
  await engine.tick();
  assert.ok(engine.listDestinations().every((d) => d.worker === null), "volta da fonte não religa sozinho");
  await engine.stop();
});

test("transcode automático quando a fonte não é H.264+AAC", async () => {
  const { engine, source } = setup();
  await engine.addDestination({ name: "A", url: "rtmp://ok/app", streamKey: "K" });
  source.ready = true; source.tracks = ["H265", "Opus"];
  await engine.arm();
  assert.equal(engine.listDestinations()[0]!.worker!.mode, "transcode");
  await engine.stop();
});

test("autorização do MediaMTX", () => {
  const { engine } = setup();
  assert.equal(engine.authorize({ action: "publish", path: "live", protocol: "rtmp", user: "obs", password: "x", ip: "1.2.3.4" }), false, "sem key configurada");
  const { key } = engine.rotateIngestKey();
  const pub = { action: "publish", path: "live", protocol: "rtmp", user: "obs", ip: "1.2.3.4" };
  assert.equal(engine.authorize({ ...pub, password: key }), true);
  assert.equal(engine.authorize({ ...pub, password: key + "x" }), false);
  assert.equal(engine.authorize({ ...pub, user: "outro", password: key }), false);
  assert.equal(engine.authorize({ ...pub, path: "outro", password: key }), false);
  assert.equal(engine.authorize({ action: "read", path: "live", ip: "127.0.0.1" }), true);
  assert.equal(engine.authorize({ action: "read", path: "live", ip: "1.2.3.4" }), false);
  assert.equal(engine.authorize({ action: "api", ip: "127.0.0.1" }), true);
  assert.equal(engine.authorize({ action: "api", ip: "1.2.3.4" }), false);
  assert.equal(engine.authorize({ action: "playback", ip: "127.0.0.1" }), false);
  const { key: key2 } = engine.rotateIngestKey();
  assert.equal(engine.authorize({ ...pub, password: key }), false, "key antiga deixa de valer");
  assert.equal(engine.authorize({ ...pub, password: key2 }), true);
});
