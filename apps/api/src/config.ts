/** Configuração da API/motor a partir do ambiente (/etc/multistream-hub/api.env). */
export interface Config {
  host: string;
  port: number;
  authPort: number;
  adminToken: string;
  encryptionKeyHex: string;
  dataDir: string;
  liveLockPath: string;
  mediamtxApiUrl: string;
  mediamtxRtmpUrl: string;
  ingestPath: string;
  ingestUser: string;
  publicRtmpUrl: string;
  ffmpegPath: string;
  disarmAfterSeconds: number;
  pollIntervalMs: number;
  databaseUrl: string;
}

function num(v: string | undefined, def: number): number {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) ? n : def;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    host: env.HOST ?? "127.0.0.1",
    port: num(env.PORT, 4000),
    authPort: num(env.MEDIAMTX_AUTH_PORT, 4001),
    adminToken: env.ADMIN_API_TOKEN ?? "",
    encryptionKeyHex: env.STREAM_KEY_ENCRYPTION_KEY ?? "",
    dataDir: env.ENGINE_DATA_DIR ?? "/var/lib/multistream-hub",
    liveLockPath: env.LIVE_LOCK_PATH ?? "/run/multistream-hub/live.lock",
    mediamtxApiUrl: (env.MEDIAMTX_API_URL ?? "http://127.0.0.1:9997").replace(/\/+$/, ""),
    mediamtxRtmpUrl: (env.MEDIAMTX_RTMP_URL ?? "rtmp://127.0.0.1:1935").replace(/\/+$/, ""),
    ingestPath: env.INGEST_STREAM_PATH ?? "live",
    ingestUser: env.INGEST_USER ?? "obs",
    publicRtmpUrl: (env.PUBLIC_RTMP_URL ?? "rtmp://IP_DO_SERVIDOR:1935").replace(/\/+$/, ""),
    ffmpegPath: env.FFMPEG_PATH ?? "/usr/bin/ffmpeg",
    disarmAfterSeconds: num(env.DISARM_AFTER_SECONDS, 120),
    pollIntervalMs: num(env.ENGINE_POLL_MS, 2000),
    databaseUrl: env.DATABASE_URL && !env.DATABASE_URL.includes("CHANGE_ME") ? env.DATABASE_URL : "",
  };
}

/** Erros de configuração que impedem o motor de iniciar com segurança. */
export function configProblems(c: Config): string[] {
  const p: string[] = [];
  if (!/^[0-9a-fA-F]{64}$/.test(c.encryptionKeyHex)) p.push("STREAM_KEY_ENCRYPTION_KEY deve ter 64 caracteres hex (32 bytes)");
  if (c.adminToken.length < 32) p.push("ADMIN_API_TOKEN ausente ou curto (mínimo 32 caracteres)");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(c.ingestPath)) p.push("INGEST_STREAM_PATH inválido");
  return p;
}
