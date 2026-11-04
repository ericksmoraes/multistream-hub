import { existsSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { log } from "../log.js";
import { generateIngestKey, hashKey, safeEqual, verifyKey } from "./crypto.js";
import { buildFfmpegArgs, effectiveMode, targetUrl, type EffectiveMode } from "./ffmpeg-args.js";
import type { SourceProbe, SourceState } from "./mediamtx.js";
import { ConflictError, nullHistory, type HistorySink, type Store, type StoredDestination } from "./types.js";
import { MAX_DESTINATIONS, ValidationError, type ValidDestination } from "./validate.js";
import { DestinationWorker, type WorkerSnapshot } from "./worker.js";
import type { DestinationHealth, HealthMonitor } from "./health.js";
import { detectPlatform } from "./platforms.js";

export interface EngineOptions {
  store: Store;
  history?: HistorySink;
  probe: SourceProbe;
  ffmpegPath: string;
  inputUrl: string;          // rtmp://127.0.0.1:1935/live
  ingestPath: string;
  ingestUser: string;
  /** Endereço que o OBS usa (mostrado no painel). */
  publicRtmpUrl?: string;
  liveLockPath: string;
  disarmAfterSeconds: number;
  pollIntervalMs: number;
  workerTuning?: { backoffBaseMs?: number; backoffMaxMs?: number; stableAfterMs?: number };
}

/** Destino como aparece na API: nunca contém a stream key. */
export interface PublicDestination {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  mode: StoredDestination["mode"];
  videoBitrateKbps: number | null;
  hasStreamKey: true;
  flaggedDuplicate: boolean;
  createdAt: string;
  updatedAt: string;
  worker: WorkerSnapshot | null;
  health: DestinationHealth | null;
  /** Plataforma detectada pelo servidor (youtube, twitch, kick...). */
  platform: string | null;
  audienceChannel: string | null;
}

export interface AuthRequest {
  ip?: string;
  user?: string;
  password?: string;
  action?: string;
  path?: string;
  protocol?: string;
}

export const TEST_PATH = "test";
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * Motor de distribuição. Regra central: um destino só transmite quando o motor está
 * ARMADO, o destino está habilitado e a fonte (OBS) está publicando.
 */
export class Engine {
  private armed = false;
  private source: SourceState = { ready: false, tracks: [], readyTime: null, reachable: false };
  private sourceLostAt: number | null = null;
  private workers = new Map<string, DestinationWorker>();
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  private lockHeld = false;
  private liveLockWanted = false;
  private testLockWanted = false;
  private testStopper: ((reason: string) => Promise<void>) | null = null;
  private testPublishToken: string | null = null;
  private testStatus: (() => unknown) | null = null;
  private extra: (() => Record<string, unknown>) | null = null;
  private stopped = false;
  private liveOpen = false;
  private liveSince: string | null = null;
  private readonly history: HistorySink;
  private health: HealthMonitor | null = null;

  constructor(private readonly o: EngineOptions) {
    this.history = o.history ?? nullHistory;
  }

  /** Liga o Link Health Check (Etapa 4). */
  attachHealth(h: HealthMonitor): void {
    this.health = h;
  }

  /** Está transmitindo agora (o envio em curso prova o link; não precisa de sondagem). */
  isRunning(id: string): boolean {
    return this.workers.get(id)?.snapshot().state === "running";
  }

  start(): void {
    this.removeLock(); // lock órfão de uma execução anterior
    const loop = async () => {
      await this.tick();
      if (!this.stopped) this.timer = setTimeout(() => void loop(), this.o.pollIntervalMs);
    };
    void loop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.ticking;
    await Promise.all([...this.workers.values()].map((w) => w.stop()));
    this.workers.clear();
    this.removeLock();
    this.endLive("serviço encerrado");
  }

  /** Um ciclo de reconciliação (serializado: nunca roda dois ao mesmo tempo). Exposto para testes. */
  tick(): Promise<void> {
    const run = async () => {
      try {
        const prevReady = this.source.ready;
        this.source = await this.o.probe();
        if (prevReady !== this.source.ready) {
          log("info", this.source.ready ? "source online" : "source offline", { tracks: this.source.tracks });
          this.history.event({ type: this.source.ready ? "source_online" : "source_offline", message: this.source.tracks.join(", ") || null });
        }
        this.applyDisarmRule();
        if (!this.stopped) await this.reconcile();
      } catch (e) {
        log("error", "engine tick failed", { error: (e as Error).message });
      }
    };
    const next = (this.ticking ?? Promise.resolve()).then(run);
    this.ticking = next;
    void next.then(() => {
      if (this.ticking === next) this.ticking = null;
    });
    return next;
  }

  private applyDisarmRule(): void {
    if (this.source.ready) {
      this.sourceLostAt = null;
      return;
    }
    if (!this.armed) return;
    this.sourceLostAt ??= Date.now();
    if (Date.now() - this.sourceLostAt >= this.o.disarmAfterSeconds * 1000) {
      log("warn", "source absent too long: disarming", { seconds: this.o.disarmAfterSeconds });
      this.armed = false;
      this.sourceLostAt = null;
      this.history.event({ type: "auto_disarmed", message: `sem sinal do OBS por ${this.o.disarmAfterSeconds}s` });
      this.endLive("desarme automático (OBS ausente)");
    }
  }

  private async reconcile(): Promise<void> {
    const live = this.armed && this.source.ready;
    const wanted = new Set(live ? this.o.store.list().filter((d) => d.enabled && !d.flaggedDuplicate).map((d) => d.id) : []);

    for (const [id, w] of this.workers) {
      if (!wanted.has(id)) {
        await w.stop();
        this.workers.delete(id);
      }
    }
    for (const id of wanted) {
      let w = this.workers.get(id);
      if (!w) {
        const d = this.o.store.get(id)!;
        w = new DestinationWorker({
          id,
          name: d.name,
          ffmpegPath: this.o.ffmpegPath,
          getSpec: () => this.specFor(id),
          onExit: () => void this.tick(),
          onEvent: (type, message) => this.history.event({ type, destinationId: id, destinationName: this.o.store.get(id)?.name ?? d.name, message }),
          ...this.o.workerTuning,
        });
        this.workers.set(id, w);
      }
      w.start();
    }
    const on = live && wanted.size > 0;
    this.liveLockWanted = on;
    this.applyLock();
    if (on && !this.liveOpen) {
      this.liveOpen = true;
      this.liveSince = new Date().toISOString();
      this.history.liveStarted([...wanted].map((id) => ({ id, name: this.o.store.get(id)?.name ?? id })));
    }
  }

  private endLive(reason: string): void {
    if (!this.liveOpen) return;
    this.liveOpen = false;
    this.liveSince = null;
    this.history.liveEnded(reason);
  }

  private specFor(id: string): { args: string[]; secrets: string[]; mode: EffectiveMode } {
    const d = this.o.store.get(id);
    if (!d) throw new Error("destino removido");
    const key = this.o.store.streamKey(id);
    const tracks = this.source.tracks;
    const mode = effectiveMode(d.mode, tracks);
    const args = buildFfmpegArgs({
      inputUrl: this.o.inputUrl,
      targetUrl: targetUrl(d.url, key),
      mode,
      hasAudio: tracks.length === 0 || tracks.some((t) => /audio|opus|g711|lpcm|mp3/i.test(t)),
      ...(d.videoBitrateKbps !== undefined ? { videoBitrateKbps: d.videoBitrateKbps } : {}),
    });
    return { args, secrets: [key], mode };
  }

  /** Live Test publicando para fora também protege contra deploy. */
  setTestLock(on: boolean): void {
    this.testLockWanted = on;
    this.applyLock();
  }

  /** O Live Test registra como ser encerrado quando alguém arma o motor. */
  onArmStopTest(fn: ((reason: string) => Promise<void>) | null): void {
    this.testStopper = fn;
  }

  /** Dados extras no status (ex.: público somado). */
  attachExtra(fn: (() => Record<string, unknown>) | null): void {
    this.extra = fn;
  }

  /** Destinos transmitindo agora. */
  runningIds(): string[] {
    return [...this.workers].filter(([, w]) => w.snapshot().state === "running").map(([id]) => id);
  }

  /** Path do MediaMTX com sinal agora (para a miniatura): o OBS ou, num teste, a fonte sintética. */
  previewPath(): string | null {
    if (this.source.ready) return this.o.ingestPath;
    const t = this.testStatus?.() as { source?: string } | null;
    return t?.source === "synthetic" ? TEST_PATH : null;
  }

  /** Andamento do Live Test, incluído no status (SSE). */
  attachTestStatus(fn: (() => unknown) | null): void {
    this.testStatus = fn;
  }

  /** Credencial de uso único para a fonte sintética publicar no path "test". */
  setTestPublishToken(token: string | null): void {
    this.testPublishToken = token;
  }

  get isArmed(): boolean {
    return this.armed;
  }

  // ---------- live.lock: impede deploy durante live ou teste com envio externo (ver msh-activate)
  private applyLock(): void {
    const on = this.liveLockWanted || this.testLockWanted;
    if (on === this.lockHeld) return;
    if (on) {
      try {
        if (!existsSync(dirname(this.o.liveLockPath))) throw new Error("diretório inexistente");
        writeFileSync(this.o.liveLockPath, JSON.stringify({ since: new Date().toISOString(), pid: process.pid }) + "\n", { mode: 0o644 });
        this.lockHeld = true;
        log("info", "live.lock criado", { path: this.o.liveLockPath });
      } catch (e) {
        log("warn", "não foi possível criar live.lock", { path: this.o.liveLockPath, error: (e as Error).message });
      }
    } else {
      this.removeLock();
    }
  }

  private removeLock(): void {
    try {
      rmSync(this.o.liveLockPath, { force: true });
      if (this.lockHeld) log("info", "live.lock removido", { path: this.o.liveLockPath });
    } catch {
      /* ignora */
    }
    this.lockHeld = false;
  }

  // ---------- comandos
  async arm(): Promise<void> {
    if (this.testStopper) await this.testStopper("motor armado");
    this.armed = true;
    this.sourceLostAt = null;
    log("info", "engine armed");
    this.history.event({ type: "armed" });
    await this.tick();
  }

  async disarm(): Promise<void> {
    const was = this.armed;
    this.armed = false;
    log("info", "engine disarmed");
    if (was) this.history.event({ type: "disarmed" });
    await this.tick();
    this.endLive("desarmado pelo operador");
  }

  status() {
    const ingest = this.o.store.getIngest();
    return {
      armed: this.armed,
      live: this.liveLockWanted,
      /** Início da live atual (primeiro destino no ar), até o desarme. */
      liveSince: this.liveSince,
      source: {
        ...this.source,
        disarmInSeconds:
          this.armed && this.sourceLostAt
            ? Math.max(0, Math.ceil(this.o.disarmAfterSeconds - (Date.now() - this.sourceLostAt) / 1000))
            : null,
      },
      ingest: {
        configured: ingest !== null, user: ingest?.user ?? this.o.ingestUser, path: this.o.ingestPath, rotatedAt: ingest?.rotatedAt ?? null,
        ...(this.o.publicRtmpUrl ? { server: this.o.publicRtmpUrl } : {}),
      },
      destinations: this.listDestinations(),
      test: this.testStatus?.() ?? null,
      ...(this.extra?.() ?? {}),
    };
  }

  listDestinations(): PublicDestination[] {
    return this.o.store.list().map((d) => this.toPublic(d));
  }

  private toPublic(d: StoredDestination): PublicDestination {
    return {
      id: d.id,
      name: d.name,
      url: d.url,
      enabled: d.enabled,
      mode: d.mode,
      videoBitrateKbps: d.videoBitrateKbps ?? null,
      hasStreamKey: true,
      flaggedDuplicate: d.flaggedDuplicate,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
      worker: this.workers.get(d.id)?.snapshot() ?? null,
      health: this.health?.effective(d.id) ?? null,
      platform: detectPlatform(d.url)?.id ?? null,
      audienceChannel: d.audienceChannel ?? null,
    };
  }

  async addDestination(v: ValidDestination): Promise<PublicDestination> {
    if (this.o.store.list().length >= MAX_DESTINATIONS) throw new ValidationError("destinations", `limite de ${MAX_DESTINATIONS} destinos`);
    const d = await this.o.store.create(v);
    this.history.event({ type: "dest_created", destinationId: d.id, destinationName: d.name, message: d.url });
    void this.health?.checkOne(d.id);
    await this.tick();
    return this.toPublic(this.o.store.get(d.id)!);
  }

  async updateDestination(id: string, v: ValidDestination): Promise<PublicDestination | undefined> {
    const cur = this.o.store.get(id);
    if (!cur) return undefined;
    if (v.enabled === true && cur.flaggedDuplicate && v.url === undefined && v.streamKey === undefined)
      throw new ConflictError("destino marcado como duplicado: altere a URL ou a stream key antes de habilitar");
    const d = await this.o.store.update(id, v);
    if (!d) return undefined;
    const changed = Object.keys(v).map((k) => (k === "streamKey" ? "stream key" : k)).join(", ");
    this.history.event({ type: "dest_updated", destinationId: id, destinationName: d.name, message: changed });
    if (v.url !== undefined && v.url !== cur.url) {
      this.health?.forget(id);
      void this.health?.checkOne(id);
    }
    const needsRestart = v.url !== undefined || v.streamKey !== undefined || v.mode !== undefined || v.videoBitrateKbps !== undefined;
    const w = this.workers.get(id);
    if (w && needsRestart) await w.restart();
    await this.tick();
    return this.toPublic(this.o.store.get(id)!);
  }

  async removeDestination(id: string): Promise<boolean> {
    const d = this.o.store.get(id);
    const ok = await this.o.store.remove(id);
    if (ok) {
      this.history.event({ type: "dest_removed", destinationId: id, destinationName: d?.name ?? null });
      this.health?.forget(id);
      await this.tick();
    }
    return ok;
  }

  async restartDestination(id: string): Promise<boolean> {
    const w = this.workers.get(id);
    if (!w) return false;
    await w.restart();
    return true;
  }

  /** Gera uma nova key para o OBS. Retorna o texto puro UMA vez; só o hash é gravado. */
  async rotateIngestKey(): Promise<{ user: string; key: string }> {
    const key = generateIngestKey();
    await this.o.store.setIngest({ user: this.o.ingestUser, keyHash: hashKey(key), rotatedAt: new Date().toISOString() });
    log("info", "ingest key rotated");
    this.history.event({ type: "ingest_rotated" });
    return { user: this.o.ingestUser, key };
  }

  /** Decisão de autorização para o MediaMTX (authMethod: http). */
  authorize(r: AuthRequest): boolean {
    const local = LOOPBACK.has(r.ip ?? "");
    switch (r.action) {
      case "publish": {
        if (r.path === TEST_PATH)
          return local && r.user === "msh-test" && !!this.testPublishToken && typeof r.password === "string" && safeEqual(r.password, this.testPublishToken);
        if (r.path !== this.o.ingestPath || r.protocol !== "rtmp") return false;
        const ingest = this.o.store.getIngest();
        if (!ingest || r.user !== ingest.user || typeof r.password !== "string" || r.password.length > 128) return false;
        return verifyKey(r.password, ingest.keyHash);
      }
      case "read":
        return local && (r.path === this.o.ingestPath || r.path === TEST_PATH); // só o próprio motor lê, via loopback
      case "api":
        return local;
      default:
        return false; // playback, metrics, pprof e qualquer ação nova
    }
  }
}
