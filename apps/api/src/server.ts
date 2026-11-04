import { readFileSync } from "node:fs";
import { buildAuthServer, buildServer } from "./app.js";
import { configProblems, loadConfig } from "./config.js";
import { MemoryAdminSessions, PgAdminSessions, type AdminSessions } from "./db/admin-sessions.js";
import { MemoryHistory, PgHistory, type HistoryReader } from "./db/history.js";
import { createPool, importLegacy, runMigrations } from "./db/migrate.js";
import { PgStore } from "./db/pg-store.js";
import { SecretBox } from "./engine/crypto.js";
import { Engine } from "./engine/engine.js";
import { mediamtxProbe } from "./engine/mediamtx.js";
import { HealthMonitor, MemoryHealthRepo, type HealthRepo } from "./engine/health.js";
import { PgHealthRepo } from "./db/health-repo.js";
import { PgLiveTestRepo } from "./db/livetest-repo.js";
import { AuthService } from "./auth/service.js";
import type { AuditRepo, UserRepo } from "./auth/types.js";
import { MemoryAuditRepo, PgAuditRepo } from "./db/audit.js";
import { MemoryUserRepo, PgUserRepo } from "./db/users.js";
import { LiveTestRunner, MemoryLiveTestRepo, type LiveTestRepo } from "./engine/livetest.js";
import { AudienceService, MemoryAudienceRepo, type AudienceRepo } from "./engine/audience.js";
import { PgAudienceRepo } from "./db/audience-repo.js";
import { PreviewService } from "./engine/preview.js";
import { SecurityService } from "./engine/security.js";
import { ServerInfo } from "./engine/server-info.js";
import { EngineStore } from "./engine/store.js";
import type { HistorySink, Store } from "./engine/types.js";
import { log } from "./log.js";

const cfg = loadConfig();

let version = process.env.APP_VERSION ?? "dev";
try {
  version = readFileSync(new URL("../../../VERSION", import.meta.url), "utf8").trim();
} catch {
  /* VERSION só existe em releases empacotadas */
}

const problems = configProblems(cfg);
if (problems.length) {
  for (const p of problems) log("error", "config", { problem: p });
  process.exit(1); // health check falha => msh-activate reverte a release
}

async function main(): Promise<void> {
  const box = new SecretBox(cfg.encryptionKeyHex);
  let store: Store;
  let history: HistorySink & HistoryReader;
  let sessions: AdminSessions;
  let healthRepo: HealthRepo;
  let testRepo: LiveTestRepo;
  let users: UserRepo;
  let audit: AuditRepo;
  let audienceRepo: AudienceRepo;
  const pool = cfg.databaseUrl ? createPool(cfg.databaseUrl) : null;

  if (pool) {
    await runMigrations(pool);
    await importLegacy(pool, box, cfg.dataDir);
    const pgHistory = new PgHistory(pool);
    await pgHistory.startup();
    store = await new PgStore(pool, box).load();
    history = pgHistory;
    sessions = new PgAdminSessions(pool);
    const hr = new PgHealthRepo(pool);
    await hr.prune();
    healthRepo = hr;
    const tr = new PgLiveTestRepo(pool);
    await tr.startup();
    testRepo = tr;
    users = new PgUserRepo(pool);
    const au = new PgAuditRepo(pool);
    const pruned = await au.prune(Number(process.env.AUDIT_RETENTION_DAYS) || 365);
    if (pruned) await au.append({ actor: "sistema", action: "audit.prune", result: "ok", details: { removed: pruned } });
    audit = au;
    audienceRepo = new PgAudienceRepo(pool);
    log("info", "storage", { backend: "postgresql" });
  } else {
    store = new EngineStore(cfg.dataDir, box);
    history = new MemoryHistory();
    sessions = new MemoryAdminSessions();
    healthRepo = new MemoryHealthRepo();
    testRepo = new MemoryLiveTestRepo();
    users = new MemoryUserRepo();
    audit = new MemoryAuditRepo();
    audienceRepo = new MemoryAudienceRepo();
    log("warn", "storage", { backend: "arquivo (DATABASE_URL não definido: só para desenvolvimento)" });
  }

  const engine = new Engine({
    store,
    history,
    probe: mediamtxProbe(cfg.mediamtxApiUrl, cfg.ingestPath),
    ffmpegPath: cfg.ffmpegPath,
    inputUrl: `${cfg.mediamtxRtmpUrl}/${cfg.ingestPath}`,
    ingestPath: cfg.ingestPath,
    ingestUser: cfg.ingestUser,
    ...(cfg.publicRtmpUrl.includes("IP_DO_SERVIDOR") ? {} : { publicRtmpUrl: cfg.publicRtmpUrl }),
    liveLockPath: cfg.liveLockPath,
    disarmAfterSeconds: cfg.disarmAfterSeconds,
    pollIntervalMs: cfg.pollIntervalMs,
  });

  const h = cfg.health;
  const health = new HealthMonitor({
    store, repo: healthRepo, history, isRunning: (id) => engine.isRunning(id),
    intervalSeconds: h.intervalSeconds, staleSeconds: h.staleSeconds, concurrency: h.concurrency,
    check: { timeoutMs: h.timeoutMs, latencyWarnMs: h.latencyWarnMs, certWarnDays: h.certWarnDays },
  });
  engine.attachHealth(health);
  await health.start();

  const tests = new LiveTestRunner({
    engine, store, repo: testRepo, history, ffmpegPath: cfg.ffmpegPath,
    probe: (path) => mediamtxProbe(cfg.mediamtxApiUrl, path)(), rtmpBase: cfg.mediamtxRtmpUrl, ingestPath: cfg.ingestPath,
  });
  engine.attachTestStatus(() => tests.status());

  const auth = new AuthService(users, sessions, box);
  if (await auth.setupRequired()) log("warn", "nenhum usuário do painel: crie o primeiro admin com 'sudo msh user add NOME --role admin'");
  await audit.append({ actor: "sistema", action: "service.start", result: "ok", details: { version } });

  const audience = new AudienceService({ store, repo: audienceRepo, box, isLive: () => engine.status().live, activeIds: () => engine.runningIds() });
  await audience.start();
  engine.attachExtra(() => ({ audience: audience.snapshot() }));
  const preview = new PreviewService({ ffmpegPath: cfg.ffmpegPath, rtmpBase: cfg.mediamtxRtmpUrl });
  const security = new SecurityService({ users, audit, tlsCertPath: cfg.tlsCertPath, backupStatusPath: cfg.backupStatusPath });
  const serverInfo = new ServerInfo({ lookupUrl: cfg.publicIpLookup });

  const api = buildServer(version, { engine, adminToken: cfg.adminToken, sessions, users, auth, audit, history, health, tests, audience, preview, security, serverInfo });
  const mtxAuth = buildAuthServer(engine);
  api.listen(cfg.port, cfg.host, () => log("info", "api listening", { host: cfg.host, port: cfg.port, version }));
  mtxAuth.listen(cfg.authPort, "127.0.0.1", () => log("info", "mediamtx auth listening", { host: "127.0.0.1", port: cfg.authPort }));
  engine.start();

  let closing = false;
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.on(sig, () => {
      if (closing) return;
      closing = true;
      log("info", "shutting down", { signal: sig });
      void (async () => {
        health.stop();
        audience.stop();
        await tests.cancel("serviço encerrado");
        await engine.stop();
        api.closeAllConnections();
        api.close();
        mtxAuth.close();
        if (history instanceof PgHistory) await history.flush();
        await pool?.end();
      })().finally(() => process.exit(0));
    });
  }
}

main().catch((e: unknown) => {
  log("error", "startup failed", { error: (e as Error).message });
  process.exit(1);
});
