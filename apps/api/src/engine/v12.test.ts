import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { aiComplete, shiftSrt, writeCaptions } from "./ai.js";
import { MemoryClipRepo, type Clip } from "./clips.js";
import { SecretBox } from "./crypto.js";
import { MemorySettingsRepo, SettingsService } from "./settings.js";
import { MemorySocialRepo, SocialService } from "./social.js";
import { TEST_KEY_HEX, tmp } from "./test-helpers.js";

process.env.MSH_SILENT = "1";
const box = new SecretBox(TEST_KEY_HEX);

/** Servidor falso das APIs: registra as chamadas e responde conforme a rota. */
function api(routes: Array<[RegExp, (url: string, init?: RequestInit) => unknown, number?]>) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const f = (async (u: string | URL, init?: RequestInit) => {
    const url = String(u);
    calls.push({ url, method: init?.method ?? "GET", body: init?.body });
    for (const [re, fn, st] of routes) if (re.test(url)) return new Response(JSON.stringify(fn(url, init)), { status: st ?? 200 });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { f, calls };
}

test("IA: formato de cada provedor (Claude, OpenAI, Ollama)", async () => {
  const a = api([[/anthropic/, () => ({ content: [{ type: "text", text: "ok-claude" }] })], [/openai/, () => ({ choices: [{ message: { content: "ok-openai" } }] })], [/11434/, () => ({ message: { content: "ok-ollama" } })]]);
  const img = Buffer.from([0xff, 0xd8, 1, 2]);
  assert.equal(await aiComplete({ provider: "claude", model: "", apiKey: "k1" }, "sys", "txt", [img], a.f), "ok-claude");
  assert.equal(await aiComplete({ provider: "openai", model: "", apiKey: "k2" }, "sys", "txt", [img], a.f), "ok-openai");
  assert.equal(await aiComplete({ provider: "ollama", model: "llava", ollamaUrl: "http://127.0.0.1:11434" }, "sys", "txt", [img], a.f), "ok-ollama");
  const claude = JSON.parse(String(a.calls[0]!.body));
  assert.equal(claude.messages[0].content[0].source.media_type, "image/jpeg");
  assert.match(JSON.stringify(JSON.parse(String(a.calls[1]!.body)).messages[1].content[1]), /data:image\/jpeg;base64/);
  assert.equal(JSON.parse(String(a.calls[2]!.body)).messages[1].images.length, 1);
});

test("legendas: limite de cada rede respeitado; sem IA usa título + hashtags", async () => {
  const long = "a ".repeat(400);
  const a = api([[/anthropic/, () => ({ content: [{ type: "text", text: JSON.stringify({ x: long, tiktok: "Que momento! #live", instagram: "Reels! #corte" }) }] })]]);
  const c = await writeCaptions({ provider: "claude", model: "", apiKey: "k" }, { title: "Golaço", reason: "virada", transcript: null }, ["x", "tiktok", "instagram"], { tone: "animado", hashtags: "live corte", extra: "", language: "pt-BR" }, a.f);
  assert.ok([...c.x].length <= 280);
  assert.equal(c.tiktok, "Que momento! #live");
  const semIa = await writeCaptions(null, { title: "Golaço", reason: "", transcript: null }, ["x"], { tone: "", hashtags: "live, corte", extra: "", language: "" });
  assert.equal(semIa.x, "Golaço #live #corte");
});

test("legenda SRT deslocada quando o corte começa depois", () => {
  assert.equal(shiftSrt("1\n00:00:07,500 --> 00:00:09,000\nOi\n", 5), "1\n00:00:02,500 --> 00:00:04,000\nOi\n");
});

test("configurações: chaves cifradas e nunca devolvidas; validação", async () => {
  const repo = new MemorySettingsRepo();
  const s = await new SettingsService(repo, box).load();
  await s.update({ ai: { provider: "openai", model: "gpt-x", apiKey: "sk-SEGREDO" }, clips: { auto: true, maxPerHour: 4 } });
  assert.ok(!JSON.stringify([...repo.m.values()]).includes("sk-SEGREDO"));
  assert.ok(!JSON.stringify(s.public()).includes("SEGREDO"));
  assert.equal((s.public().ai as { hasApiKey: boolean }).hasApiKey, true);
  assert.equal(s.aiConfig()?.apiKey, "sk-SEGREDO");
  await assert.rejects(s.update({ clips: { maxPerHour: 999 } }));
  await assert.rejects(s.update({ ai: { provider: "outra" } }));
});

function setupSocial(routes: Parameters<typeof api>[0]) {
  const dir = tmp();
  const file = join(dir, "v.mp4");
  writeFileSync(file, Buffer.alloc(300_000, 1));
  const clips = new MemoryClipRepo();
  const clip: Clip = { id: "11111111-1111-1111-1111-111111111111", createdAt: new Date().toISOString(), partId: "p", start: 0, end: 20, wallStart: "", duration: 20, origin: "manual",
    status: "approved", title: "Golaço", reason: "virada", score: 90, transcript: null, error: null, dir, signals: "" };
  void clips.save(clip);
  const a = api(routes);
  const repo = new MemorySocialRepo();
  const settings = new SettingsService(new MemorySettingsRepo(), box);
  const svc = new SocialService({ repo, clips, box, settings, clipFile: () => file, fetch: a.f, sleep: async () => undefined });
  return { svc, repo, clip, a };
}

test("conexão OAuth: state de uso único; tokens cifrados; nada de segredo na visão pública", async () => {
  const { svc, repo, a } = setupSocial([[/oauth2\/token/, () => ({ access_token: "AT-SEGREDO", refresh_token: "RT-SEGREDO", expires_in: 7200 })], [/users\/me/, () => ({ data: { id: "42", username: "canal" } })]]);
  await svc.configure("x", { clientId: "client-x-1", clientSecret: "CS-SEGREDO" });
  const url = new URL(await svc.authorizeUrl("x", "https://painel/api/social/x/callback"));
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  const state = url.searchParams.get("state")!;
  await assert.rejects(svc.callback("x", "code", "forjado"), /expirado ou inválido/);
  const acc = await svc.callback("x", "code", state);
  assert.equal(acc.username, "@canal");
  await assert.rejects(svc.callback("x", "code", state), /expirado ou inválido/, "state de uso único");
  assert.ok(!JSON.stringify(await repo.accounts()).match(/AT-SEGREDO|RT-SEGREDO|CS-SEGREDO/));
  assert.ok(!JSON.stringify(await svc.publicAccounts()).match(/SEGREDO/));
  assert.match(String(a.calls[0]!.body), /code_verifier=/);
});

test("aprovação x automático; publicação no X (INIT, APPEND, FINALIZE, STATUS, post)", async () => {
  let status = 0;
  const { svc, repo, clip, a } = setupSocial([
    [/media\/upload\?command=STATUS/, () => ({ data: { processing_info: { state: status++ ? "succeeded" : "in_progress", check_after_secs: 1 } } })],
    [/media\/upload$/, (_u, init) => { const cmd = (init?.body as FormData).get("command"); return cmd === "INIT" ? { data: { id: "777" } } : cmd === "FINALIZE" ? { data: { processing_info: { state: "pending", check_after_secs: 1 } } } : {}; }],
    [/2\/tweets/, () => ({ data: { id: "999" } })],
  ]);
  await svc.configure("x", { enabled: true, accessToken: "tok", mode: "approval" });
  const [p] = await svc.draftFor(clip);
  assert.equal(p!.status, "pending_approval", "modo aprovação espera");
  await svc.processQueue();
  assert.equal((await repo.getPost(p!.id))!.status, "pending_approval", "nada publicado sem aprovar");
  await svc.approvePost(p!.id, "Que golaço! #live");
  await svc.processQueue(); // aguarda a publicação disparada pela aprovação
  const done = (await repo.getPost(p!.id))!;
  assert.equal(done.status, "published", done.error ?? "");
  assert.equal(done.url, "https://x.com/i/web/status/999");
  const cmds = a.calls.filter((c) => /media\/upload$/.test(c.url)).map((c) => (c.body as FormData).get("command"));
  assert.deepEqual(cmds, ["INIT", "APPEND", "FINALIZE"]);
  assert.match(String(a.calls.at(-1)!.body), /"media_ids":\["777"\]/);
  await svc.configure("x", { mode: "auto" });
  const [p2] = await svc.draftFor(clip);
  assert.equal(p2!.status, "queued", "modo automático entra direto na fila");
});

test("TikTok: rascunho na caixa de entrada; direto respeita as opções de privacidade da conta", async () => {
  const { svc, repo, clip, a } = setupSocial([
    [/creator_info/, () => ({ data: { privacy_level_options: ["SELF_ONLY"] } })],
    [/inbox\/video\/init|video\/init/, () => ({ data: { publish_id: "pub1", upload_url: "https://upload.tiktok/up1" } })],
    [/upload\.tiktok/, () => ({})],
    [/status\/fetch/, () => ({ data: { status: "SEND_TO_USER_INBOX" } })],
  ]);
  await svc.configure("tiktok", { enabled: true, accessToken: "tok", mode: "auto", tiktokPostMode: "draft" });
  await svc.draftFor(clip);
  await svc.processQueue();
  const p = (await repo.posts(5))[0]!;
  assert.equal(p.status, "published");
  assert.match(p.error ?? "", /caixa de entrada/);
  assert.ok(a.calls.some((c) => /inbox\/video\/init/.test(c.url)));
  assert.match(a.calls.find((c) => c.method === "PUT")!.url, /upload\.tiktok/);
  await svc.configure("tiktok", { tiktokPostMode: "direct", tiktokPrivacy: "PUBLIC_TO_EVERYONE" });
  await svc.draftFor(clip);
  await svc.processQueue();
  const p2 = (await repo.posts(5))[0]!;
  assert.equal(p2.status, "failed");
  assert.match(p2.error!, /indisponível nesta conta/);
});

test("Instagram: Reels por upload direto (sem link público) e publicação", async () => {
  const { svc, repo, clip, a } = setupSocial([
    [/\/media$/, () => ({ id: "cont1", uri: "https://rupload.facebook.com/ig-api-upload/v26.0/cont1" })],
    [/rupload/, () => ({ success: true })],
    [/cont1\?fields=status_code/, () => ({ status_code: "FINISHED" })],
    [/media_publish/, () => ({ id: "m55" })],
    [/m55\?fields=permalink/, () => ({ permalink: "https://www.instagram.com/reel/abc/" })],
  ]);
  await svc.configure("instagram", { enabled: true, accessToken: "tok", userId: "1784", mode: "auto" });
  await svc.draftFor(clip);
  await svc.processQueue();
  const p = (await repo.posts(5))[0]!;
  assert.equal(p.status, "published", p.error ?? "");
  assert.equal(p.url, "https://www.instagram.com/reel/abc/");
  const up = a.calls.find((c) => /rupload/.test(c.url))!;
  assert.equal((up.body as Uint8Array).length, 300_000);
  assert.match(String(a.calls[0]!.body), /"upload_type":"resumable"/);
});

test("erro temporário tenta de novo (até 3); erro definitivo para", async () => {
  let n = 0;
  const { svc, repo, clip } = setupSocial([[/\/media$/, () => { n++; throw new Error("rede caiu"); }]]);
  await svc.configure("instagram", { enabled: true, accessToken: "tok", userId: "1", mode: "auto" });
  await svc.draftFor(clip);
  await svc.processQueue(); await svc.processQueue(); await svc.processQueue();
  const p = (await repo.posts(5))[0]!;
  assert.deepEqual([p.status, p.attempts, n], ["failed", 3, 3]);
});
