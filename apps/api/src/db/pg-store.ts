import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { SecretBox } from "../engine/crypto.js";
import { DuplicateError, type Store, type StoredDestination, type StoredIngest } from "../engine/types.js";
import type { Mode, ValidDestination } from "../engine/validate.js";

interface Row {
  id: string; name: string; url: string; stream_key_enc: string; key_fingerprint: string;
  flagged_duplicate: boolean; enabled: boolean; mode: Mode; video_bitrate_kbps: number | null; audience_channel: string | null;
  created_at: Date; updated_at: Date;
}

const toDest = (r: Row): StoredDestination => ({
  id: r.id, name: r.name, url: r.url, streamKeyEnc: r.stream_key_enc, keyFingerprint: r.key_fingerprint,
  flaggedDuplicate: r.flagged_duplicate, enabled: r.enabled, mode: r.mode,
  ...(r.video_bitrate_kbps !== null ? { videoBitrateKbps: r.video_bitrate_kbps } : {}),
  ...(r.audience_channel ? { audienceChannel: r.audience_channel } : {}),
  createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
});

const isUniqueViolation = (e: unknown) => (e as { code?: string }).code === "23505";

/** Store no PostgreSQL com cache em memória (o motor é o único escritor). */
export class PgStore implements Store {
  private dests = new Map<string, StoredDestination>();
  private ingest: StoredIngest | null = null;

  constructor(private readonly pool: pg.Pool, private readonly box: SecretBox) {}

  /** Carrega tudo e confere que a chave de criptografia abre as keys gravadas (falha cedo). */
  async load(): Promise<this> {
    const rows = (await this.pool.query<Row>("SELECT * FROM destinations ORDER BY created_at, id")).rows;
    this.dests = new Map(rows.map((r) => [r.id, toDest(r)]));
    for (const d of this.dests.values()) this.box.decrypt(d.streamKeyEnc);
    const i = (await this.pool.query<{ username: string; key_hash: string; rotated_at: Date }>("SELECT * FROM ingest WHERE id = 1")).rows[0];
    this.ingest = i ? { user: i.username, keyHash: i.key_hash, rotatedAt: i.rotated_at.toISOString() } : null;
    return this;
  }

  getIngest(): StoredIngest | null {
    return this.ingest;
  }
  async setIngest(v: StoredIngest): Promise<void> {
    await this.pool.query(
      `INSERT INTO ingest (id, username, key_hash, rotated_at) VALUES (1, $1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET username = EXCLUDED.username, key_hash = EXCLUDED.key_hash, rotated_at = EXCLUDED.rotated_at`,
      [v.user, v.keyHash, v.rotatedAt],
    );
    this.ingest = { ...v };
  }

  list(): StoredDestination[] {
    return [...this.dests.values()].map((d) => ({ ...d }));
  }
  get(id: string): StoredDestination | undefined {
    const d = this.dests.get(id);
    return d ? { ...d } : undefined;
  }
  streamKey(id: string): string {
    const d = this.dests.get(id);
    if (!d) throw new Error("destino inexistente");
    return this.box.decrypt(d.streamKeyEnc);
  }

  private assertUnique(fp: string, exceptId?: string): void {
    for (const d of this.dests.values()) if (d.keyFingerprint === fp && d.id !== exceptId && !d.flaggedDuplicate) throw new DuplicateError();
  }

  async create(v: ValidDestination): Promise<StoredDestination> {
    if (!v.name || !v.url || !v.streamKey) throw new Error("campos obrigatórios ausentes");
    const fp = this.box.fingerprint(v.url, v.streamKey);
    this.assertUnique(fp);
    try {
      const r = await this.pool.query<Row>(
        `INSERT INTO destinations (id, name, url, stream_key_enc, key_fingerprint, enabled, mode, video_bitrate_kbps, audience_channel)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [randomUUID(), v.name, v.url, this.box.encrypt(v.streamKey), fp, v.enabled ?? true, v.mode ?? "auto", v.videoBitrateKbps ?? null, v.audienceChannel ?? null],
      );
      const d = toDest(r.rows[0]!);
      this.dests.set(d.id, d);
      return { ...d };
    } catch (e) {
      if (isUniqueViolation(e)) throw new DuplicateError();
      throw e;
    }
  }

  async update(id: string, v: ValidDestination): Promise<StoredDestination | undefined> {
    const cur = this.dests.get(id);
    if (!cur) return undefined;
    const next: StoredDestination = { ...cur };
    if (v.url !== undefined || v.streamKey !== undefined) {
      next.url = v.url ?? cur.url;
      const key = v.streamKey ?? this.box.decrypt(cur.streamKeyEnc);
      next.keyFingerprint = this.box.fingerprint(next.url, key);
      this.assertUnique(next.keyFingerprint, id);
      next.flaggedDuplicate = false;
      if (v.streamKey !== undefined) next.streamKeyEnc = this.box.encrypt(v.streamKey);
    }
    if (v.name !== undefined) next.name = v.name;
    if (v.enabled !== undefined) next.enabled = v.enabled;
    if (v.mode !== undefined) next.mode = v.mode;
    if (v.videoBitrateKbps !== undefined) next.videoBitrateKbps = v.videoBitrateKbps;
    if (v.audienceChannel !== undefined) { if (v.audienceChannel) next.audienceChannel = v.audienceChannel; else delete next.audienceChannel; }
    try {
      const r = await this.pool.query<Row>(
        `UPDATE destinations SET name=$2, url=$3, stream_key_enc=$4, key_fingerprint=$5, flagged_duplicate=$6,
           enabled=$7, mode=$8, video_bitrate_kbps=$9, audience_channel=$10, updated_at=now() WHERE id=$1 RETURNING *`,
        [id, next.name, next.url, next.streamKeyEnc, next.keyFingerprint, next.flaggedDuplicate, next.enabled, next.mode, next.videoBitrateKbps ?? null, next.audienceChannel ?? null],
      );
      if (!r.rowCount) return undefined;
      const d = toDest(r.rows[0]!);
      this.dests.set(id, d);
      return { ...d };
    } catch (e) {
      if (isUniqueViolation(e)) throw new DuplicateError();
      throw e;
    }
  }

  async remove(id: string): Promise<boolean> {
    const r = await this.pool.query("DELETE FROM destinations WHERE id = $1", [id]);
    this.dests.delete(id);
    return (r.rowCount ?? 0) > 0;
  }
}
