/**
 * Executado pelo msh-activate antes de reiniciar a API (dist/migrate.js), como usuário multistream
 * com o api.env carregado. Aplica as migrações e importa o engine.json da Etapa 2 (uma vez).
 * Código de saída != 0 => o msh-activate desfaz a troca de release.
 */
import { loadConfig } from "./config.js";
import { createPool, importLegacy, runMigrations } from "./db/migrate.js";
import { SecretBox } from "./engine/crypto.js";

const cfg = loadConfig();
if (!cfg.databaseUrl) {
  console.log("DATABASE_URL não definido: nada a migrar");
  process.exit(0);
}
const pool = createPool(cfg.databaseUrl);
try {
  const applied = await runMigrations(pool);
  console.log(applied.length ? `migrações aplicadas: ${applied.join(", ")}` : "banco já atualizado");
  const r = await importLegacy(pool, new SecretBox(cfg.encryptionKeyHex), cfg.dataDir);
  if (r.status === "imported")
    console.log(`engine.json importado: ${r.destinations} destino(s), ${r.duplicates} duplicado(s) marcados, key do OBS: ${r.ingest ? "sim" : "não"}`);
  await pool.end();
} catch (e) {
  console.error(`ERRO: ${(e as Error).message}`);
  await pool.end().catch(() => undefined);
  process.exit(1);
}
