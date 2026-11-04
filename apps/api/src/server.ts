import { readFileSync } from "node:fs";
import { buildAuthServer, buildServer } from "./app.js";
import { configProblems, loadConfig } from "./config.js";
import { SecretBox } from "./engine/crypto.js";
import { Engine } from "./engine/engine.js";
import { mediamtxProbe } from "./engine/mediamtx.js";
import { EngineStore } from "./engine/store.js";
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

const box = new SecretBox(cfg.encryptionKeyHex);
const store = new EngineStore(cfg.dataDir, box);
const engine = new Engine({
  store,
  probe: mediamtxProbe(cfg.mediamtxApiUrl, cfg.ingestPath),
  ffmpegPath: cfg.ffmpegPath,
  inputUrl: `${cfg.mediamtxRtmpUrl}/${cfg.ingestPath}`,
  ingestPath: cfg.ingestPath,
  ingestUser: cfg.ingestUser,
  liveLockPath: cfg.liveLockPath,
  disarmAfterSeconds: cfg.disarmAfterSeconds,
  pollIntervalMs: cfg.pollIntervalMs,
});

const api = buildServer(version, { engine, adminToken: cfg.adminToken });
const auth = buildAuthServer(engine);

api.listen(cfg.port, cfg.host, () => log("info", "api listening", { host: cfg.host, port: cfg.port, version }));
auth.listen(cfg.authPort, "127.0.0.1", () => log("info", "mediamtx auth listening", { host: "127.0.0.1", port: cfg.authPort }));
engine.start();

let closing = false;
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    if (closing) return;
    closing = true;
    log("info", "shutting down", { signal: sig });
    void engine.stop().finally(() => {
      api.close();
      auth.close();
      process.exit(0);
    });
  });
}
