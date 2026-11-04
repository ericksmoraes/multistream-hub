/**
 * Testes com PostgreSQL REAL. Só rodam com DATABASE_URL_TEST (banco descartável: o schema public é recriado).
 *   bash scripts/test-pg.sh      (sobe um PostgreSQL temporário e roda tudo)
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type pg from "pg";
import { SecretBox, hashKey } from "../engine/crypto.js";
import { DuplicateError } from "../engine/types.js";
import { TEST_KEY_HEX, tmp } from "../engine/test-helpers.js";
import { PgAdminSessions } from "./admin-sessions.js";
import { PgAuditRepo } from "./audit.js";
import { PgUserRepo } from "./users.js";
import { PgHealthRepo } from "./health-repo.js";
import type { CheckResult } from "../engine/linkcheck.js";
import { PgHistory } from "./history.js";
import { createPool, importLegacy, runMigrations } from "./migrate.js";
import { PgStore } from "./pg-store.js";

process.env.MSH_SILENT = "1";
const URL_ = process.env.DATABASE_URL_TEST;
const skip = !URL_ && "defina DATABASE_URL_TEST";
const box = new SecretBox(TEST_KEY_HEX);
let pool: pg.Pool;

before(async () => {
  if (!URL_) return;
  pool = createPool(URL_);
  await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
});
after(async () => {
  await pool?.end();
});

async function dump(): Promise<string> {
  const out: string[] = [];
  for (const t of ["destinations", "ingest", "engine_events", "live_sessions", "admin_sessions", "app_meta", "users", "audit_log"])
    out.push(JSON.stringify((await pool.query(`SELECT * FROM ${t}`)).rows));
  return out.join("\n");
}

test("migrações: aplicam uma vez e são idempotentes", { skip }, async () => {
  assert.deepEqual(await runMigrations(pool), ["001_etapa3_destinos_historico", "002_etapa4_link_checks", "003_etapa5_live_tests", "004_etapa6_usuarios_auditoria", "005_v1_1_publico", "006_v1_2_cortes_publicacao"]);
  assert.deepEqual(await runMigrations(pool), []);
  await Promise.all([runMigrations(pool), runMigrations(pool)]); // concorrentes: o advisory lock serializa
  const t = await pool.query("SELECT count(*)::int AS n FROM schema_migrations");
  assert.equal(t.rows[0].n, 6);
});

test("importa o engine.json da Etapa 2 uma vez; repetidos entram desabilitados; arquivo intacto", { skip }, async () => {
  const dir = tmp();
  const now = new Date().toISOString();
  const mk = (id: string, name: string, url: string, key: string) =>
    ({ id, name, url, streamKeyEnc: box.encrypt(key), enabled: true, mode: "auto", createdAt: now, updatedAt: now });
  const file = {
    version: 1,
    ingest: { user: "obs", keyHash: hashKey("chave-do-obs"), rotatedAt: now },
    destinations: [
      mk("9c49f414-c3af-4059-ba7d-8f09fe17bbde", "YouTube", "rtmp://a.rtmp.youtube.com/live2", "YT-KEY"),
      mk("42678212-4de6-432d-86f3-9caed31382b4", "YouTube", "rtmp://a.rtmp.youtube.com/live2", "YT-KEY"),
      mk("591329b3-37b3-48ec-981c-c13bd36e5995", "Twitch", "rtmp://live.twitch.tv/app", "TW-KEY"),
    ],
  };
  writeFileSync(join(dir, "engine.json"), JSON.stringify(file), { mode: 0o600 });
  const before = createHash("sha256").update(readFileSync(join(dir, "engine.json"))).digest("hex");

  const r = await importLegacy(pool, box, dir);
  assert.deepEqual(r, { status: "imported", destinations: 3, duplicates: 1, ingest: true });
  assert.equal((await importLegacy(pool, box, dir)).status, "already");
  assert.equal(createHash("sha256").update(readFileSync(join(dir, "engine.json"))).digest("hex"), before);

  const store = await new PgStore(pool, box).load();
  const dup = store.get("42678212-4de6-432d-86f3-9caed31382b4")!;
  assert.equal(dup.flaggedDuplicate, true);
  assert.equal(dup.enabled, false);
  assert.equal(dup.name, "YouTube (duplicado)");
  assert.equal(store.streamKey("9c49f414-c3af-4059-ba7d-8f09fe17bbde"), "YT-KEY");
  assert.equal(store.getIngest()?.user, "obs");
  const db = await dump();
  for (const k of ["YT-KEY", "TW-KEY", "chave-do-obs"]) assert.ok(!db.includes(k), k);
});

test("PgStore: CRUD, duplicado recusado (cache e restrição do banco)", { skip }, async () => {
  const s = await new PgStore(pool, box).load();
  const d = await s.create({ name: "Kick", url: "rtmps://kick/app", streamKey: "KICK-1", mode: "transcode", videoBitrateKbps: 4500 });
  await assert.rejects(s.create({ name: "Kick 2", url: "rtmps://kick/app", streamKey: "KICK-1" }), DuplicateError);
  // outra instância com cache antigo: quem barra é o índice único do banco
  const stale = await new PgStore(pool, box).load();
  const other = await stale.create({ name: "X", url: "rtmp://x/app", streamKey: "X-1" });
  await assert.rejects(s.create({ name: "X de novo", url: "rtmp://x/app", streamKey: "X-1" }), DuplicateError);
  await stale.remove(other.id);

  const u = await s.update(d.id, { streamKey: "KICK-2", enabled: false });
  assert.equal(u?.enabled, false);
  const fresh = await new PgStore(pool, box).load();
  assert.equal(fresh.streamKey(d.id), "KICK-2");
  assert.equal(fresh.get(d.id)?.videoBitrateKbps, 4500);
  assert.equal(await s.remove(d.id), true);
  assert.equal(await s.remove(d.id), false);
  assert.ok(!(await dump()).includes("KICK-"));
});

test("PgStore: chave de criptografia errada impede a subida", { skip }, async () => {
  await assert.rejects(new PgStore(pool, new SecretBox("22".repeat(32))).load());
});

test("PgHistory: sessão de live, eventos e falhas; sessão aberta é fechada na subida", { skip }, async () => {
  const h = new PgHistory(pool);
  h.event({ type: "armed" });
  h.liveStarted([{ id: "591329b3-37b3-48ec-981c-c13bd36e5995", name: "Twitch" }]);
  h.event({ type: "dest_exited", destinationId: "591329b3-37b3-48ec-981c-c13bd36e5995", destinationName: "Twitch", message: "código 1" });
  h.liveEnded("desarmado pelo operador");
  h.liveStarted([{ id: "591329b3-37b3-48ec-981c-c13bd36e5995", name: "Twitch" }]); // fica aberta
  await h.flush();
  const [open1, closed] = await h.sessions(2);
  assert.equal(open1!.endedAt, null);
  assert.equal(closed!.endReason, "desarmado pelo operador");
  assert.equal(closed!.failures, 1);
  const ev = await h.events({ limit: 10, sessionId: closed!.id });
  assert.deepEqual(ev.map((e) => e.type), ["live_ended", "dest_exited", "live_started"]);
  assert.equal((await h.events({ limit: 10, destinationId: "591329b3-37b3-48ec-981c-c13bd36e5995" })).length, 1);

  await new PgHistory(pool).startup();
  const [open2] = await h.sessions(1);
  assert.equal(open2!.endReason, "serviço reiniciado");
});

test("usuários, sessões (só hash, inatividade, encerrar por usuário) e auditoria encadeada com retenção", { skip }, async () => {
  const users = new PgUserRepo(pool);
  const u = await users.create({ username: "Erick", passwordHash: "scrypt:1:a:b", role: "admin" });
  assert.equal(u.username, "erick");
  await assert.rejects(users.create({ username: "erick", passwordHash: "scrypt:1:a:b", role: "viewer" }));
  assert.equal((await users.update(u.id, { failedLogins: 3, lockedUntil: new Date().toISOString() }))?.failedLogins, 3);

  const s = new PgAdminSessions(pool);
  const t = await s.create(u.id, "10.20.30.7", "navegador");
  assert.equal((await s.validate(t))?.userId, u.id);
  assert.equal(await s.validate(t + "x"), null);
  assert.ok(!(await dump()).includes(t));
  await pool.query("UPDATE admin_sessions SET last_seen_at = now() - interval '31 minutes'");
  assert.equal(await s.validate(t), null, "30 min parado");
  const t2 = await s.create(u.id, null, null), t3 = await s.create(u.id, null, null);
  const keep = (await s.validate(t3))!.sessionId;
  assert.equal(await s.destroyUser(u.id, keep), 2, "a expirada e a t2; a atual fica");
  assert.equal(await s.validate(t2), null);
  assert.ok(await s.validate(t3));
  assert.equal((await s.list()).length, 1);
  assert.equal(await s.destroyById(keep), true);
  await users.remove(u.id);

  const audit = new PgAuditRepo(pool);
  await Promise.all(Array.from({ length: 8 }, (_, i) => audit.append({ actor: `a${i}`, action: "POST /x", result: "ok", details: { i } })));
  assert.deepEqual(await audit.verify(), { ok: true, count: 8, brokenAt: null }, "inserções concorrentes mantêm a cadeia");
  await pool.query("UPDATE audit_log SET at = now() - interval '400 days' WHERE id IN (SELECT id FROM audit_log ORDER BY id LIMIT 3)");
  // mudar "at" quebra a cadeia dessas linhas, mas elas serão podadas: a âncora preserva o restante
  assert.equal(await audit.prune(365), 3);
  assert.deepEqual(await audit.verify(), { ok: true, count: 5, brokenAt: null });
  await pool.query("UPDATE audit_log SET details = '{\"i\": 99}' WHERE id = (SELECT id FROM audit_log ORDER BY id LIMIT 1 OFFSET 2)");
  const v = await audit.verify();
  assert.equal(v.ok, false);
  assert.ok(v.brokenAt);
});

test("PgHealthRepo: grava, último por destino, série de 24 h, retenção e remoção em cascata", { skip }, async () => {
  const s = await new PgStore(pool, box).load();
  const d = await s.create({ name: "Saúde", url: "rtmp://saude/app", streamKey: "SAUDE-KEY" });
  const repo = new PgHealthRepo(pool);
  const mk = (at: Date, status: CheckResult["status"], ms: number): CheckResult => ({
    status, checkedAt: at.toISOString(), totalMs: ms + 5, target: { host: "saude", port: 1935, tls: false },
    dns: { ok: true, ms: 1, addresses: ["10.0.0.1"] }, tcp: { ok: true, ms, samplesMs: [ms], reachable: 1, tried: 1 },
    tls: null, rtmp: { ok: true, ms: 2 }, reasons: [],
  });
  await repo.save(d.id, mk(new Date(Date.now() - 40 * 86400_000), "healthy", 10)); // antigo: será podado
  await repo.save(d.id, mk(new Date(Date.now() - 3600_000), "degraded", 400));
  await repo.save(d.id, mk(new Date(), "healthy", 20));
  assert.equal((await repo.latest()).get(d.id)?.tcp?.ms, 20);
  assert.deepEqual((await repo.history(d.id, 24)).map((p) => p.status), ["degraded", "healthy"]);
  await repo.prune(30);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM link_checks WHERE destination_id = $1", [d.id])).rows[0].n, 2);
  await repo.save("00000000-0000-0000-0000-000000000000", mk(new Date(), "healthy", 1)); // destino inexistente: ignorado
  await s.remove(d.id);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM link_checks WHERE destination_id = $1", [d.id])).rows[0].n, 0);
  assert.ok(!(await dump()).includes("SAUDE-KEY"));
});
