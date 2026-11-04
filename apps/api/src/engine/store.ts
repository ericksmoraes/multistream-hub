import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SecretBox } from "./crypto.js";
import type { Mode, ValidDestination } from "./validate.js";

/** Destino como fica gravado em disco (a key só criptografada). */
export interface StoredDestination {
  id: string;
  name: string;
  url: string;
  streamKeyEnc: string;
  enabled: boolean;
  mode: Mode;
  videoBitrateKbps?: number;
  createdAt: string;
  updatedAt: string;
}

export interface StoredIngest {
  user: string;
  keyHash: string;
  rotatedAt: string;
}

interface StoreFile {
  version: 1;
  ingest: StoredIngest | null;
  destinations: StoredDestination[];
}

/** Persistência em arquivo JSON 0600 com escrita atômica. Substituído pelo PostgreSQL na Etapa 3. */
export class EngineStore {
  private data: StoreFile;
  readonly file: string;

  constructor(dir: string, private readonly box: SecretBox) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = join(dir, "engine.json");
    this.data = existsSync(this.file)
      ? (JSON.parse(readFileSync(this.file, "utf8")) as StoreFile)
      : { version: 1, ingest: null, destinations: [] };
    if (this.data.version !== 1) throw new Error(`versão de store desconhecida: ${String(this.data.version)}`);
    // Falha cedo se a chave de criptografia não abre os segredos gravados.
    for (const d of this.data.destinations) this.box.decrypt(d.streamKeyEnc);
  }

  private save(): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.file);
  }

  getIngest(): StoredIngest | null {
    return this.data.ingest;
  }
  setIngest(ingest: StoredIngest): void {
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
  /** Stream key em texto puro, só para montar a URL do FFmpeg. */
  streamKey(id: string): string {
    const d = this.data.destinations.find((x) => x.id === id);
    if (!d) throw new Error("destino inexistente");
    return this.box.decrypt(d.streamKeyEnc);
  }

  create(v: ValidDestination): StoredDestination {
    if (!v.name || !v.url || !v.streamKey) throw new Error("campos obrigatórios ausentes");
    const now = new Date().toISOString();
    const d: StoredDestination = {
      id: randomUUID(),
      name: v.name,
      url: v.url,
      streamKeyEnc: this.box.encrypt(v.streamKey),
      enabled: v.enabled ?? true,
      mode: v.mode ?? "auto",
      ...(v.videoBitrateKbps !== undefined ? { videoBitrateKbps: v.videoBitrateKbps } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.data.destinations.push(d);
    this.save();
    return { ...d };
  }

  update(id: string, v: ValidDestination): StoredDestination | undefined {
    const d = this.data.destinations.find((x) => x.id === id);
    if (!d) return undefined;
    if (v.name !== undefined) d.name = v.name;
    if (v.url !== undefined) d.url = v.url;
    if (v.streamKey !== undefined) d.streamKeyEnc = this.box.encrypt(v.streamKey);
    if (v.enabled !== undefined) d.enabled = v.enabled;
    if (v.mode !== undefined) d.mode = v.mode;
    if (v.videoBitrateKbps !== undefined) d.videoBitrateKbps = v.videoBitrateKbps;
    d.updatedAt = new Date().toISOString();
    this.save();
    return { ...d };
  }

  remove(id: string): boolean {
    const before = this.data.destinations.length;
    this.data.destinations = this.data.destinations.filter((x) => x.id !== id);
    if (this.data.destinations.length === before) return false;
    this.save();
    return true;
  }
}
