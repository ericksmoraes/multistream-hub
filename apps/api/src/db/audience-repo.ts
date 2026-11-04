import type pg from "pg";
import type { AudienceRepo, Provider } from "../engine/audience.js";

export class PgAudienceRepo implements AudienceRepo {
  constructor(private readonly pool: pg.Pool) {}
  async getCreds() {
    const r = await this.pool.query<{ provider: Provider; creds_enc: string }>("SELECT provider, creds_enc FROM audience_providers");
    return Object.fromEntries(r.rows.map((x) => [x.provider, x.creds_enc])) as Partial<Record<Provider, string>>;
  }
  async setCreds(p: Provider, enc: string | null) {
    if (enc) await this.pool.query("INSERT INTO audience_providers (provider, creds_enc) VALUES ($1,$2) ON CONFLICT (provider) DO UPDATE SET creds_enc = EXCLUDED.creds_enc, updated_at = now()", [p, enc]);
    else await this.pool.query("DELETE FROM audience_providers WHERE provider = $1", [p]);
  }
}
