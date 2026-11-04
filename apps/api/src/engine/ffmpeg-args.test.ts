import { test } from "node:test";
import assert from "node:assert/strict";
import { buildFfmpegArgs, effectiveMode, isPassthroughCompatible, targetUrl } from "./ffmpeg-args.js";

test("passthrough só com H.264 + AAC", () => {
  assert.equal(isPassthroughCompatible(["H264", "MPEG-4 Audio"]), true);
  assert.equal(isPassthroughCompatible(["H264"]), true);
  assert.equal(isPassthroughCompatible(["H265", "MPEG-4 Audio"]), false);
  assert.equal(isPassthroughCompatible(["H264", "Opus"]), false);
  assert.equal(isPassthroughCompatible([]), false);
});

test("modo efetivo", () => {
  assert.equal(effectiveMode("auto", ["H264", "MPEG-4 Audio"]), "copy");
  assert.equal(effectiveMode("auto", ["AV1", "Opus"]), "transcode");
  assert.equal(effectiveMode("transcode", ["H264", "MPEG-4 Audio"]), "transcode");
  assert.equal(effectiveMode("copy", ["AV1"]), "copy");
});

test("args copy: lê do MediaMTX local e publica em um único destino", () => {
  const a = buildFfmpegArgs({ inputUrl: "rtmp://127.0.0.1:1935/live", targetUrl: "rtmp://x/app/KEY", mode: "copy", hasAudio: true });
  assert.equal(a[a.indexOf("-i") + 1], "rtmp://127.0.0.1:1935/live");
  assert.deepEqual(a.slice(a.indexOf("-c"), a.indexOf("-c") + 2), ["-c", "copy"]);
  assert.equal(a.at(-1), "rtmp://x/app/KEY");
  assert.equal(a.filter((x) => x.includes("KEY")).length, 1);
  assert.ok(!a.includes("libx264"));
});

test("args transcode: x264, keyframe 2 s, bitrate configurável, AAC", () => {
  const a = buildFfmpegArgs({ inputUrl: "i", targetUrl: "t", mode: "transcode", videoBitrateKbps: 4500, hasAudio: true });
  assert.ok(a.includes("libx264"));
  assert.equal(a[a.indexOf("-b:v") + 1], "4500k");
  assert.equal(a[a.indexOf("-bufsize") + 1], "9000k");
  assert.ok(a.includes("expr:gte(t,n_forced*2)"));
  assert.equal(a[a.indexOf("-c:a") + 1], "aac");
  const semAudio = buildFfmpegArgs({ inputUrl: "i", targetUrl: "t", mode: "transcode", hasAudio: false });
  assert.ok(!semAudio.includes("0:a:0") && !semAudio.includes("-c:a"));
});

test("targetUrl junta base e key", () => {
  assert.equal(targetUrl("rtmp://a/live2/", "k"), "rtmp://a/live2/k");
});
