import type { Mode } from "./validate.js";

export type EffectiveMode = "copy" | "transcode";

/** Passthrough só quando a fonte é H.264 + AAC (o que RTMP/FLV aceita sem recodificar). */
export function isPassthroughCompatible(tracks: readonly string[]): boolean {
  const video = tracks.filter((t) => !/audio|opus|g711|lpcm|mp3/i.test(t));
  const audio = tracks.filter((t) => /audio|opus|g711|lpcm|mp3/i.test(t));
  const videoOk = video.length >= 1 && video.every((t) => t === "H264");
  const audioOk = audio.every((t) => t === "MPEG-4 Audio");
  return videoOk && audioOk;
}

export function effectiveMode(mode: Mode, tracks: readonly string[]): EffectiveMode {
  if (mode === "copy" || mode === "transcode") return mode;
  return isPassthroughCompatible(tracks) ? "copy" : "transcode";
}

export interface ArgsInput {
  inputUrl: string;
  targetUrl: string;
  mode: EffectiveMode;
  videoBitrateKbps?: number;
  hasAudio: boolean;
  /** Live Test com saída interna: processa e descarta, nada sai do servidor. */
  discard?: boolean;
}

/** Argumentos do FFmpeg de UM destino. O processo lê do MediaMTX local e publica em um único destino. */
export function buildFfmpegArgs(a: ArgsInput): string[] {
  const args = [
    "-hide_banner", "-nostdin", "-loglevel", "warning",
    "-progress", "pipe:1", "-stats_period", "2",
    "-rw_timeout", "10000000",          // 10 s sem dados na entrada => sai (o worker reinicia)
    "-i", a.inputUrl,
    "-map", "0:v:0",
  ];
  if (a.hasAudio) args.push("-map", "0:a:0");
  if (a.mode === "copy") {
    args.push("-c", "copy");
  } else {
    const v = a.videoBitrateKbps ?? 6000;
    args.push(
      "-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency",
      "-pix_fmt", "yuv420p", "-profile:v", "high",
      "-b:v", `${v}k`, "-maxrate", `${v}k`, "-bufsize", `${v * 2}k`,
      "-force_key_frames", "expr:gte(t,n_forced*2)", // keyframe a cada 2 s (exigência das plataformas)
    );
    if (a.hasAudio) args.push("-c:a", "aac", "-b:a", "160k", "-ar", "48000");
  }
  if (a.discard) args.push("-f", "null", "-");
  else args.push("-flvflags", "no_duration_filesize", "-rw_timeout", "15000000", "-f", "flv", a.targetUrl);
  return args;
}

/** URL final do destino: base + "/" + key. */
export function targetUrl(baseUrl: string, streamKey: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${streamKey}`;
}
