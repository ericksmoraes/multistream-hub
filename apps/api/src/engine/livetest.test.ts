import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { SecretBox } from "./crypto.js";
import { Engine } from "./engine.js";
import { evaluate, LiveTestRunner, MemoryLiveTestRepo, syntheticArgs, validateTestSpec, type EvalInput } from "./livetest.js";
import { EngineStore } from "./store.js";
import { TEST_KEY_HEX, fakeFfmpeg, tmp } from "./test-helpers.js";
import { ValidationError } from "./validate.js";

process.env.MSH_SILENT = "1";

async function setup() {
  const dir = tmp();
  const store = new EngineStore(join(dir, "data"), new SecretBox(TEST_KEY_HEX));
  const yt = await store.create({ name: "YouTube", url: "rtmp://a.rtmp.youtube.com/live2", streamKey: "YT-SEGREDO" });
  const tw = await store.create({ name: "Twitch", url: "rtmp://live.twitch.tv/app", streamKey: "TW-SEGREDO" });
  const engine = new Engine({
    store, probe: async () => ({ ready: true, tracks: ["H264", "MPEG-4 Audio"], readyTime: null, reachable: true }),
    ffmpegPath: fakeFfmpeg(dir), inputUrl: "rtmp://127.0.0.1/live", ingestPath: "live", ingestUser: "obs",
    liveLockPath: join(dir, "live.lock"), disarmAfterSeconds: 120, pollIntervalMs: 1_000_000,
  });
  return { store, engine, yt, tw, dir };
}

test("validação: publicação real exige o nome exato; teste de banda só na Twitch; limites de duração", async () => {
  const { store, yt, tw } = await setup();
  assert.throws(() => validateTestSpec({ targets: [{ destinationId: yt.id, output: "real" }] }, store), (e: unknown) => e instanceof ValidationError && e.field === "confirm");
  assert.throws(() => validateTestSpec({ targets: [{ destinationId: yt.id, output: "real", confirm: "youtube" }] }, store), /exige confirmar/);
  assert.equal(validateTestSpec({ targets: [{ destinationId: yt.id, output: "real", confirm: "YouTube" }] }, store).targets[0]!.output, "real");
  assert.throws(() => validateTestSpec({ targets: [{ destinationId: yt.id, output: "twitch_bandwidth" }] }, store), /não é da Twitch/);
  assert.equal(validateTestSpec({ targets: [{ destinationId: tw.id, output: "twitch_bandwidth" }] }, store).targets[0]!.output, "twitch_bandwidth");
  const d = validateTestSpec({ targets: [{ destinationId: yt.id }] }, store);
  assert.deepEqual([d.source, d.profile, d.durationSeconds, d.targets[0]!.output], ["synthetic", "720p30", 60, "internal"]);
  for (const durationSeconds of [5, 601, 30.5]) assert.throws(() => validateTestSpec({ durationSeconds, targets: [{ destinationId: yt.id }] }, store));
  assert.throws(() => validateTestSpec({ targets: [] }, store));
  assert.throws(() => validateTestSpec({ targets: [{ destinationId: yt.id }, { destinationId: yt.id }] }, store), /mais de uma vez/);
});

test("teste não inicia com o motor armado", async () => {
  const { store, engine, yt } = await setup();
  const runner = new LiveTestRunner({ engine, store, repo: new MemoryLiveTestRepo(), probe: async () => ({ ready: false, tracks: [], readyTime: null, reachable: true }),
    ffmpegPath: "ffmpeg", rtmpBase: "rtmp://127.0.0.1:1", ingestPath: "live" });
  await engine.arm();
  await assert.rejects(runner.start({ targets: [{ destinationId: yt.id }] }), /motor está armado/);
  await engine.stop();
});

test("fonte OBS exige o OBS publicando", async () => {
  const { store, engine, yt } = await setup();
  const runner = new LiveTestRunner({ engine, store, repo: new MemoryLiveTestRepo(), probe: async () => ({ ready: false, tracks: [], readyTime: null, reachable: true }),
    ffmpegPath: "ffmpeg", rtmpBase: "rtmp://127.0.0.1:1", ingestPath: "live" });
  await assert.rejects(runner.start({ source: "obs", targets: [{ destinationId: yt.id }] }), /OBS não está publicando/);
});

const base: EvalInput = {
  output: "real", connected: true, restarts: 0, dropFrames: 0, firstFrameMs: 800, expectedKbps: 2628, cpu: [20, 25], cores: 4, lastError: null,
  samples: Array.from({ length: 20 }, () => ({ kbps: 2600, fps: 30, speed: 1 })),
};

test("veredito: aprovado, alertas e reprovado conforme as regras", () => {
  assert.equal(evaluate(base).verdict, "aprovado");
  const slowStart = evaluate({ ...base, firstFrameMs: 12000 });
  assert.equal(slowStart.verdict, "alertas");
  assert.match(slowStart.reasons[0]!, /12.0 s para conectar/);
  assert.match(evaluate({ ...base, samples: base.samples.map((s) => ({ ...s, kbps: 1800 })) }).reasons.join(), /abaixo de 90% do esperado/);
  assert.match(evaluate({ ...base, dropFrames: 12 }).reasons.join(), /12 quadro/);
  assert.match(evaluate({ ...base, cpu: [390] }).reasons.join(), /CPU alta/);
  assert.match(evaluate({ ...base, samples: base.samples.map((s, i) => ({ ...s, speed: i % 4 === 0 ? 0.9 : 1 })) }).reasons.join(), /abaixo do tempo real em \d+%/);
  assert.equal(evaluate({ ...base, samples: base.samples.map((s) => ({ ...s, speed: 0.8 })) }).verdict, "reprovado");
  const down = evaluate({ ...base, restarts: 1, lastError: "Connection reset" });
  assert.equal(down.verdict, "reprovado");
  assert.match(down.reasons[0]!, /caiu 1 vez/);
  const never = evaluate({ ...base, connected: false, samples: [], lastError: "Connection refused" });
  assert.deepEqual([never.verdict, never.reasons[0]], ["reprovado", "não conectou: Connection refused"]);
  // saída interna não avalia bitrate (nada sai do servidor)
  assert.equal(evaluate({ ...base, output: "internal", samples: base.samples.map((s) => ({ ...s, kbps: null })) }).verdict, "aprovado");
});

test("fonte sintética: perfil e aviso de TESTE na imagem", () => {
  const a = syntheticArgs("1080p60", "rtmp://127.0.0.1:1935/test?user=msh-test&pass=X", "/fonte.ttf");
  assert.ok(a.includes("testsrc2=size=1920x1080:rate=60"));
  assert.equal(a[a.indexOf("-b:v") + 1], "6000k");
  assert.match(a[a.indexOf("-vf") + 1]!, /TESTE MultiStream Hub/);
  assert.ok(!syntheticArgs("720p30", "x", null).includes("-vf"), "sem fonte instalada, sem texto");
});
