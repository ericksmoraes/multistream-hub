/**
 * Teste ponta a ponta com MediaMTX e FFmpeg REAIS. Só roda com MEDIAMTX_BIN definido:
 *   MEDIAMTX_BIN=/caminho/mediamtx npm -w apps/api test      (ou: bash scripts/test-e2e.sh)
 * Sobe: MediaMTX do hub (config real do repo, portas trocadas) + API/motor + um segundo MediaMTX
 * fazendo papel de "plataforma" (YouTube/Twitch...). Publica com FFmpeg como se fosse o OBS.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmp, waitFor } from "./engine/test-helpers.js";
import { createPool } from "./db/migrate.js";

const BIN = process.env.MEDIAMTX_BIN;
const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const P = { hubRtmp: 21935, hubApi: 29997, api: 24000, auth: 24001, platRtmp: 22935, platApi: 29998 };
const TOKEN = "e".repeat(48);
const ENC = "ab".repeat(32);
const DEST_KEYS = ["k1SEGREDOum", "k2SEGREDOdois", "k3SEGREDOtres"];
const DB = process.env.E2E_DATABASE_URL; // opcional: roda o motor com PostgreSQL (banco descartável)

test("e2e: OBS -> MediaMTX -> motor -> vários destinos", { skip: !BIN && "defina MEDIAMTX_BIN", timeout: 120_000 }, async () => {
  const dir = tmp("msh-e2e-");
  const procs: ChildProcess[] = [];
  const logs: string[] = [];
  const run = (cmd: string, args: string[], env: NodeJS.ProcessEnv = {}, tag = cmd) => {
    const c = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    c.stdout!.on("data", (d: Buffer) => logs.push(`[${tag}] ${d.toString()}`));
    c.stderr!.on("data", (d: Buffer) => logs.push(`[${tag}] ${d.toString()}`));
    procs.push(c);
    return c;
  };
  const j = async (m: string, p: string, b?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${P.api}${p}`, {
      method: m,
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      ...(b !== undefined ? { body: JSON.stringify(b) } : {}),
    });
    const t = await r.text();
    return { status: r.status, data: t ? (JSON.parse(t) as Record<string, unknown>) : {} };
  };
  const platReady = async (path: string) => {
    try {
      const r = await fetch(`http://127.0.0.1:${P.platApi}/v3/paths/get/${path}`);
      return r.ok && ((await r.json()) as { ready: boolean }).ready;
    } catch {
      return false;
    }
  };
  type W = { state: string; pid: number | null; restarts: number; mode: string | null; lastError: string | null };
  type St = { armed: boolean; live: boolean; source: { ready: boolean }; destinations: Array<{ id: string; name: string; worker: W | null }> };
  const status = async () => (await j("GET", "/engine/status")).data as unknown as St;
  const worker = async (name: string) => (await status()).destinations.find((d) => d.name === name)?.worker ?? null;
  const publish = (url: string, extra: string[] = []) =>
    run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-re", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=30",
      "-f", "lavfi", "-i", "sine=frequency=440", "-c:v", "libx264", "-preset", "ultrafast", "-g", "60",
      "-c:a", "aac", "-f", "flv", ...extra, url], {}, "obs");

  try {
    // 1) MediaMTX do hub com a config real do repositório (só as portas mudam)
    const hubCfg = readFileSync(join(repo, "deploy/mediamtx/mediamtx.yml"), "utf8")
      .replace("rtmpAddress: :1935", `rtmpAddress: 127.0.0.1:${P.hubRtmp}`)
      .replace("apiAddress: 127.0.0.1:9997", `apiAddress: 127.0.0.1:${P.hubApi}`)
      .replace("127.0.0.1:4001/", `127.0.0.1:${P.auth}/`);
    assert.ok(hubCfg.includes(`${P.auth}`) && hubCfg.includes(`${P.hubRtmp}`));
    writeFileSync(join(dir, "hub.yml"), hubCfg);
    // 2) "Plataforma" de destino: outro MediaMTX aberto
    writeFileSync(join(dir, "plat.yml"), [
      `rtmpAddress: 127.0.0.1:${P.platRtmp}`, "api: true", `apiAddress: 127.0.0.1:${P.platApi}`,
      "rtsp: false", "hls: false", "webrtc: false", "srt: false", "moq: false", "paths:", "  all_others:", "",
    ].join("\n"));
    const lock = join(dir, "live.lock");
    if (DB) {
      const p = createPool(DB);
      await p.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
      await p.end();
    }
    run(process.execPath, [join(repo, "apps/api/dist/server.js")], {
      PORT: String(P.api), MEDIAMTX_AUTH_PORT: String(P.auth), ADMIN_API_TOKEN: TOKEN, STREAM_KEY_ENCRYPTION_KEY: ENC,
      ENGINE_DATA_DIR: join(dir, "data"), LIVE_LOCK_PATH: lock, MEDIAMTX_API_URL: `http://127.0.0.1:${P.hubApi}`,
      MEDIAMTX_RTMP_URL: `rtmp://127.0.0.1:${P.hubRtmp}`, DISARM_AFTER_SECONDS: "4", ENGINE_POLL_MS: "500",
      FFMPEG_PATH: FFMPEG, MSH_SILENT: "0", LOG_LEVEL: "debug", DATABASE_URL: DB ?? "",
    }, "api");
    run(BIN!, [join(dir, "hub.yml")], {}, "hub");
    run(BIN!, [join(dir, "plat.yml")], {}, "plat");
    await waitFor(async () => (await fetch(`http://127.0.0.1:${P.api}/health`).catch(() => null))?.ok === true, 10_000);

    // 3) Key do OBS
    const rot = await j("POST", "/engine/ingest/rotate");
    const ingestKey = rot.data.key as string;
    assert.match(ingestKey, /^[A-Za-z0-9]{32}$/);

    // 4) Key errada => recusado
    const bad = publish(`rtmp://127.0.0.1:${P.hubRtmp}/live?user=obs&pass=errada`);
    await new Promise<void>((r) => bad.on("close", () => r()));
    assert.notEqual(bad.exitCode, 0, "publicação com key errada deve falhar");
    assert.equal((await status()).source.ready, false);

    // 5) Destinos: d1 copy, d2 transcode forçado, d3 inalcançável
    for (const [i, d] of [
      { name: "d1", url: `rtmp://127.0.0.1:${P.platRtmp}/d1` },
      { name: "d2", url: `rtmp://127.0.0.1:${P.platRtmp}/d2`, mode: "transcode", videoBitrateKbps: 1500 },
      { name: "d3", url: "rtmp://127.0.0.1:1/morto" },
    ].entries()) {
      assert.equal((await j("POST", "/engine/destinations", { ...d, streamKey: DEST_KEYS[i] })).status, 201);
    }

    // 5b) Link Health Check contra a "plataforma" real: sem publicar nada nela
    const chk = (await j("POST", "/engine/check")).data as unknown as Array<{ name: string; health: { status: string; reasons: string[] } }>;
    const hs = Object.fromEntries(chk.map((x) => [x.name, x.health.status]));
    assert.deepEqual(hs, { d1: "healthy", d2: "healthy", d3: "unreachable" }, JSON.stringify(chk));
    assert.match(chk.find((x) => x.name === "d3")!.health.reasons[0]!, /TCP 1: conexão recusada/);
    const platPaths = (await (await fetch(`http://127.0.0.1:${P.platApi}/v3/paths/list`)).json()) as { items: unknown[] };
    assert.equal(platPaths.items.length, 0, "a verificação não criou nenhuma publicação na plataforma");

    // 5c) Live Test com fonte sintética: d1 interno, d2 real (confirmado), d3 real inalcançável
    type Rep = { status: string; verdict: string; targets: Array<{ name: string; verdict: string; reasons: string[]; connected: boolean; output: string }> };
    const ids = Object.fromEntries((await status()).destinations.map((d) => [d.name, d.id]));
    const noConfirm = await j("POST", "/engine/tests", { durationSeconds: 12, targets: [{ destinationId: ids.d2, output: "real" }] });
    assert.equal(noConfirm.status, 400, "publicação real sem confirmação é recusada");
    assert.equal(noConfirm.data.field, "confirm");
    const started = await j("POST", "/engine/tests", {
      source: "synthetic", profile: "720p30", durationSeconds: 12,
      targets: [{ destinationId: ids.d1, output: "internal" }, { destinationId: ids.d2, output: "real", confirm: "d2" }, { destinationId: ids.d3, output: "real", confirm: "d3" }],
    });
    assert.equal(started.status, 201, JSON.stringify(started.data));
    assert.equal((await j("POST", "/engine/tests", { targets: [{ destinationId: ids.d1 }] })).status, 400, "um teste por vez");
    await waitFor(() => platReady(`d2/${DEST_KEYS[1]}`), 25_000);
    assert.ok(existsSync(lock), "live.lock durante teste com envio externo");
    assert.equal(await platReady(`d1/${DEST_KEYS[0]}`), false, "saída interna não publica na plataforma");
    assert.equal((await status()).source.ready, false, "a fonte sintética não ocupa o path do OBS");
    await waitFor(async () => (await j("GET", "/engine/tests/current")).data.current === null, 30_000);
    assert.ok(!existsSync(lock), "lock removido no fim do teste");
    const rep = (await j("GET", "/engine/tests/current")).data.last as unknown as Rep;
    if (process.env.E2E_REPORT) console.log(JSON.stringify(rep));
    const v = Object.fromEntries(rep.targets.map((t) => [t.name, t]));
    assert.equal(rep.status, "completed");
    assert.ok(v.d1!.connected && v.d1!.verdict !== "reprovado", JSON.stringify(v.d1));
    assert.ok(v.d2!.connected && v.d2!.verdict !== "reprovado", JSON.stringify(v.d2));
    assert.equal(v.d3!.verdict, "reprovado");
    assert.match(v.d3!.reasons[0]!, /não conectou/);
    assert.equal(rep.verdict, "reprovado");
    assert.equal(((await j("GET", "/engine/tests")).data as unknown as Rep[]).length, 1, "relatório guardado");

    // 5d) Armar durante um teste encerra o teste
    assert.equal((await j("POST", "/engine/tests", { durationSeconds: 60, targets: [{ destinationId: ids.d1 }] })).status, 201);
    await j("POST", "/engine/arm");
    const cur = (await j("GET", "/engine/tests/current")).data as { current: unknown; last: { status: string; endReason: string } };
    assert.deepEqual([cur.current, cur.last.status, cur.last.endReason], [null, "cancelled", "motor armado"]);
    assert.equal((await j("POST", "/engine/tests", { targets: [{ destinationId: ids.d1 }] })).status, 400, "não testa com o motor armado");
    await j("POST", "/engine/disarm");

    // 6) Key certa, no formato do OBS (Servidor: rtmp://IP:1935 | Chave: live?user=obs&pass=KEY)
    const obs = publish(`rtmp://127.0.0.1:${P.hubRtmp}`, ["-rtmp_app", "", "-rtmp_playpath", `live?user=obs&pass=${ingestKey}`]);
    void obs;
    await waitFor(async () => (await status()).source.ready, 15_000);
    assert.ok(!(await worker("d1")), "desarmado: nada sai para os destinos");

    // 7) Arma => d1 e d2 chegam à plataforma ao mesmo tempo; d3 em backoff
    await j("POST", "/engine/arm");
    await waitFor(async () => (await platReady(`d1/${DEST_KEYS[0]}`)) && (await platReady(`d2/${DEST_KEYS[1]}`)), 30_000);
    assert.equal((await worker("d1"))!.mode, "copy");
    assert.equal((await worker("d2"))!.mode, "transcode");
    await waitFor(async () => ((await worker("d3"))?.restarts ?? 0) >= 2, 15_000);
    assert.ok(existsSync(lock), "live.lock existe durante a live");
    // tela do OBS: um JPEG de verdade gerado do sinal que chega ao MediaMTX
    const pv = await fetch(`http://127.0.0.1:${P.api}/engine/preview.jpg`, { headers: { authorization: `Bearer ${TOKEN}` } });
    const img = Buffer.from(await pv.arrayBuffer());
    assert.equal(pv.headers.get("content-type"), "image/jpeg");
    assert.deepEqual([img[0], img[1]], [0xff, 0xd8], "começa como JPEG");
    assert.ok(img.length > 2000);
    const d1h = (await status()).destinations.find((d) => d.name === "d1") as unknown as { health: { status: string; source: string } };
    assert.deepEqual([d1h.health.status, d1h.health.source], ["healthy", "live"], "destino no ar não é sondado");
    assert.equal((await status()).live, true);

    // 7b) Pausar: os destinos passam a receber a tela de intervalo e continuam no ar; Voltar retorna ao OBS
    const before = (await worker("d1"))!.pid;
    const pz = await j("POST", "/engine/pause");
    assert.equal(pz.status, 200, JSON.stringify(pz.data));
    assert.equal(pz.data.paused, true);
    await waitFor(async () => { const w = await worker("d1"); return !!w && w.pid !== before && w.state === "running"; }, 30_000);
    await waitFor(() => platReady(`d1/${DEST_KEYS[0]}`), 20_000);
    const st7 = (await j("GET", "/engine/status")).data as { source: { bitrateKbps: number | null; fps: number | null; width: number | null } };
    assert.ok(st7.source.bitrateKbps && st7.source.bitrateKbps > 50, `bitrate real do OBS (${st7.source.bitrateKbps})`);
    assert.equal(st7.source.width, 640, "resolução lida do vídeo");
    assert.equal(Math.round(st7.source.fps ?? 0), 30, "FPS lido do vídeo");
    const rz = await j("POST", "/engine/resume");
    assert.equal(rz.data.paused, false);
    await waitFor(async () => (await worker("d1"))?.state === "running", 30_000);
    await waitFor(() => platReady(`d1/${DEST_KEYS[0]}`), 20_000);

    // 8) Derruba o FFmpeg de d1: só ele reinicia; d2 segue com o mesmo PID
    await waitFor(async () => (await worker("d2"))?.state === "running", 15_000);
    const d1pid = (await worker("d1"))!.pid!;
    const d2pid = (await worker("d2"))!.pid!;
    process.kill(d1pid, "SIGKILL");
    await waitFor(async () => {
      const w = await worker("d1");
      return !!w && w.pid !== d1pid && w.state === "running";
    }, 20_000);
    await waitFor(() => platReady(`d1/${DEST_KEYS[0]}`), 15_000);
    assert.equal((await worker("d2"))!.pid, d2pid, "d2 não foi afetado");
    assert.equal((await worker("d2"))!.restarts, 0);

    // 9) OBS cai => destinos param, lock some; após 4 s o motor desarma sozinho
    obs.kill("SIGINT");
    await waitFor(async () => !(await status()).source.ready, 15_000);
    await waitFor(async () => !existsSync(lock), 10_000);
    await waitFor(async () => !(await status()).armed, 15_000);

    // 10) Histórico: a live ficou registrada com a falha do d3
    const sessions = (await j("GET", "/engine/history/sessions")).data as unknown as Array<{ endedAt: string | null; endReason: string; failures: number }>;
    assert.ok(sessions[0]?.endedAt && /desarme automático/.test(sessions[0].endReason), JSON.stringify(sessions[0]));
    assert.ok(sessions[0].failures >= 2);

    // 11) Nenhuma key em logs, respostas, arquivo ou banco
    let stored = "";
    if (DB) {
      const p = createPool(DB);
      for (const t of ["destinations", "ingest", "engine_events", "live_sessions", "live_tests"]) stored += JSON.stringify((await p.query(`SELECT * FROM ${t}`)).rows);
      await p.end();
      assert.ok(stored.includes("live_started"), "eventos gravados no banco");
    } else stored = readFileSync(join(dir, "data/engine.json"), "utf8");
    const everything = [
      logs.filter((l) => l.startsWith("[api]")).join(""),
      JSON.stringify(await status()),
      JSON.stringify((await j("GET", "/engine/history/events?limit=500")).data),
      JSON.stringify((await j("GET", "/engine/tests")).data),
      stored,
    ].join("\n");
    for (const k of [...DEST_KEYS, ingestKey]) assert.ok(!everything.includes(k), `segredo vazou: ${k.slice(0, 4)}…`);
    assert.ok(logs.join("").includes("ingest denied"), "tentativa com key errada foi registrada");
    if (process.env.E2E_VERBOSE) console.log(logs.filter((l) => l.startsWith("[api]")).join(""));
  } catch (e) {
    console.error(logs.join("").split("\n").slice(-80).join("\n"));
    throw e;
  } finally {
    for (const p of procs.reverse()) p.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 500));
    for (const p of procs) if (p.exitCode === null) p.kill("SIGKILL");
  }
});
