import { test } from "node:test";
import assert from "node:assert/strict";
import { AudienceService, MemoryAudienceRepo } from "./audience.js";
import { SecretBox } from "./crypto.js";
import { EngineStore } from "./store.js";
import { TEST_KEY_HEX, tmp } from "./test-helpers.js";

process.env.MSH_SILENT = "1";

/** Simula as APIs oficiais e registra as chamadas. */
function fakeApis() {
  const calls: string[] = [];
  const f = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? "GET"} ${url.replace(/key=[^&]+/, "key=***")}`);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.startsWith("https://id.twitch.tv/oauth2/token")) return String(init?.body).includes("client_secret=certo") ? json({ access_token: "tt", expires_in: 3600 }) : json({ message: "invalid" }, 403);
    if (url.startsWith("https://api.twitch.tv/helix/streams")) return json({ data: url.includes("user_login=canaltw") ? [{ viewer_count: 120 }] : [] });
    if (url.startsWith("https://id.kick.com/oauth/token")) return json({ access_token: "kt", expires_in: 5184000 });
    if (url.startsWith("https://api.kick.com/public/v1/channels")) return json({ data: [{ broadcaster_user_id: 77 }] });
    if (url.startsWith("https://api.kick.com/public/v1/livestreams")) return json({ data: [{ viewer_count: 30 }] });
    if (url.includes("/youtube/v3/search")) return json({ items: [{ id: { videoId: "vid1" } }] });
    if (url.includes("/youtube/v3/videos")) return json({ items: [{ liveStreamingDetails: { concurrentViewers: "1500" } }] });
    return json({}, 404);
  }) as typeof fetch;
  return { f, calls };
}

async function setup() {
  const box = new SecretBox(TEST_KEY_HEX);
  const store = new EngineStore(tmp(), box);
  const yt = await store.create({ name: "YouTube", url: "rtmp://a.rtmp.youtube.com/live2", streamKey: "k1", audienceChannel: "UCcanal" });
  const tw = await store.create({ name: "Twitch", url: "rtmp://live.twitch.tv/app", streamKey: "k2", audienceChannel: "CanalTW" });
  const kk = await store.create({ name: "Kick", url: "rtmps://fa723fc1b171.global-contribute.live-video.net/app", streamKey: "k3", audienceChannel: "canalkick" });
  const fb = await store.create({ name: "Facebook", url: "rtmps://live-api-s.facebook.com:443/rtmp", streamKey: "k4" });
  const { f, calls } = fakeApis();
  const repo = new MemoryAudienceRepo();
  const svc = new AudienceService({ store, repo, box, isLive: () => true, activeIds: () => [yt.id, tw.id, kk.id, fb.id], fetch: f });
  return { svc, repo, calls, ids: { yt: yt.id, tw: tw.id, kk: kk.id, fb: fb.id } };
}

test("soma o público de YouTube, Twitch e Kick; Facebook aparece sem contagem", async () => {
  const { svc } = await setup();
  await svc.setCredentials("youtube", { apiKey: "CHAVE-YT" });
  await svc.setCredentials("twitch", { clientId: "client-id-1", clientSecret: "certo" });
  await svc.setCredentials("kick", { clientId: "kick-client-1", clientSecret: "kick-secret" });
  const s = await svc.poll();
  assert.equal(s.total, 1650);
  assert.equal(s.counted, 3);
  const st = Object.fromEntries(s.destinations.map((d) => [d.name, [d.status, d.viewers]]));
  assert.deepEqual(st, { YouTube: ["ok", 1500], Twitch: ["ok", 120], Kick: ["ok", 30], Facebook: ["unsupported", null] });
});

test("credenciais ficam cifradas e nunca voltam; sem credencial ou canal aparece o motivo; erro da API não derruba a soma", async () => {
  const { svc, repo, calls } = await setup();
  await svc.setCredentials("twitch", { clientId: "client-id-1", clientSecret: "errado" });
  assert.ok(!JSON.stringify(repo.m).includes("errado"), "segredo cifrado");
  assert.deepEqual(svc.configured(), { youtube: false, twitch: true, kick: false });
  const s = await svc.poll();
  const by = Object.fromEntries(s.destinations.map((d) => [d.name, d]));
  assert.equal(by.YouTube!.status, "no_credentials");
  assert.equal(by.Twitch!.status, "error");
  assert.match(by.Twitch!.message!, /credenciais recusadas/);
  assert.equal(s.total, null);
  assert.ok(!calls.join().includes("CHAVE"), "a chave não aparece nem nos registros de chamada");
  await assert.rejects(svc.setCredentials("youtube", { apiKey: "a b" }), /inválido/);
});

test("YouTube: a busca (cara na cota) acontece uma vez; depois só a leitura do vídeo", async () => {
  const { svc, calls } = await setup();
  await svc.setCredentials("youtube", { apiKey: "CHAVE-YT" });
  await svc.poll(); await svc.poll(); await svc.poll();
  assert.equal(calls.filter((c) => c.includes("/search")).length, 1);
  assert.equal(calls.filter((c) => c.includes("/videos")).length, 3);
});
