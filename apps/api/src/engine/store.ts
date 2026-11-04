import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SecretBox } from "./crypto.js";
import { DuplicateError, type Store, type StoredDestination, type StoredIngest } from "./types.js";
import type { ValidDestination } from "./validate.js";

export type { StoredDestination, StoredIngest } from "./types.js";

interface StoreFile {
  version: 1;
  ingest: StoredIngest | null;
  destinations: Array<Omit<StoredDestination, "keyFingerprint" | "flaggedDuplicate"> & Partial<StoredDestination>>;
}

/** Lê o engine.json da Etapa 2 (para importar no PostgreSQL). Não altera o arquivo. */
export function readLegacyFile(dir: string): StoreFile | null {
  const f = join(dir, "engine.json");
  if (!existsSync(f)) return null;
  const data = JSON.parse(readFileSync(f, "utf8")) as StoreFile;
  if (data.version !== 1) throw new Error(`versão de engine.json desconhecida: ${String(data.version)}`);
  return data;
}

/** Store em arquivo JSON 0600 (Etapa 2). Mantido para testes e desenvolvimento sem banco. */
export class EngineStore implements Store {
  private data: { version: 1; ingest: StoredIngest | null; destinations: StoredDestination[] };
  readonly file: string;

  constructor(dir: string, private readonly box: SecretBox) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = join(dir, "engine.json");
    const raw = readLegacyFile(dir) ?? { version: 1 as const, ingest: null, destinations: [] };
    this.data = {
      version: 1,
      ingest: raw.ingest,
      destinations: raw.destinations.map((d) => {
        const key = this.box.decrypt(d.streamKeyEnc); // falha cedo se a chave de criptografia mudou
        return { ...d, keyFingerprint: d.keyFingerprint ?? this.box.fingerprint(d.url, key), flaggedDuplicate: d.flaggedDuplicate ?? false };
      }),
    };
  }

  private save(): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.file);
  }

  private assertUnique(fp: string, exceptId?: string): void {
    if (this.data.destinations.some((d) => d.keyFingerprint === fp && d.id !== exceptId && !d.flaggedDuplicate)) throw new DuplicateError();
  }

  getIngest(): StoredIngest | null {
    return this.data.ingest;
  }
  async setIngest(ingest: StoredIngest): Promise<void> {
    this.data.ingest = ingest;
    this.save();
  }
  list(): StoredDestination[] {
    return this.data.destinations.map((d) => ({ ...d }));
  }
  get(id: string): StoredDestination | undefined {
    const d = this.data.destinations.find((x) => x.id === id);
    return d ? { ...d } : undefined;
  }
  streamKey(id: string): string {
    const d = this.data.destinations.find((x) => x.id === id);
    if (!d) throw new Error("destino inexistente");
    return this.box.decrypt(d.streamKeyEnc);
  }

  async create(v: ValidDestination): Promise<StoredDestination> {
    if (!v.name || !v.url || !v.streamKey) throw new Error("campos obrigatórios ausentes");
    const fp = this.box.fingerprint(v.url, v.streamKey);
    this.assertUnique(fp);
    const now = new Date().toISOString();
    const d: StoredDestination = {
      id: randomUUID(), name: v.name, url: v.url, streamKeyEnc: this.box.encrypt(v.streamKey),
      keyFingerprint: fp, flaggedDuplicate: false, enabled: v.enabled ?? true, mode: v.mode ?? "auto",
      ...(v.videoBitrateKbps !== undefined ? { videoBitrateKbps: v.videoBitrateKbps } : {}),
      ...(v.audienceChannel ? { audienceChannel: v.audienceChannel } : {}),
      createdAt: now, updatedAt: now,
    };
    this.data.destinations.push(d);
    this.save();
    return { ...d };
  }

  async update(id: string, v: ValidDestination): Promise<StoredDestination | undefined> {
    const d = this.data.destinations.find((x) => x.id === id);
    if (!d) return undefined;
    if (v.url !== undefined || v.streamKey !== undefined) {
      const url = v.url ?? d.url;
      const key = v.streamKey ?? this.box.decrypt(d.streamKeyEnc);
      const fp = this.box.fingerprint(url, key);
      this.assertUnique(fp, id);
      d.url = url;
      d.keyFingerprint = fp;
      d.flaggedDuplicate = false;
      if (v.streamKey !== undefined) d.streamKeyEnc = this.box.encrypt(v.streamKey);
    }
    if (v.name !== undefined) d.name = v.name;
    if (v.enabled !== undefined) d.enabled = v.enabled;
    if (v.mode !== undefined) d.mode = v.mode;
    if (v.videoBitrateKbps !== undefined) d.videoBitrateKbps = v.videoBitrateKbps;
    if (v.audienceChannel !== undefined) { if (v.audienceChannel) d.audienceChannel = v.audienceChannel; else delete d.audienceChannel; }
    d.updatedAt = new Date().toISOString();
    this.save();
    return { ...d };
  }

  async remove(id: string): Promise<boolean> {
    const before = this.data.destinations.length;
    this.data.destinations = this.data.destinations.filter((x) => x.id !== id);
    if (this.data.destinations.length === before) return false;
    this.save();
    return true;
  }
}
