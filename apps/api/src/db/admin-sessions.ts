import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";

/** Sessões do painel (login provisório com ADMIN_API_TOKEN até a Etapa 6). Só o hash do token vai ao banco. */
export interface AdminSessions {
  create(ip: string | null): Promise<string>;
  valid(token: string): Promise<boolean>;
  destroy(token: string): Promise<void>;
}

export const SESSION_TTL_HOURS = 12;
const hash = (t: string) => createHash("sha256").update(t).digest("base64url");
const newToken = () => randomBytes(32).toString("base64url");

export class PgAdminSessions implements AdminSessions {
  constructor(private readonly pool: pg.Pool) {}
  async create(ip: string | null): Promise<string> {
    const t = newToken();
    await this.pool.query("INSERT INTO admin_sessions (id_hash, expires_at, ip) VALUES ($1, now() + make_interval(hours => $2), $3)", [hash(t), SESSION_TTL_HOURS, ip]);
    return t;
  }
  async valid(token: string): Promise<boolean> {
    if (!token || token.length > 100) return false;
    const r = await this.pool.query("UPDATE admin_sessions SET last_seen_at = now() WHERE id_hash = $1 AND expires_at > now() RETURNING 1", [hash(token)]);
    return (r.rowCount ?? 0) > 0;
  }
  async destroy(token: string): Promise<void> {
    await this.pool.query("DELETE FROM admin_sessions WHERE id_hash = $1", [hash(token)]);
  }
}

export class MemoryAdminSessions implements AdminSessions {
  private m = new Map<string, number>();
  async create(): Promise<string> {
    const t = newToken();
    this.m.set(hash(t), Date.now() + SESSION_TTL_HOURS * 3600_000);
    return t;
  }
  async valid(token: string): Promise<boolean> {
    const exp = this.m.get(hash(token));
    return exp !== undefined && exp > Date.now();
  }
  async destroy(token: string): Promise<void> {
    this.m.delete(hash(token));
  }
}
