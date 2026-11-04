import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { Role, User, UserPatch, UserRepo } from "../auth/types.js";

interface Row {
  id: string; username: string; password_hash: string; role: Role; totp_secret_enc: string | null; totp_pending_enc: string | null;
  totp_last_step: string | null; disabled: boolean; failed_logins: number; locked_until: Date | null; password_changed_at: Date;
  last_login_at: Date | null; created_at: Date;
}
const toUser = (r: Row): User => ({
  id: r.id, username: r.username, passwordHash: r.password_hash, role: r.role, totpSecretEnc: r.totp_secret_enc,
  totpPendingEnc: r.totp_pending_enc, totpLastStep: r.totp_last_step === null ? null : Number(r.totp_last_step),
  disabled: r.disabled, failedLogins: r.failed_logins, lockedUntil: r.locked_until?.toISOString() ?? null,
  passwordChangedAt: r.password_changed_at.toISOString(), lastLoginAt: r.last_login_at?.toISOString() ?? null,
  createdAt: r.created_at.toISOString(),
});
const COL: Record<keyof UserPatch, string> = {
  passwordHash: "password_hash", role: "role", totpSecretEnc: "totp_secret_enc", totpPendingEnc: "totp_pending_enc",
  totpLastStep: "totp_last_step", disabled: "disabled", failedLogins: "failed_logins", lockedUntil: "locked_until",
  passwordChangedAt: "password_changed_at", lastLoginAt: "last_login_at",
};

export class PgUserRepo implements UserRepo {
  constructor(private readonly pool: pg.Pool) {}
  async count() { return Number((await this.pool.query<{ n: string }>("SELECT count(*) AS n FROM users")).rows[0]!.n); }
  async list() { return (await this.pool.query<Row>("SELECT * FROM users ORDER BY username")).rows.map(toUser); }
  async byId(id: string) { return (await this.pool.query<Row>("SELECT * FROM users WHERE id = $1", [id])).rows.map(toUser)[0] ?? null; }
  async byName(u: string) { return (await this.pool.query<Row>("SELECT * FROM users WHERE username = $1", [u.toLowerCase()])).rows.map(toUser)[0] ?? null; }
  async create(u: { username: string; passwordHash: string; role: Role }) {
    const r = await this.pool.query<Row>("INSERT INTO users (id, username, password_hash, role) VALUES ($1,$2,$3,$4) RETURNING *",
      [randomUUID(), u.username.toLowerCase(), u.passwordHash, u.role]);
    return toUser(r.rows[0]!);
  }
  async update(id: string, patch: UserPatch) {
    const keys = Object.keys(patch) as Array<keyof UserPatch>;
    if (!keys.length) return this.byId(id);
    const sets = keys.map((k, i) => `${COL[k]} = $${i + 2}`);
    const r = await this.pool.query<Row>(`UPDATE users SET ${sets.join(", ")}, updated_at = now() WHERE id = $1 RETURNING *`, [id, ...keys.map((k) => patch[k])]);
    return r.rows.map(toUser)[0] ?? null;
  }
  async remove(id: string) { return ((await this.pool.query("DELETE FROM users WHERE id = $1", [id])).rowCount ?? 0) > 0; }
}

export class MemoryUserRepo implements UserRepo {
  private m = new Map<string, User>();
  async count() { return this.m.size; }
  async list() { return [...this.m.values()].sort((a, b) => a.username.localeCompare(b.username)); }
  async byId(id: string) { return this.m.get(id) ?? null; }
  async byName(u: string) { return [...this.m.values()].find((x) => x.username === u.toLowerCase()) ?? null; }
  async create(u: { username: string; passwordHash: string; role: Role }) {
    if (await this.byName(u.username)) throw Object.assign(new Error("duplicate"), { code: "23505" });
    const now = new Date().toISOString();
    const user: User = { id: randomUUID(), username: u.username.toLowerCase(), passwordHash: u.passwordHash, role: u.role,
      totpSecretEnc: null, totpPendingEnc: null, totpLastStep: null, disabled: false, failedLogins: 0, lockedUntil: null,
      passwordChangedAt: now, lastLoginAt: null, createdAt: now };
    this.m.set(user.id, user);
    return { ...user };
  }
  async update(id: string, patch: UserPatch) {
    const u = this.m.get(id);
    if (!u) return null;
    Object.assign(u, patch);
    return { ...u };
  }
  async remove(id: string) { return this.m.delete(id); }
}
