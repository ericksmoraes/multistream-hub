import { spawn } from "node:child_process";

/**
 * Miniatura da transmissão: um quadro-chave do sinal que chega ao MediaMTX, em JPEG, gerado sob demanda
 * (no máximo um a cada 5 s, só enquanto alguém olha o painel). Um processo curto e separado: não toca na live.
 */
export class PreviewService {
  private cache: { at: number; jpeg: Buffer; path: string } | null = null;
  private inflight: Promise<Buffer | null> | null = null;

  constructor(private readonly o: { ffmpegPath: string; rtmpBase: string; maxAgeMs?: number; timeoutMs?: number; width?: number }) {}

  async get(path: string | null): Promise<Buffer | null> {
    if (!path) return null;
    const c = this.cache;
    if (c && c.path === path && Date.now() - c.at < (this.o.maxAgeMs ?? 5000)) return c.jpeg;
    this.inflight ??= this.grab(path).finally(() => { this.inflight = null; });
    return this.inflight;
  }

  private grab(path: string): Promise<Buffer | null> {
    return new Promise((resolve) => {
      const args = ["-hide_banner", "-nostdin", "-loglevel", "error", "-skip_frame", "nokey", "-rw_timeout", "5000000",
        "-i", `${this.o.rtmpBase}/${path}`, "-map", "0:v:0", "-frames:v", "1", "-vf", `scale=${this.o.width ?? 640}:-2`, "-q:v", "6", "-f", "image2", "-c:v", "mjpeg", "pipe:1"];
      const p = spawn(this.o.ffmpegPath, args, { stdio: ["ignore", "pipe", "ignore"] });
      const chunks: Buffer[] = [];
      p.stdout!.on("data", (d: Buffer) => chunks.push(d));
      const t = setTimeout(() => p.kill("SIGKILL"), this.o.timeoutMs ?? 8000);
      p.on("close", () => {
        clearTimeout(t);
        const jpeg = Buffer.concat(chunks);
        if (jpeg.length > 100 && jpeg[0] === 0xff && jpeg[1] === 0xd8) {
          this.cache = { at: Date.now(), jpeg, path };
          resolve(jpeg);
        } else resolve(this.cache?.path === path ? this.cache.jpeg : null);
      });
      p.on("error", () => resolve(null));
    });
  }
}
