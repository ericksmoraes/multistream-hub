import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Segment } from "./recorder.js";

/** Ferramentas de mídia com FFmpeg: análise de áudio, quadros, áudio para transcrição e o corte final. */
function run(bin: string, args: string[], timeoutMs = 300_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`ffmpeg: ${String(stderr).trim().split("\n").pop() ?? err.message}`));
      else resolve(String(stdout) + String(stderr));
    });
  });
}

/** Lista de concatenação para um intervalo [from, to] (segundos relativos à parte). Retorna o deslocamento. */
export function concatFor(segs: Segment[], from: number, to: number, workDir: string): { list: string; offset: number } | null {
  const use = segs.filter((s) => s.end > from && s.start < to);
  if (!use.length) return null;
  mkdirSync(workDir, { recursive: true });
  const list = join(workDir, "concat.txt");
  writeFileSync(list, use.map((s) => `file '${s.file.replace(/'/g, "'\\''")}'`).join("\n") + "\n");
  return { list, offset: from - use[0]!.start };
}

/** Volume (RMS em dB) por segundo de um trecho; usado para achar picos de empolgação. */
export async function loudnessPerSecond(ffmpeg: string, concatList: string, offset: number, duration: number): Promise<number[]> {
  const out = await run(ffmpeg, ["-hide_banner", "-nostdin", "-f", "concat", "-safe", "0", "-i", concatList, "-ss", String(offset), "-t", String(duration),
    "-vn", "-af", "aresample=16000,asetnsamples=16000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level", "-f", "null", "-"]);
  return [...out.matchAll(/lavfi\.astats\.Overall\.RMS_level=(-?[\d.]+|-inf)/g)].map((m) => (m[1] === "-inf" ? -100 : Number(m[1])));
}

/** Um quadro JPEG em um instante (para a IA ver o momento). */
export async function frameAt(ffmpeg: string, concatList: string, at: number, width = 512): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(ffmpeg, ["-hide_banner", "-nostdin", "-loglevel", "error", "-f", "concat", "-safe", "0", "-ss", String(Math.max(0, at)), "-i", concatList,
      "-frames:v", "1", "-vf", `scale=${width}:-2`, "-q:v", "5", "-f", "image2", "-c:v", "mjpeg", "pipe:1"],
    { encoding: "buffer", timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout as Buffer)));
  });
}

/** Áudio mono 16 kHz em WAV (entrada da transcrição). */
export async function audioWav(ffmpeg: string, concatList: string, offset: number, duration: number, out: string): Promise<void> {
  await run(ffmpeg, ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-ss", String(offset), "-i", concatList, "-t", String(duration),
    "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", out]);
}

export interface RenderOut { horizontal: string; vertical: string; thumb: string }

/**
 * Corte final: 16:9 (como veio) e 9:16 vertical (vídeo centralizado sobre fundo desfocado), com legenda opcional
 * (arquivo .srt) queimada no vertical. Recodifica para cortar no quadro exato.
 */
export async function renderClip(ffmpeg: string, o: { concatList: string; offset: number; duration: number; outDir: string; srt?: string | null }): Promise<RenderOut> {
  mkdirSync(o.outDir, { recursive: true });
  const h = join(o.outDir, "horizontal.mp4"), v = join(o.outDir, "vertical.mp4"), t = join(o.outDir, "thumb.jpg");
  const common = ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-ss", String(o.offset), "-i", o.concatList, "-t", String(o.duration)];
  const enc = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"];
  await run(ffmpeg, [...common, "-vf", "scale='min(1920,iw)':-2", ...enc, h]);
  const subs = o.srt ? `,subtitles='${o.srt.replace(/'/g, "\\'").replace(/:/g, "\\:")}':force_style='FontSize=14,Outline=2,MarginV=70'` : "";
  await run(ffmpeg, [...common, "-filter_complex",
    `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:2[bg];[0:v]scale=1080:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2${subs}[v]`,
    "-map", "[v]", "-map", "0:a:0?", ...enc, v]);
  await run(ffmpeg, ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-ss", String(Math.min(2, o.duration / 2)), "-i", h, "-frames:v", "1", "-vf", "scale=480:-2", t]);
  return { horizontal: h, vertical: v, thumb: t };
}

/** Acha picos: segundos em que o volume passa da referência (mediana) por uma margem. Retorna centros dos picos. */
export function findPeaks(rms: number[], marginDb = 8, minGapSeconds = 45): Array<{ at: number; overDb: number }> {
  const valid = rms.filter((x) => x > -90);
  if (valid.length < 10) return [];
  const sorted = [...valid].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  const peaks: Array<{ at: number; overDb: number }> = [];
  for (let i = 0; i < rms.length; i++) {
    const over = rms[i]! - median;
    if (over < marginDb) continue;
    const last = peaks[peaks.length - 1];
    if (last && i - last.at < minGapSeconds) {
      if (over > last.overDb) { last.at = i; last.overDb = over; }
    } else peaks.push({ at: i, overDb: over });
  }
  return peaks.map((p) => ({ at: p.at, overDb: Math.round(p.overDb * 10) / 10 }));
}
