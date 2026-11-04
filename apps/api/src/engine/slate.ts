import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";

/**
 * Tela de intervalo (Pausar): um FFmpeg gera imagem + silêncio e publica no path interno "slate" do MediaMTX.
 * Durante a pausa os destinos leem dele em vez do OBS; as plataformas continuam recebendo sinal.
 */
export const SLATE_PATH = "slate";
const FONT = ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"].find((f) => existsSync(f));

export function slateArgs(o: { width: number; height: number; fps: number; text: string; outUrl: string; font?: string | null }): string[] {
  const font = o.font === undefined ? FONT : o.font;
  const w = o.width, h = o.height;
  const safe = o.text.replace(/[\\:'%]/g, " ").slice(0, 60);
  const vf = font
    ? [`drawtext=fontfile=${font}:text=${safe}:fontcolor=white:fontsize=${Math.round(h / 12)}:x=(w-text_w)/2:y=(h-text_h)/2-${Math.round(h / 20)}`,
      `drawtext=fontfile=${font}:text=%{localtime\\:%H\\\\\\:%M}:fontcolor=0x9fb0d8:fontsize=${Math.round(h / 22)}:x=(w-text_w)/2:y=(h/2)+${Math.round(h / 14)}`].join(",")
    : "null";
  return [
    "-hide_banner", "-nostdin", "-loglevel", "error", "-re",
    "-f", "lavfi", "-i", `color=c=0x0b1124:size=${w}x${h}:rate=${o.fps}`,
    "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
    "-vf", vf,
    "-c:v", "libx264", "-preset", "veryfast", "-tune", "stillimage", "-pix_fmt", "yuv420p", "-b:v", "800k", "-maxrate", "800k", "-bufsize", "1600k", "-g", String(o.fps * 2),
    "-c:a", "aac", "-b:a", "96k", "-ar", "48000",
    "-f", "flv", o.outUrl,
  ];
}

export class SlateService {
  private proc: ChildProcess | null = null;
  token: string | null = null;

  constructor(private readonly o: { ffmpegPath: string; rtmpBase: string; probe: () => Promise<{ ready: boolean }>; setToken: (t: string | null) => void }) {}

  get running(): boolean {
    return !!this.proc && this.proc.exitCode === null;
  }

  async start(dims: { width: number; height: number; fps: number }, text: string, timeoutMs = 15000): Promise<void> {
    if (this.running) return;
    this.token = randomBytes(24).toString("base64url");
    this.o.setToken(this.token);
    const url = `${this.o.rtmpBase}/${SLATE_PATH}?user=msh-slate&pass=${this.token}`;
    this.proc = spawn(this.o.ffmpegPath, slateArgs({ ...dims, text, outUrl: url }), { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    this.proc.stderr!.on("data", (d: Buffer) => { err = d.toString().split("\n").filter(Boolean).pop() ?? err; });
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (!this.running) throw new Error(`a tela de intervalo não iniciou${err ? `: ${err.replace(this.token, "***")}` : ""}`);
      if ((await this.o.probe()).ready) return;
      await new Promise((r) => setTimeout(r, 300));
    }
    await this.stop();
    throw new Error("a tela de intervalo não ficou pronta a tempo");
  }

  async stop(): Promise<void> {
    const p = this.proc;
    this.proc = null;
    if (p && p.exitCode === null) {
      p.kill("SIGTERM");
      await new Promise((r) => { p.once("close", r); setTimeout(r, 3000).unref(); });
    }
    this.token = null;
    this.o.setToken(null);
  }
}
