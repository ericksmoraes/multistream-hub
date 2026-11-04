import { createHash } from "node:crypto";
import type pg from "pg";
import type { AuditEntry, AuditQuery, AuditRepo, AuditRow } from "../auth/types.js";

export const GENESIS = "0".repeat(64);

/** Hash de uma linha: SHA-256 de (hash anterior + JSON canônico dos campos). */
export function auditHash(prev: string, r: { at: string; actor: string; role: string | null; ip: string | null; action: string; target: string | null; result: string; details: Record<string, unknown> }): string {
  const canon = JSON.stringify([r.at, r.actor, r.role, r.ip, r.action, r.target, r.result, sortKeys(r.details)]);
  return createHash("sha256").update(prev).update("\n").update(canon).digest("hex");
}
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]));
  return v;
}
const norm = (e: AuditEntry, at: string) => ({
  at, actor: e.actor.slice(0, 100), role: e.role ?? null, ip: e.ip ?? null, action: e.action.slice(0, 100),
  target: e.target?.slice(0, 200) ?? null, result: e.result, details: e.details ?? {},
});

function verifyRows(rows: AuditRow[], anchor = GENESIS): { ok: boolean; count: number; brokenAt: number | null } {
  let prev = anchor;
  for (const r of rows) {
    if (r.prevHash !== prev || auditHash(prev, r) !== r.hash) return { ok: false, count: rows.length, brokenAt: r.id };
    prev = r.hash;
  }
  return { ok: true, count: rows.length, brokenAt: null };
}

export class PgAuditRepo implements AuditRepo {
  constructor(private readonly pool: pg.Pool) {}
  async append(e: AuditEntry): Promise<void> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT pg_advisory_xact_lock(7351010)");
      const prev = (await c.query<{ hash: string }>("SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1")).rows[0]?.hash ?? GENESIS;
      const r = norm(e, new Date().toISOString());
      await c.query("INSERT INTO audit_log (at, actor, role, ip, action, target, result, details, prev_hash, hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [r.at, r.actor, r.role, r.ip, r.action, r.target, r.result, JSON.stringify(r.details), prev, auditHash(prev, r)]);
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  }
  private map(x: { id: string; at: Date; actor: string; role: string | null; ip: string | null; action: string; target: string | null; result: AuditRow["result"]; details: Record<string, unknown>; prev_hash: string; hash: string }): AuditRow {
    return { id: Number(x.id), at: x.at.toISOString(), actor: x.actor, role: x.role, ip: x.ip, action: x.action, target: x.target, result: x.result, details: x.details, prevHash: x.prev_hash, hash: x.hash };
  }
  async query(q: AuditQuery): Promise<AuditRow[]> {
    const w: string[] = [], a: unknown[] = [];
    if (q.actor) { a.push(q.actor); w.push(`actor = $${a.length}`); }
    if (q.action) { a.push(`${q.action}%`); w.push(`action LIKE $${a.length}`); }
    if (q.since) { a.push(q.since); w.push(`at >= $${a.length}`); }
    if (q.until) { a.push(q.until); w.push(`at <= $${a.length}`); }
    a.push(q.limit);
    const r = await this.pool.query(`SELECT * FROM audit_log ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY id DESC LIMIT $${a.length}`, a);
    return r.rows.map((x) => this.map(x));
  }
  async verify() {
    const anchor = (await this.pool.query<{ value: string }>("SELECT value FROM app_meta WHERE key = 'audit_anchor'")).rows[0]?.value ?? GENESIS;
    const r = await this.pool.query("SELECT * FROM audit_log ORDER BY id");
    return verifyRows(r.rows.map((x) => this.map(x)), anchor);
  }
  /**
   * Retenção (padrão 1 ano): apaga o início da cadeia e grava como âncora o hash da última linha apagada,
   * para que a verificação continue valendo a partir da primeira linha restante. Retorna quantas apagou.
   */
  async prune(days = 365): Promise<number> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT pg_advisory_xact_lock(7351010)");
      const last = (await c.query<{ id: string; hash: string }>("SELECT id, hash FROM audit_log WHERE at < now() - make_interval(days => $1) ORDER BY id DESC LIMIT 1", [days])).rows[0];
      if (!last) { await c.query("ROLLBACK"); return 0; }
      const del = await c.query("DELETE FROM audit_log WHERE id <= $1", [last.id]);
      await c.query("INSERT INTO app_meta (key, value) VALUES ('audit_anchor', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()", [last.hash]);
      await c.query("COMMIT");
      return del.rowCount ?? 0;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }
}

export class MemoryAuditRepo implements AuditRepo {
  readonly rows: AuditRow[] = [];
  async append(e: AuditEntry): Promise<void> {
    const prev = this.rows.at(-1)?.hash ?? GENESIS;
    const r = norm(e, new Date().toISOString());
    this.rows.push({ id: this.rows.length + 1, ...r, prevHash: prev, hash: auditHash(prev, r) });
  }
  async query(q: AuditQuery): Promise<AuditRow[]> {
    return [...this.rows].reverse().filter((r) => (!q.actor || r.actor === q.actor) && (!q.action || r.action.startsWith(q.action))).slice(0, q.limit);
  }
  async verify() { return verifyRows(this.rows); }
}
