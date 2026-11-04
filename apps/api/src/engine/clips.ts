import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { log } from "../log.js";
import { decideMoments, shiftSrt, transcribe, type MomentDecision } from "./ai.js";
import { audioWav, concatFor, findPeaks, frameAt, loudnessPerSecond, renderClip } from "./media.js";
import { Recorder, type Part } from "./recorder.js";
import type { SettingsService } from "./settings.js";
import type { HistorySink } from "./types.js";

/** Um corte: trecho de uma gravação, com os arquivos 16:9 e 9:16 e o que a IA disse dele. */
export type ClipStatus = "processing" | "ready" | "approved" | "discarded" | "failed";
export interface Clip {
  id: string; createdAt: string; partId: string; start: number; end: number; wallStart: string; duration: number;
  origin: "auto" | "manual"; status: ClipStatus; title: string; reason: string; score: number | null;
  transcript: string | null; error: string | null; dir: string; signals: string;
}
export interface ClipRepo {
  save(c: Clip): Promise<void>;
  list(limit: number): Promise<Clip[]>;
  get(id: string): Promise<Clip | null>;
  remove(id: string): Promise<void>;
}
export class MemoryClipRepo implements ClipRepo {
  m = new Map<string, Clip>();
  async save(c: Clip) { this.m.set(c.id, { ...c }); }
  async list(limit: number) { return [...this.m.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit); }
  async get(id: string) { return this.m.get(id) ?? null; }
  async remove(id: string) { this.m.delete(id); }
}

interface Candidate { start: number; end: number; signals: string; overDb: number }

/**
 * Corte Automático Inteligente: durante a live analisa o áudio gravado (picos), o público (saltos) e,
 * com a IA configurada, decide os melhores momentos e gera os cortes. Também faz o corte manual ("Corte IA").
 */
export class ClipService {
  private rms: number[] = [];
  private analyzedTo = 0;
  private partId: string | null = null;
  private seenPeaks = new Set<number>();
  private timer: NodeJS.Timeout | null = null;
  private recent: number[] = [];
  private audience: Array<{ t: number; total: number }> = [];
  private busy: Promise<unknown> = Promise.resolve();
  onApproved: ((c: Clip) => void) | null = null;

  constructor(private readonly o: {
    recorder: Recorder; repo: ClipRepo; settings: SettingsService; ffmpegPath: string; clipsDir: string;
    history?: HistorySink; audienceTotal?: () => number | null; fetch?: typeof fetch; intervalMs?: number;
  }) {
    mkdirSync(o.clipsDir, { recursive: true, mode: 0o700 });
  }

  /** Começa a acompanhar a live (chamado no início de cada live). Falhas aqui nunca derrubam a transmissão. */
  start(): void {
    this.o.recorder.start();
    this.rms = []; this.analyzedTo = 0; this.partId = null; this.seenPeaks.clear(); this.audience = [];
    const loop = () => {
      void this.queue(() => this.analyze()).catch((e: Error) => log("warn", "análise de cortes falhou", { error: e.message }))
        .finally(() => { this.timer = setTimeout(loop, this.o.intervalMs ?? 60_000); });
    };
    this.timer = setTimeout(loop, this.o.intervalMs ?? 60_000);
  }

  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    await this.o.recorder.stop();
  }

  private queue<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.busy.then(fn, fn);
    this.busy = p.catch(() => undefined);
    return p;
  }

  /** Uma rodada de análise automática (exposta para testes). */
  async analyze(): Promise<Clip[]> {
    const part = this.o.recorder.current;
    if (!part) return [];
    if (part.id !== this.partId) { this.partId = part.id; this.rms = []; this.analyzedTo = 0; this.seenPeaks.clear(); }
    const segs = Recorder.segments(part.dir);
    const lastEnd = segs.at(-1)?.end ?? 0;
    const s = this.o.settings.get("clips");
    const cands: Candidate[] = [];
    if (lastEnd - this.analyzedTo >= 20) {
      const c = concatFor(segs, this.analyzedTo, lastEnd, join(part.dir, ".work"));
      if (c) {
        const per = await loudnessPerSecond(this.o.ffmpegPath, c.list, c.offset, lastEnd - this.analyzedTo);
        this.rms.push(...per);
        this.analyzedTo += per.length;
      }
      for (const p of findPeaks(this.rms, s.sensitivityDb)) {
        if (this.seenPeaks.has(p.at) || p.at + s.postSeconds > this.analyzedTo) continue; // espera o fim do trecho ser gravado
        this.seenPeaks.add(p.at);
        cands.push({ start: Math.max(0, p.at - s.preSeconds), end: p.at + s.postSeconds, overDb: p.overDb, signals: `pico de áudio ${p.overDb} dB acima do normal aos ${p.at}s` });
      }
    }
    // salto de público: +20% em ~2 min
    const total = this.o.audienceTotal?.() ?? null;
    if (total !== null) {
      const now = Date.now();
      this.audience.push({ t: now, total });
      this.audience = this.audience.filter((x) => now - x.t < 180_000);
      const old = this.audience[0];
      if (old && now - old.t > 90_000 && old.total > 20 && total > old.total * 1.2) {
        const at = (now - part.startedAt) / 1000 - 15;
        cands.push({ start: Math.max(0, at - s.preSeconds), end: Math.min(lastEnd, at + s.postSeconds), overDb: 0, signals: `público subiu de ${old.total} para ${total}` });
        this.audience = [];
      }
    }
    if (!s.auto || !cands.length) return [];
    const room = s.maxPerHour - this.recent.filter((t) => Date.now() - t < 3600_000).length;
    if (room <= 0) return [];
    const picked = cands.sort((a, b) => b.overDb - a.overDb).slice(0, room);
    const made: Clip[] = [];
    for (const c of picked) {
      const clip = await this.produce(part, c.start, c.end, "auto", c.signals, c.overDb);
      if (clip) made.push(clip);
    }
    return made;
  }

  /** Corte manual: os últimos N segundos (30, 60 ou 120). A IA, se configurada, dá título e motivo. */
  manual(lastSeconds: number): Promise<Clip> {
    return this.queue(async () => {
      const part = this.o.recorder.current ?? this.o.recorder.parts().at(-1);
      if (!part) throw new Error("não há gravação: o corte só funciona durante (ou logo depois de) uma live");
      const segs = Recorder.segments(part.dir);
      const end = segs.at(-1)?.end ?? 0;
      if (end < 5) throw new Error("ainda não há vídeo gravado suficiente; tente em alguns segundos");
      const clip = await this.produce(part, Math.max(0, end - lastSeconds), end, "manual", `pedido manual dos últimos ${lastSeconds}s`, null);
      if (!clip) throw new Error("falha ao gerar o corte");
      return clip;
    });
  }

  private async produce(part: Part, start: number, end: number, origin: "auto" | "manual", signals: string, overDb: number | null): Promise<Clip | null> {
    const s = this.o.settings.get("clips");
    const id = randomUUID();
    const dir = join(this.o.clipsDir, id);
    const clip: Clip = {
      id, createdAt: new Date().toISOString(), partId: part.id, start, end, wallStart: new Date(part.startedAt + start * 1000).toISOString(),
      duration: Math.round((end - start) * 10) / 10, origin, status: "processing", title: origin === "manual" ? "Corte manual" : "Momento em destaque",
      reason: signals, score: null, transcript: null, error: null, dir, signals,
    };
    await this.o.repo.save(clip);
    try {
      const segs = Recorder.segments(part.dir);
      const c = concatFor(segs, start, end, join(dir, ".work"));
      if (!c) throw new Error("trecho não encontrado na gravação");
      let srt: string | null = null;
      const tcfg = this.o.settings.transcribeConfig();
      if (tcfg.mode !== "none") {
        try {
          const wav = join(dir, ".work", "audio.wav");
          await audioWav(this.o.ffmpegPath, c.list, c.offset, end - start, wav);
          const t = await transcribe(tcfg, wav, this.o.fetch);
          if (t) { clip.transcript = t.text; srt = t.srt; }
        } catch (e) { log("warn", "transcrição falhou", { error: (e as Error).message }); }
      }
      let decision: MomentDecision | null = null;
      const ai = this.o.settings.aiConfig();
      if (ai) {
        const dur = end - start;
        const frames = await Promise.all([0.1, 0.5, 0.9].map((p) => frameAt(this.o.ffmpegPath, c.list, c.offset + dur * p)));
        try {
          decision = (await decideMoments(ai, [{ id, seconds: Math.round(dur), signals, transcript: clip.transcript, frames }], s.context, this.o.fetch))[0] ?? null;
        } catch (e) { log("warn", "decisão da IA falhou; mantendo o trecho", { error: (e as Error).message }); }
      }
      if (decision && origin === "auto" && !decision.keep) {
        clip.status = "discarded"; clip.reason = `IA descartou: ${decision.reason}`; clip.score = decision.score;
        await this.o.repo.save(clip);
        rmSync(dir, { recursive: true, force: true });
        return null;
      }
      const trimS = decision?.startTrim ?? 0, trimE = decision?.endTrim ?? 0;
      const dur = Math.max(5, end - start - trimS - trimE);
      if (decision) { clip.title = decision.title; clip.reason = decision.reason; clip.score = decision.score; }
      else if (overDb !== null) clip.score = Math.min(100, Math.round(50 + overDb * 3));
      clip.start = start + trimS; clip.end = clip.start + dur; clip.duration = Math.round(dur * 10) / 10;
      clip.wallStart = new Date(part.startedAt + clip.start * 1000).toISOString();
      let srtFile: string | null = null;
      if (srt && s.subtitles) { srtFile = join(dir, ".work", "legenda.srt"); writeFileSync(srtFile, shiftSrt(srt, trimS)); }
      await renderClip(this.o.ffmpegPath, { concatList: c.list, offset: c.offset + trimS, duration: dur, outDir: dir, srt: srtFile });
      rmSync(join(dir, ".work"), { recursive: true, force: true });
      clip.status = origin === "auto" && s.autoApprove ? "approved" : "ready";
      await this.o.repo.save(clip);
      if (origin === "auto") this.recent.push(Date.now());
      this.o.history?.event({ type: "clip_created", message: `${clip.title} (${clip.duration}s, ${origin === "auto" ? "automático" : "manual"})` });
      if (clip.status === "approved") this.onApproved?.(clip);
      return clip;
    } catch (e) {
      clip.status = "failed"; clip.error = (e as Error).message.slice(0, 300);
      await this.o.repo.save(clip);
      log("error", "corte falhou", { error: clip.error });
      return clip;
    }
  }

  async approve(id: string): Promise<Clip> {
    const c = await this.o.repo.get(id);
    if (!c || c.status === "processing" || c.status === "failed" || c.status === "discarded") throw new Error("corte indisponível para aprovar");
    c.status = "approved";
    await this.o.repo.save(c);
    this.onApproved?.(c);
    return c;
  }

  async discard(id: string): Promise<void> {
    const c = await this.o.repo.get(id);
    if (!c) return;
    c.status = "discarded";
    await this.o.repo.save(c);
    rmSync(c.dir, { recursive: true, force: true });
  }

  async rename(id: string, title: string): Promise<Clip | null> {
    const c = await this.o.repo.get(id);
    if (!c) return null;
    c.title = title.slice(0, 100);
    await this.o.repo.save(c);
    return c;
  }

  file(c: Clip, kind: "horizontal" | "vertical" | "thumb"): string | null {
    const f = join(c.dir, kind === "thumb" ? "thumb.jpg" : `${kind}.mp4`);
    return existsSync(f) ? f : null;
  }

  /** Remove cortes antigos (retenção configurável). */
  async prune(): Promise<void> {
    const days = this.o.settings.get("clips").clipRetentionDays;
    for (const c of await this.o.repo.list(1000)) if (Date.now() - Date.parse(c.createdAt) > days * 86_400_000) {
      rmSync(c.dir, { recursive: true, force: true });
      await this.o.repo.remove(c.id);
    }
  }
}
