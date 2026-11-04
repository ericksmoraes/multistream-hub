import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { log, redact } from "../log.js";
import type { EffectiveMode } from "./ffmpeg-args.js";

export type WorkerState = "stopped" | "starting" | "running" | "backoff";

/** O que o worker precisa para (re)iniciar o FFmpeg. Lido a cada início: muda key/URL sem reiniciar o motor. */
export interface WorkerSpec {
  args: string[];
  secrets: string[];
  mode: EffectiveMode;
}

export interface WorkerOptions {
  id: string;
  name: string;
  ffmpegPath: string;
  getSpec: () => WorkerSpec;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  stableAfterMs?: number;
  stopTimeoutMs?: number;
  /** Chamado quando o FFmpeg termina (o motor reavalia a fonte na hora). */
  onExit?: () => void;
  /** Eventos para o histórico (a mensagem já vem sem a key). */
  onEvent?: (type: "dest_running" | "dest_exited", message: string | null) => void;
}

export interface WorkerSnapshot {
  state: WorkerState;
  pid: number | null;
  mode: EffectiveMode | null;
  startedAt: string | null;
  uptimeSeconds: number;
  restarts: number;
  consecutiveFailures: number;
  nextRetryInMs: number | null;
  fps: number | null;
  bitrateKbps: number | null;
  speed: number | null;
  dropFrames: number;
  dupFrames: number;
  totalBytes: number | null;
  /** Do início do processo atual até o primeiro dado enviado. */
  firstFrameMs: number | null;
  lastError: string | null;
  recentLog: string[];
}

/**
 * Um processo FFmpeg isolado por destino. Se ele cair, só este destino reinicia,
 * com backoff exponencial (1 s, 2 s, 4 s ... até 60 s); 30 s estável zera o contador.
 */
export class DestinationWorker {
  private child: ChildProcess | null = null;
  private wanted = false;
  private state: WorkerState = "stopped";
  private timer: NodeJS.Timeout | null = null;
  private retryAt: number | null = null;
  private startedAt: number | null = null;
  private restarts = 0;
  private intentional = false;
  private failures = 0;
  private mode: EffectiveMode | null = null;
  private secrets: string[] = [];
  private metrics = { fps: null as number | null, bitrateKbps: null as number | null, speed: null as number | null, drop: 0, dup: 0, bytes: null as number | null };
  private firstFrameMs: number | null = null;
  private progressBlock: Record<string, string> = {};
  private lastError: string | null = null;
  private recent: string[] = [];
  private exitWaiters: Array<() => void> = [];
  private readonly base: number;
  private readonly max: number;
  private readonly stableAfter: number;
  private readonly stopTimeout: number;

  constructor(private readonly o: WorkerOptions) {
    this.base = o.backoffBaseMs ?? 1000;
    this.max = o.backoffMaxMs ?? 60000;
    this.stableAfter = o.stableAfterMs ?? 30000;
    this.stopTimeout = o.stopTimeoutMs ?? 5000;
  }

  get id(): string {
    return this.o.id;
  }
  get running(): boolean {
    return this.wanted;
  }
  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  /** Passa a manter o FFmpeg no ar (idempotente). */
  start(): void {
    if (this.wanted) return;
    this.wanted = true;
    this.failures = 0;
    this.spawnNow();
  }

  /** Reinicia agora (ex.: key alterada ou pedido manual), sem backoff. */
  async restart(): Promise<void> {
    if (!this.wanted) return;
    this.clearTimer();
    this.failures = 0;
    if (this.child) { this.intentional = true; await this.killChild(); }
    this.clearTimer();
    this.failures = 0;
    if (this.wanted && !this.child) this.spawnNow();
  }

  /** Para e não reinicia mais. Resolve quando o processo terminou. */
  async stop(): Promise<void> {
    this.wanted = false;
    this.clearTimer();
    if (this.child) await this.killChild();
    this.setState("stopped");
    this.mode = null;
    this.resetMetrics();
  }

  snapshot(): WorkerSnapshot {
    return {
      state: this.state,
      pid: this.pid,
      mode: this.mode,
      startedAt: this.startedAt ? new Date(this.startedAt).toISOString() : null,
      uptimeSeconds: this.startedAt && this.child ? Math.round((Date.now() - this.startedAt) / 1000) : 0,
      restarts: this.restarts,
      consecutiveFailures: this.failures,
      nextRetryInMs: this.retryAt ? Math.max(0, this.retryAt - Date.now()) : null,
      fps: this.metrics.fps,
      bitrateKbps: this.metrics.bitrateKbps,
      speed: this.metrics.speed,
      dropFrames: this.metrics.drop,
      dupFrames: this.metrics.dup,
      totalBytes: this.metrics.bytes,
      firstFrameMs: this.firstFrameMs,
      lastError: this.lastError,
      recentLog: [...this.recent],
    };
  }

  private setState(s: WorkerState): void {
    if (s !== this.state) log("info", "destination state", { destination: this.o.id, name: this.o.name, from: this.state, to: s });
    this.state = s;
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.retryAt = null;
  }

  private resetMetrics(): void {
    this.metrics = { fps: null, bitrateKbps: null, speed: null, drop: 0, dup: 0, bytes: null };
    this.progressBlock = {};
  }

  private spawnNow(): void {
    this.clearTimer();
    this.firstFrameMs = null;
    let spec: WorkerSpec;
    try {
      spec = this.o.getSpec();
    } catch (e) {
      this.lastError = `configuração inválida: ${(e as Error).message}`;
      this.scheduleRetry();
      return;
    }
    this.secrets = spec.secrets;
    this.mode = spec.mode;
    this.resetMetrics();
    this.setState("starting");
    const child = spawn(this.o.ffmpegPath, spec.args, { stdio: ["ignore", "pipe", "pipe"] });
    this.child = child;
    this.startedAt = Date.now();
    log("info", "ffmpeg started", { destination: this.o.id, name: this.o.name, pid: child.pid, mode: spec.mode });

    createInterface({ input: child.stdout! }).on("line", (l) => this.onProgress(l));
    createInterface({ input: child.stderr! }).on("line", (l) => this.onStderr(l));
    child.on("error", (e) => {
      this.lastError = redact(`falha ao executar ffmpeg: ${e.message}`, this.secrets);
    });
    child.on("close", (code, signal) => this.onExit(child, code, signal));
  }

  private onProgress(line: string): void {
    const i = line.indexOf("=");
    if (i < 0) return;
    const k = line.slice(0, i).trim();
    const v = line.slice(i + 1).trim();
    if (k !== "progress") {
      this.progressBlock[k] = v;
      return;
    }
    const b = this.progressBlock;
    this.progressBlock = {};
    const fps = Number(b.fps);
    const br = /^([\d.]+)kbits\/s$/.exec(b.bitrate ?? "");
    const sp = /^([\d.]+)x$/.exec(b.speed ?? "");
    this.metrics = {
      fps: Number.isFinite(fps) ? fps : null,
      bitrateKbps: br ? Math.round(Number(br[1])) : null,
      speed: sp ? Number(sp[1]) : null,
      drop: Number(b.drop_frames) || 0,
      dup: Number(b.dup_frames) || 0,
      bytes: Number.isFinite(Number(b.total_size)) ? Number(b.total_size) : null,
    };
    const outUs = Number(b.out_time_us ?? b.out_time_ms);
    if (this.state === "starting" && Number.isFinite(outUs) && outUs > 0) {
      this.firstFrameMs = this.startedAt ? Date.now() - this.startedAt : null;
      this.setState("running");
      this.o.onEvent?.("dest_running", this.mode);
    }
  }

  private onStderr(line: string): void {
    const clean = redact(line, this.secrets).slice(0, 500);
    if (!clean.trim()) return;
    this.recent.push(clean);
    if (this.recent.length > 20) this.recent.shift();
    this.lastError = clean;
    log("warn", "ffmpeg", { destination: this.o.id, name: this.o.name, line: clean });
  }

  private onExit(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.child !== child) return;
    this.child = null;
    const ranMs = this.startedAt ? Date.now() - this.startedAt : 0;
    this.startedAt = null;
    for (const w of this.exitWaiters.splice(0)) w();
    log("info", "ffmpeg exited", { destination: this.o.id, name: this.o.name, code, signal, ranMs });
    if (this.intentional) { this.intentional = false; return; } // reinício pedido (troca de key, pausa): não conta como queda
    if (!this.wanted) return;
    this.o.onEvent?.("dest_exited", `código ${code ?? signal}${this.lastError ? `: ${this.lastError}` : ""}`);
    this.o.onExit?.();
    this.restarts++;
    if (ranMs >= this.stableAfter) this.failures = 0;
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    const delay = Math.min(this.max, this.base * 2 ** this.failures);
    this.failures++;
    this.resetMetrics();
    this.setState("backoff");
    this.retryAt = Date.now() + delay;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.retryAt = null;
      if (this.wanted && !this.child) this.spawnNow();
    }, delay);
  }

  private killChild(): Promise<void> {
    const child = this.child;
    if (!child) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.exitWaiters.push(resolve);
      child.kill("SIGTERM");
      const t = setTimeout(() => {
        if (this.child === child) child.kill("SIGKILL");
      }, this.stopTimeout);
      t.unref();
    });
  }
}
