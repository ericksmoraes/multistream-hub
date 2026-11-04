import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, statfsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { log } from "../log.js";

/**
 * Gravação contínua da live para os cortes: copia o sinal do OBS (sem recodificar) em blocos de 10 s.
 * Cada vez que a gravação (re)começa abre uma "parte" com o horário de início; os blocos têm tempo relativo a ela.
 */
export interface Segment { file: string; start: number; end: number }
export interface Part { id: string; dir: string; startedAt: number }

export class Recorder {
  private proc: ChildProcess | null = null;
  private part: Part | null = null;
  private wanted = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly o: {
    ffmpegPath: string; inputUrl: string; dir: string; segmentSeconds?: number;
    retentionHours?: number; maxGb?: number; minFreeGb?: number; sourceReady: () => boolean;
  }) {
    mkdirSync(o.dir, { recursive: true, mode: 0o700 });
  }

  get current(): Part | null { return this.part; }
  get recording(): boolean { return !!this.proc && this.proc.exitCode === null; }

  start(): void {
    if (this.wanted) return;
    this.wanted = true;
    this.prune();
    const loop = () => {
      if (!this.wanted) return;
      if (!this.recording && this.o.sourceReady()) this.spawnPart();
      this.timer = setTimeout(loop, 3000);
    };
    loop();
  }

  async stop(): Promise<void> {
    this.wanted = false;
    if (this.timer) clearTimeout(this.timer);
    const p = this.proc;
    this.proc = null;
    if (p && p.exitCode === null) {
      p.kill("SIGINT"); // fecha o último bloco corretamente
      await new Promise((r) => { p.once("close", r); setTimeout(r, 4000).unref(); });
    }
    this.prune();
  }

  private freeGb(): number {
    try { const s = statfsSync(this.o.dir); return (s.bavail * s.bsize) / 1024 ** 3; } catch { return Infinity; }
  }

  private spawnPart(): void {
    if (this.freeGb() < (this.o.minFreeGb ?? 5)) {
      log("warn", "gravação não iniciada: pouco espaço em disco", { freeGb: Math.round(this.freeGb()) });
      return;
    }
    const startedAt = Date.now();
    const id = new Date(startedAt).toISOString().replace(/[:.]/g, "-");
    const dir = join(this.o.dir, id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "meta.json"), JSON.stringify({ startedAt }));
    this.part = { id, dir, startedAt };
    const seg = this.o.segmentSeconds ?? 10;
    this.proc = spawn(this.o.ffmpegPath, [
      "-hide_banner", "-nostdin", "-loglevel", "error", "-rw_timeout", "10000000", "-i", this.o.inputUrl,
      "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy",
      "-f", "segment", "-segment_time", String(seg), "-reset_timestamps", "1", "-segment_format", "mpegts",
      "-segment_list", join(dir, "list.csv"), "-segment_list_type", "csv", "-segment_list_flags", "+live",
      join(dir, "seg-%06d.ts"),
    ], { stdio: ["ignore", "ignore", "pipe"] });
    this.proc.stderr!.on("data", () => undefined);
    this.proc.on("close", () => { this.proc = null; });
    log("info", "gravação iniciada", { part: id });
  }

  /** Blocos já fechados de uma parte (tempos relativos ao início da parte, em segundos). */
  static segments(dir: string): Segment[] {
    const f = join(dir, "list.csv");
    if (!existsSync(f)) return [];
    return readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => {
      const [file, start, end] = l.split(",");
      return { file: join(dir, file!), start: Number(start), end: Number(end) };
    }).filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end));
  }

  static meta(dir: string): { startedAt: number } {
    return JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")) as { startedAt: number };
  }

  parts(): Part[] {
    if (!existsSync(this.o.dir)) return [];
    return readdirSync(this.o.dir).map((id) => {
      const dir = join(this.o.dir, id);
      try { return { id, dir, startedAt: Recorder.meta(dir).startedAt }; } catch { return null; }
    }).filter((p): p is Part => !!p).sort((a, b) => a.startedAt - b.startedAt);
  }

  /** Apaga gravações antigas (retenção) e, se passar do limite de espaço, as mais antigas primeiro. */
  prune(): void {
    const keepMs = (this.o.retentionHours ?? 24) * 3600_000;
    const maxBytes = (this.o.maxGb ?? 20) * 1024 ** 3;
    const parts = this.parts().filter((p) => p.id !== this.part?.id || !this.recording);
    for (const p of parts) if (Date.now() - p.startedAt > keepMs) rmSync(p.dir, { recursive: true, force: true });
    const sized = this.parts().map((p) => ({ p, bytes: readdirSync(p.dir).reduce((a, f) => a + statSync(join(p.dir, f)).size, 0) }));
    let total = sized.reduce((a, x) => a + x.bytes, 0);
    for (const x of sized) {
      if (total <= maxBytes) break;
      if (x.p.id === this.part?.id && this.recording) continue;
      rmSync(x.p.dir, { recursive: true, force: true });
      total -= x.bytes;
    }
  }
}
