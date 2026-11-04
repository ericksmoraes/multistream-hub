import type pg from "pg";
import type { Clip, ClipRepo } from "../engine/clips.js";
import type { SettingsRepo } from "../engine/settings.js";
import type { Account, Post, SocialRepo } from "../engine/social.js";

/** Repositórios da 1.2 (configurações, cortes e publicação). Segredos já chegam cifrados. */
export class PgSettingsRepo implements SettingsRepo {
  constructor(private readonly pool: pg.Pool) {}
  async get(k: string) { return (await this.pool.query<{ value: unknown }>("SELECT value FROM app_settings WHERE key = $1", [k])).rows[0]?.value ?? null; }
  async set(k: string, v: unknown) {
    await this.pool.query("INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()", [k, JSON.stringify(v)]);
  }
}
export class PgClipRepo implements ClipRepo {
  constructor(private readonly pool: pg.Pool) {}
  async save(c: Clip) {
    await this.pool.query("INSERT INTO clips (id, created_at, status, data) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, data = EXCLUDED.data", [c.id, c.createdAt, c.status, JSON.stringify(c)]);
  }
  async list(limit: number) { return (await this.pool.query<{ data: Clip }>("SELECT data FROM clips ORDER BY created_at DESC LIMIT $1", [limit])).rows.map((r) => r.data); }
  async get(id: string) { return (await this.pool.query<{ data: Clip }>("SELECT data FROM clips WHERE id = $1", [id])).rows[0]?.data ?? null; }
  async remove(id: string) { await this.pool.query("DELETE FROM clips WHERE id = $1", [id]); }
}
export class PgSocialRepo implements SocialRepo {
  constructor(private readonly pool: pg.Pool) {}
  async accounts() { return (await this.pool.query<{ data: Account }>("SELECT data FROM social_accounts")).rows.map((r) => r.data); }
  async saveAccount(a: Account) {
    await this.pool.query("INSERT INTO social_accounts (network, data) VALUES ($1,$2) ON CONFLICT (network) DO UPDATE SET data = EXCLUDED.data, updated_at = now()", [a.network, JSON.stringify(a)]);
  }
  async posts(limit: number) { return (await this.pool.query<{ data: Post }>("SELECT data FROM social_posts ORDER BY created_at DESC LIMIT $1", [limit])).rows.map((r) => r.data); }
  async getPost(id: string) { return (await this.pool.query<{ data: Post }>("SELECT data FROM social_posts WHERE id = $1", [id])).rows[0]?.data ?? null; }
  async savePost(p: Post) {
    await this.pool.query("INSERT INTO social_posts (id, clip_id, network, status, created_at, data) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, data = EXCLUDED.data",
      [p.id, p.clipId, p.network, p.status, p.createdAt, JSON.stringify(p)]);
  }
}
