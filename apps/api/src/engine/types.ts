import type { Mode, ValidDestination } from "./validate.js";

/** Destino como fica gravado (a key só cifrada). */
export interface StoredDestination {
  id: string;
  name: string;
  url: string;
  streamKeyEnc: string;
  keyFingerprint: string;
  flaggedDuplicate: boolean;
  enabled: boolean;
  mode: Mode;
  videoBitrateKbps?: number;
  /** Canal na plataforma para a contagem de público (YouTube: ID UC...; Twitch: login; Kick: slug). */
  audienceChannel?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoredIngest {
  user: string;
  keyHash: string;
  rotatedAt: string;
}

/**
 * Armazenamento do motor. Leituras são síncronas (cache em memória: o motor é o único escritor);
 * escritas são assíncronas e só atualizam o cache depois de gravadas.
 */
export interface Store {
  getIngest(): StoredIngest | null;
  setIngest(ingest: StoredIngest): Promise<void>;
  list(): StoredDestination[];
  get(id: string): StoredDestination | undefined;
  streamKey(id: string): string;
  create(v: ValidDestination): Promise<StoredDestination>;
  update(id: string, v: ValidDestination): Promise<StoredDestination | undefined>;
  remove(id: string): Promise<boolean>;
}

export class DuplicateError extends Error {
  constructor() {
    super("Já existe um destino com a mesma URL e a mesma stream key.");
  }
}

export class ConflictError extends Error {}

/** Eventos do motor gravados no histórico. Nunca contêm stream keys. */
export type EngineEventType =
  | "armed" | "disarmed" | "auto_disarmed"
  | "source_online" | "source_offline"
  | "live_started" | "live_ended"
  | "dest_started" | "dest_running" | "dest_exited"
  | "dest_created" | "dest_updated" | "dest_removed" | "ingest_rotated"
  | "link_status" | "test_started" | "test_finished" | "paused" | "resumed" | "clip_created" | "post_published" | "post_failed";

export interface EngineEvent {
  type: EngineEventType;
  destinationId?: string | null;
  destinationName?: string | null;
  message?: string | null;
}

export interface LiveSessionDestination {
  id: string;
  name: string;
}

/** Histórico: eventos e sessões de live. Falhas aqui nunca derrubam a transmissão. */
export interface HistorySink {
  event(e: EngineEvent): void;
  liveStarted(destinations: LiveSessionDestination[]): void;
  liveEnded(reason: string): void;
}

export const nullHistory: HistorySink = { event() {}, liveStarted() {}, liveEnded() {} };
