import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";

/**
 * Sessões do painel. Só o SHA-256 do token vai ao banco. Expiram por inatividade (padrão 30 min)
 * e por tempo absoluto (padrão 12 h). O id público de uma sessão são os 16 primeiros caracteres do hash.
 */
export interface SessionInfo {
  id: string;
  userId: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  ip: string | null;
  userAgent: string | null;
}
export interface SessionCheck { userId: string; sessionId: string }

export interface AdminSessions {
  create(userId: string, ip: string | null, userAgent: string | null): Promise<string>;
  validate(token: string): Promise<SessionCheck | null>;
  destroy(token: string): Promise<void>;
  destroyById(sessionId: string): Promise<boolean>;
  destroyUser(userId: string, exceptSessionId?: string): Promise<number>;
  list(): Promise<SessionInfo[]>;
}

export const SESSION_LIMITS = {
  idleMinutes: Number(process.env.SESSION_IDLE_MINUTES) || 30,
  maxHours: Number(process.env.SESSION_MAX_HOURS) || 12,
};
const hash = (t: string) => createHash("sha256").update(t).digest("base64url");
const newToken = () => randomBytes(32).toString("base64url");
const sid = (h: string) => h.slice(0, 16);

export class PgAdminSessions implements AdminSessions {
  constructor(private readonly pool: pg.Pool) {}
  async create(userId: string, ip: string | null, ua: string | null) {
    const t = newToken();
    await this.pool.query(
      "INSERT INTO admin_sessions (id_hash, user_id, expires_at, ip, user_agent) VALUES ($1, $2, now() + make_interval(hours => $3), $4, $5)",
      [hash(t), userId, SESSION_LIMITS.maxHours, ip, ua?.slice(0, 200) ?? null]);
    return t;
  }
  async validate(token: string) {
    if (!token || token.length > 100) return null;
    const h = hash(token);
    const r = await this.pool.query<{ user_id: string }>(
      `UPDATE admin_sessions SET last_seen_at = now()
        WHERE id_hash = $1 AND expires_at > now() AND last_seen_at > now() - make_interval(mins => $2) AND user_id IS NOT NULL
        RETURNING user_id`, [h, SESSION_LIMITS.idleMinutes]);
    return r.rows[0] ? { userId: r.rows[0].user_id, sessionId: sid(h) } : null;
  }
  async destroy(token: string) { await this.pool.query("DELETE FROM admin_sessions WHERE id_hash = $1", [hash(token)]); }
  async destroyById(id: string) {
    if (!/^[A-Za-z0-9_-]{16}$/.test(id)) return false;
    return ((await this.pool.query("DELETE FROM admin_sessions WHERE left(id_hash, 16) = $1", [id])).rowCount ?? 0) > 0;
  }
  async destroyUser(userId: string, except?: string) {
    return (await this.pool.query("DELETE FROM admin_sessions WHERE user_id = $1 AND ($2::text IS NULL OR left(id_hash, 16) <> $2)", [userId, except ?? null])).rowCount ?? 0;
  }
  async list() {
    await this.pool.query("DELETE FROM admin_sessions WHERE expires_at < now() OR last_seen_at < now() - make_interval(mins => $1)", [SESSION_LIMITS.idleMinutes]);
    const r = await this.pool.query<{ id_hash: string; user_id: string; created_at: Date; last_seen_at: Date; expires_at: Date; ip: string | null; user_agent: string | null }>(
      "SELECT * FROM admin_sessions WHERE user_id IS NOT NULL ORDER BY last_seen_at DESC");
    return r.rows.map((x) => ({ id: sid(x.id_hash), userId: x.user_id, createdAt: x.created_at.toISOString(), lastSeenAt: x.last_seen_at.toISOString(),
      expiresAt: x.expires_at.toISOString(), ip: x.ip, userAgent: x.user_agent }));
  }
}

export class MemoryAdminSessions implements AdminSessions {
  private m = new Map<string, SessionInfo>();
  /** Para testes: desloca o relógio de uma sessão. */
  age(token: string, ms: number) {
    const s = this.m.get(hash(token));
    if (s) { s.lastSeenAt = new Date(Date.parse(s.lastSeenAt) - ms).toISOString(); s.expiresAt = new Date(Date.parse(s.expiresAt) - ms).toISOString(); }
  }
  async create(userId: string, ip: string | null, ua: string | null) {
    const t = newToken();
    const h = hash(t);
    const now = Date.now();
    this.m.set(h, { id: sid(h), userId, ip, userAgent: ua, createdAt: new Date(now).toISOString(), lastSeenAt: new Date(now).toISOString(),
      expiresAt: new Date(now + SESSION_LIMITS.maxHours * 3600_000).toISOString() });
    return t;
  }
  async validate(token: string) {
    const h = hash(token);
    const s = this.m.get(h);
    if (!s) return null;
    if (Date.parse(s.expiresAt) <= Date.now() || Date.parse(s.lastSeenAt) < Date.now() - SESSION_LIMITS.idleMinutes * 60_000) {
      this.m.delete(h);
      return null;
    }
    s.lastSeenAt = new Date().toISOString();
    return { userId: s.userId, sessionId: s.id };
  }
  async destroy(token: string) { this.m.delete(hash(token)); }
  async destroyById(id: string) {
    for (const [h, s] of this.m) if (s.id === id) { this.m.delete(h); return true; }
    return false;
  }
  async destroyUser(userId: string, except?: string) {
    let n = 0;
    for (const [h, s] of this.m) if (s.userId === userId && s.id !== except) { this.m.delete(h); n++; }
    return n;
  }
  async list() { return [...this.m.values()]; }
}
