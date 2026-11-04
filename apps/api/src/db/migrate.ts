import pg from "pg";
import type { SecretBox } from "../engine/crypto.js";
import { readLegacyFile } from "../engine/store.js";
import { log } from "../log.js";
import { MIGRATIONS } from "./migrations.js";

const LOCK_ID = 7351001; // pg_advisory_lock: impede duas migrações ao mesmo tempo

/** Aplica as migrações pendentes, cada uma em sua transação. Idempotente. Retorna as aplicadas. */
export async function runMigrations(pool: pg.Pool): Promise<string[]> {
  const c = await pool.connect();
  const applied: string[] = [];
  try {
    await c.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
    await c.query("CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const done = new Set((await c.query<{ id: string }>("SELECT id FROM schema_migrations")).rows.map((r) => r.id));
    for (const m of MIGRATIONS) {
      if (done.has(m.id)) continue;
      await c.query("BEGIN");
      try {
        await c.query(m.sql);
        await c.query("INSERT INTO schema_migrations (id) VALUES ($1)", [m.id]);
        await c.query("COMMIT");
        applied.push(m.id);
        log("info", "migration applied", { id: m.id });
      } catch (e) {
        await c.query("ROLLBACK");
        throw new Error(`migração ${m.id} falhou: ${(e as Error).message}`);
      }
    }
  } finally {
    await c.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]).catch(() => undefined);
    c.release();
  }
  return applied;
}

export interface ImportResult {
  status: "imported" | "already" | "absent";
  destinations: number;
  duplicates: number;
  ingest: boolean;
}

/**
 * Importa o engine.json da Etapa 2 uma única vez (marca em app_meta). O arquivo NÃO é alterado,
 * para que um rollback para a Etapa 2 continue com seus dados. Destinos repetidos (mesma URL + key)
 * entram desabilitados, marcados como duplicados.
 */
export async function importLegacy(pool: pg.Pool, box: SecretBox, dataDir: string): Promise<ImportResult> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock($1)", [LOCK_ID + 1]);
    const mark = await c.query("SELECT value FROM app_meta WHERE key = 'legacy_engine_json'");
    if (mark.rowCount) {
      await c.query("ROLLBACK");
      return { status: "already", destinations: 0, duplicates: 0, ingest: false };
    }
    const file = readLegacyFile(dataDir);
    const res: ImportResult = { status: file ? "imported" : "absent", destinations: 0, duplicates: 0, ingest: false };
    if (file) {
      if (file.ingest) {
        const r = await c.query(
          "INSERT INTO ingest (id, username, key_hash, rotated_at) VALUES (1, $1, $2, $3) ON CONFLICT (id) DO NOTHING",
          [file.ingest.user, file.ingest.keyHash, file.ingest.rotatedAt],
        );
        res.ingest = (r.rowCount ?? 0) > 0;
      }
      const seen = new Set((await c.query<{ f: string }>("SELECT key_fingerprint AS f FROM destinations WHERE NOT flagged_duplicate")).rows.map((r) => r.f));
      for (const d of file.destinations) {
        const fp = box.fingerprint(d.url, box.decrypt(d.streamKeyEnc));
        const dup = seen.has(fp);
        seen.add(fp);
        const name = dup ? `${d.name.slice(0, 51)} (duplicado)` : d.name;
        const r = await c.query(
          `INSERT INTO destinations (id, name, url, stream_key_enc, key_fingerprint, flagged_duplicate, enabled, mode, video_bitrate_kbps, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
          [d.id, name, d.url, d.streamKeyEnc, fp, dup, dup ? false : d.enabled, d.mode, d.videoBitrateKbps ?? null, d.createdAt, d.updatedAt],
        );
        if (r.rowCount) {
          res.destinations++;
          if (dup) res.duplicates++;
        }
      }
    }
    await c.query("INSERT INTO app_meta (key, value) VALUES ('legacy_engine_json', $1)", [JSON.stringify(res)]);
    await c.query("COMMIT");
    if (file) log("info", "engine.json importado", { ...res });
    return res;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

export function createPool(url: string): pg.Pool {
  const pool = new pg.Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000 });
  pool.on("error", (e) => log("error", "postgres pool error", { error: e.message }));
  return pool;
}
