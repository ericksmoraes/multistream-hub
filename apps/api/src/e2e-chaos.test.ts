/**
 * Falhas provocadas durante a live (MediaMTX, FFmpeg e PostgreSQL reais). Só roda com MEDIAMTX_BIN;
 * o cenário do banco precisa também de E2E_DATABASE_URL (banco descartável).
 *   bash scripts/test-pg.sh --e2e
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, connect, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPool } from "./db/migrate.js";
import { tmp, waitFor } from "./engine/test-helpers.js";

const BIN = process.env.MEDIAMTX_BIN;
const DB = process.env.E2E_DATABASE_URL;
const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const P = { hub: 41935, hubApi: 49997, api: 44000, auth: 44001, platA: 42935, platAApi: 49998, platB: 42936, platBApi: 49996, pgProxy: 45432 };
const TOKEN = "c".repeat(48);

/** Proxy TCP que dá para "cortar" (simula o PostgreSQL fora do ar sem parar o servidor do teste). */
function cuttableProxy(port: number, target: { host: string; port: number }) {
  let server: Server | null = null;
  const socks = new Set<Socket>();
  const up = () => new Promise<void>((r) => {
    server = createServer((c) => {
      const u = connect(target.port, target.host);
      socks.add(c); socks.add(u);
      c.pipe(u); u.pipe(c);
      const end = () => { c.destroy(); u.destroy(); socks.delete(c); socks.delete(u); };
      c.on("error", end); u.on("error", end); c.on("close", end); u.on("close", end);
    });
    server.listen(port, "127.0.0.1", r);
  });
  const down = () => new Promise<void>((r) => {
    for (const s of socks) s.destroy();
    socks.clear();
    const srv = server;
    server = null;
    if (srv) srv.close(() => r());
    else r();
  });
  return { up, down };
}

test("falhas durante a live: MediaMTX, API, PostgreSQL e rede de um destino", { skip: !BIN && "defina MEDIAMTX_BIN", timeout: 300_000 }, async () => {
  const dir = tmp("msh-chaos-");
  const procs = new Map<string, ChildProcess>();
  const logs: string[] = [];
  const run = (tag: string, cmd: string, args: string[], env: NodeJS.ProcessEnv = {}) => {
    const c = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    c.stdout!.on("data", (d: Buffer) => logs.push(`[${tag}] ${d}`));
    c.stderr!.on("data", (d: Buffer) => logs.push(`[${tag}] ${d}`));
    procs.get(tag)?.kill("SIGKILL");
    procs.set(tag, c);
    return c;
  };
  const stopProc = async (tag: string, sig: NodeJS.Signals = "SIGTERM") => {
    const c = procs.get(tag);
    if (!c || c.exitCode !== null) return;
    c.kill(sig);
    await new Promise((r) => c.once("close", r));
  };
  const j = async (m: string, p: string, b?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${P.api}${p}`, { method: m, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, ...(b !== undefined ? { body: JSON.stringify(b) } : {}) });
    const t = await r.text();
    return { status: r.status, data: t ? (JSON.parse(t) as Record<string, unknown>) : {} };
  };
  type W = { state: string; pid: number | null; restarts: number };
  type St = { armed: boolean; live: boolean; source: { ready: boolean }; destinations: Array<{ name: string; worker: W | null }> };
  const status = async () => (await j("GET", "/engine/status")).data as unknown as St;
  const worker = async (n: string) => (await status()).destinations.find((d) => d.name === n)?.worker ?? null;
  const ready = async (apiPort: number, path: string) => {
    try { const r = await fetch(`http://127.0.0.1:${apiPort}/v3/paths/get/${path}`); return r.ok && ((await r.json()) as { ready: boolean }).ready; } catch { return false; }
  };
  const proxy = DB ? cuttableProxy(P.pgProxy, { host: new URL(DB).hostname, port: Number(new URL(DB).port || 5432) }) : null;
  const dbUrl = DB ? DB.replace(/@[^/]+\//, `@127.0.0.1:${P.pgProxy}/`) : "";
  const lock = join(dir, "live.lock");
  const startApi = () => run("api", process.execPath, [join(repo, "apps/api/dist/server.js")], {
    PORT: String(P.api), MEDIAMTX_AUTH_PORT: String(P.auth), ADMIN_API_TOKEN: TOKEN, STREAM_KEY_ENCRYPTION_KEY: "cd".repeat(32),
    ENGINE_DATA_DIR: join(dir, "data"), LIVE_LOCK_PATH: lock, MEDIAMTX_API_URL: `http://127.0.0.1:${P.hubApi}`,
    MEDIAMTX_RTMP_URL: `rtmp://127.0.0.1:${P.hub}`, DISARM_AFTER_SECONDS: "60", ENGINE_POLL_MS: "500", FFMPEG_PATH: FFMPEG,
    DATABASE_URL: dbUrl, HEALTH_INTERVAL_SECONDS: "100000",
  });
  let key = "";
  const startObs = () => run("obs", FFMPEG, ["-hide_banner", "-loglevel", "error", "-re", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=30",
    "-f", "lavfi", "-i", "sine", "-c:v", "libx264", "-preset", "ultrafast", "-g", "60", "-c:a", "aac", "-f", "flv", `rtmp://127.0.0.1:${P.hub}/live?user=obs&pass=${key}`]);
  const plat = (tag: string, port: number, apiPort: number) => {
    writeFileSync(join(dir, `${tag}.yml`), [`rtmpAddress: 127.0.0.1:${port}`, "api: true", `apiAddress: 127.0.0.1:${apiPort}`, "rtsp: false", "hls: false", "webrtc: false", "srt: false", "moq: false", "paths:", "  all_others:", ""].join("\n"));
    return run(tag, BIN!, [join(dir, `${tag}.yml`)]);
  };

  try {
    if (DB) {
      const p = createPool(DB);
      await p.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
      await p.end();
      await proxy!.up();
    }
    writeFileSync(join(dir, "hub.yml"), readFileSync(join(repo, "deploy/mediamtx/mediamtx.yml"), "utf8")
      .replace("rtmpAddress: :1935", `rtmpAddress: 127.0.0.1:${P.hub}`).replace("apiAddress: 127.0.0.1:9997", `apiAddress: 127.0.0.1:${P.hubApi}`)
      .replace("127.0.0.1:4001/", `127.0.0.1:${P.auth}/`));
    plat("platA", P.platA, P.platAApi);
    plat("platB", P.platB, P.platBApi);
    startApi();
    run("hub", BIN!, [join(dir, "hub.yml")]);
    await waitFor(async () => (await fetch(`http://127.0.0.1:${P.api}/health`).catch(() => null))?.ok === true, 15_000);
    key = (await j("POST", "/engine/ingest/rotate")).data.key as string;
    await j("POST", "/engine/destinations", { name: "A", url: `rtmp://127.0.0.1:${P.platA}/a`, streamKey: "ka" });
    await j("POST", "/engine/destinations", { name: "B", url: `rtmp://127.0.0.1:${P.platB}/b`, streamKey: "kb" });
    startObs();
    await j("POST", "/engine/arm");
    const live = async () => (await ready(P.platAApi, "a/ka")) && (await ready(P.platBApi, "b/kb"));
    await waitFor(live, 30_000);

    // 1) Rede de um destino cai (plataforma A some): só A reconecta; B mantém o mesmo processo
    const bPid = (await worker("B"))!.pid;
    await stopProc("platA", "SIGKILL");
    await waitFor(async () => (await worker("A"))?.state === "backoff", 20_000);
    assert.equal((await worker("B"))!.pid, bPid, "B não foi afetado");
    plat("platA", P.platA, P.platAApi);
    await waitFor(() => ready(P.platAApi, "a/ka"), 40_000);
    assert.equal((await worker("B"))!.pid, bPid);
    assert.equal((await worker("B"))!.restarts, 0);

    // 2) MediaMTX reinicia: a fonte some e volta (o OBS reconecta); os destinos voltam sozinhos, motor segue armado
    await stopProc("hub", "SIGKILL");
    await waitFor(async () => !(await status()).source.ready, 15_000);
    run("hub", BIN!, [join(dir, "hub.yml")]);
    await new Promise((r) => setTimeout(r, 1500));
    startObs(); // o OBS real reconecta sozinho
    await waitFor(live, 40_000);
    assert.equal((await status()).armed, true, "continua armado");

    // 3) PostgreSQL fora do ar: a transmissão continua; o histórico volta quando o banco volta
    if (DB) {
      const pool = createPool(DB);
      const count = async () => Number((await pool.query("SELECT count(*) FROM engine_events")).rows[0].count);
      const before = await count();
      await proxy!.down();
      const aPid = (await worker("A"))!.pid;
      await new Promise((r) => setTimeout(r, 6000));
      assert.ok(await live(), "a live segue com o banco fora");
      assert.equal((await worker("A"))!.pid, aPid, "nenhum destino reiniciou por causa do banco");
      assert.equal((await fetch(`http://127.0.0.1:${P.api}/health`)).ok, true);
      await proxy!.up();
      await j("POST", "/engine/disarm"); // gera eventos novos
      await waitFor(async () => (await count()) > before, 20_000);
      await j("POST", "/engine/arm");
      await waitFor(live, 30_000);
      await pool.end();
    }

    // 4) API morre (SIGKILL) no meio da live: o systemd mata o grupo do serviço e sobe de novo.
    //    Aqui: mata a API e os FFmpeg filhos (o que o KillMode do systemd faz) e sobe outra.
    const ffPids = (await status()).destinations.map((d) => d.worker?.pid).filter((x): x is number => !!x);
    assert.ok(existsSync(lock), "lock existe durante a live");
    await stopProc("api", "SIGKILL");
    for (const p of ffPids) { try { process.kill(p, "SIGKILL"); } catch { /* já saiu */ } }
    startApi();
    await waitFor(async () => (await fetch(`http://127.0.0.1:${P.api}/health`).catch(() => null))?.ok === true, 15_000);
    const st = await status();
    assert.deepEqual([st.armed, st.live, existsSync(lock)], [false, false, false], "volta desarmada e sem lock órfão");
    assert.equal(st.destinations.length, 2, "configuração preservada");
    await j("POST", "/engine/arm");
    await waitFor(live, 30_000);
    await j("POST", "/engine/disarm");
  } catch (e) {
    console.error(logs.join("").split("\n").slice(-60).join("\n"));
    throw e;
  } finally {
    for (const c of procs.values()) c.kill("SIGKILL");
    await proxy?.down();
  }
});
