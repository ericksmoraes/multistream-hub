import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ClipService, MemoryClipRepo } from "./clips.js";
import { SecretBox } from "./crypto.js";
import { findPeaks } from "./media.js";
import { Recorder } from "./recorder.js";
import { MemorySettingsRepo, SettingsService } from "./settings.js";
import { TEST_KEY_HEX, tmp } from "./test-helpers.js";

process.env.MSH_SILENT = "1";

/** Grava 90 s sintéticos em blocos de 10 s, como o gravador faz, com um grito (som alto) aos 50 s. */
function fakeRecording(): { dir: string; part: { id: string; dir: string; startedAt: number } } {
  const root = tmp("msh-rec-");
  const dir = join(root, "parte1");
  mkdirSync(dir, { recursive: true });
  const startedAt = Date.now() - 90_000;
  writeFileSync(join(dir, "meta.json"), JSON.stringify({ startedAt }));
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25", "-f", "lavfi",
    "-i", "sine=frequency=300:sample_rate=48000,volume='if(between(t,50,53),1.0,0.02)':eval=frame", "-t", "90",
    "-c:v", "libx264", "-preset", "ultrafast", "-g", "50", "-c:a", "aac", "-f", "segment", "-segment_time", "10", "-reset_timestamps", "1",
    "-segment_format", "mpegts", "-segment_list", join(dir, "list.csv"), "-segment_list_type", "csv", join(dir, "seg-%06d.ts")]);
  return { dir: root, part: { id: "parte1", dir, startedAt } };
}

function service(rec: ReturnType<typeof fakeRecording>, fetchMock?: typeof fetch) {
  const settings = new SettingsService(new MemorySettingsRepo(), new SecretBox(TEST_KEY_HEX));
  const recorder = new Recorder({ ffmpegPath: "ffmpeg", inputUrl: "rtmp://x/live", dir: rec.dir, sourceReady: () => false });
  Object.defineProperty(recorder, "current", { get: () => rec.part });
  const repo = new MemoryClipRepo();
  const svc = new ClipService({ recorder, repo, settings, ffmpegPath: "ffmpeg", clipsDir: join(rec.dir, "clips"), ...(fetchMock ? { fetch: fetchMock } : {}) });
  return { svc, repo, settings };
}

const probe = (f: string) => JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", f]).toString()) as
  { streams: Array<{ width: number; height: number }>; format: { duration: string } };

test("picos: só o trecho bem acima do normal", () => {
  const rms = Array.from({ length: 120 }, (_, i) => (i >= 60 && i <= 62 ? -12 : -40));
  assert.deepEqual(findPeaks(rms, 8).map((p) => p.at), [60]);
  assert.deepEqual(findPeaks(Array(120).fill(-40), 8), []);
});

test("corte automático: acha o grito, gera 16:9 e 9:16 com a duração certa (sem IA)", { timeout: 180_000 }, async () => {
  const rec = fakeRecording();
  const { svc, settings } = service(rec);
  await settings.update({ clips: { auto: true, preSeconds: 15, postSeconds: 10 } });
  const made = await svc.analyze();
  assert.equal(made.length, 1, "um corte para o pico");
  const c = made[0]!;
  assert.equal(c.status, "ready");
  assert.ok(c.start >= 34 && c.start <= 39, `começa ~15 s antes do pico, que fica entre 50 e 53 s (${c.start})`);
  const h = probe(svc.file(c, "horizontal")!), v = probe(svc.file(c, "vertical")!);
  assert.deepEqual([v.streams[0]!.width, v.streams[0]!.height], [1080, 1920], "vertical 9:16");
  assert.equal(h.streams[0]!.width, 640);
  assert.ok(Math.abs(Number(h.format.duration) - 25) < 1.5, `duração ~25 s (${h.format.duration})`);
  assert.ok(existsSync(svc.file(c, "thumb")!));
});

test("IA decide: descarta o trecho ruim; no bom, usa título, motivo e aparo sugeridos", { timeout: 180_000 }, async () => {
  const rec = fakeRecording();
  let keep = false;
  const bodies: string[] = [];
  const f = (async (_u: string | URL, init?: RequestInit) => {
    bodies.push(String(init?.body));
    return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ decisions: [{ id: "x", keep, score: 88, startTrim: 5, endTrim: 0, title: "Reação épica", reason: "grito no clímax" }] }) }] }));
  }) as typeof fetch;
  const { svc, repo, settings } = service(rec, f);
  await settings.update({ ai: { provider: "claude", apiKey: "sk-teste-123" }, clips: { auto: true } });
  assert.deepEqual(await svc.analyze(), [], "IA descartou");
  assert.equal([...repo.m.values()][0]!.status, "discarded");
  assert.match(bodies[0]!, /"type":"image"/, "a IA recebeu os quadros do vídeo");
  keep = true;
  const c = await svc.manual(30);
  assert.equal(c.title, "Reação épica");
  assert.equal(c.reason, "grito no clímax");
  assert.equal(c.duration, 25, "30 s menos 5 s aparados pela IA");
});
