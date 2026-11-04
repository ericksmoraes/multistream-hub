import { test } from "node:test";
import assert from "node:assert/strict";
import { detectPlatform, normalizePlatformUrl, PLATFORMS, twitchBandwidthKey } from "./platforms.js";
import { validateDestination } from "./validate.js";

test("catálogo: plataformas principais presentes; servidores fixos são URLs RTMP válidas", () => {
  for (const id of ["youtube", "twitch", "kick", "facebook", "tiktok", "instagram", "x", "linkedin", "rumble"])
    assert.ok(PLATFORMS.some((p) => p.id === id), id);
  for (const p of PLATFORMS) for (const s of p.servers) {
    assert.doesNotThrow(() => validateDestination({ name: p.name, url: s.url, streamKey: "k" }, false), s.url);
    assert.equal(detectPlatform(s.url)?.id, p.id, s.url);
  }
});

test("detecção pelo host", () => {
  assert.equal(detectPlatform("rtmp://a.rtmp.youtube.com/live2")?.id, "youtube");
  assert.equal(detectPlatform("rtmp://live-gru.twitch.tv/app")?.id, "twitch");
  assert.equal(detectPlatform("rtmps://fa723fc1b171.global-contribute.live-video.net/app")?.id, "kick");
  assert.equal(detectPlatform("rtmps://live-api-s.facebook.com:443/rtmp")?.id, "facebook");
  assert.equal(detectPlatform("rtmp://push-rtmp-l11-va01.tiktokcdn.com/stage")?.id, "tiktok");
  assert.equal(detectPlatform("rtmp://meu-servidor.local/app"), null);
});

test("Kick sem /app (como aparece no painel do Kick) é completado", () => {
  assert.equal(normalizePlatformUrl("rtmps://fa723fc1b171.global-contribute.live-video.net"), "rtmps://fa723fc1b171.global-contribute.live-video.net/app");
  assert.equal(validateDestination({ name: "Kick", url: "rtmps://fa723fc1b171.global-contribute.live-video.net/", streamKey: "sk_x" }, false).url,
    "rtmps://fa723fc1b171.global-contribute.live-video.net/app");
  assert.equal(normalizePlatformUrl("rtmp://a.rtmp.youtube.com/live2"), "rtmp://a.rtmp.youtube.com/live2");
});

test("key do teste de banda da Twitch", () => {
  assert.equal(twitchBandwidthKey("live_123_abc"), "live_123_abc?bandwidthtest=true");
  assert.equal(twitchBandwidthKey("live_1?x=1"), "live_1?x=1&bandwidthtest=true");
  assert.equal(twitchBandwidthKey("live_1?bandwidthtest=true"), "live_1?bandwidthtest=true");
});
