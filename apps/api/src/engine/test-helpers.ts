/* Utilitários de teste (não usados em produção). */
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const TEST_KEY_HEX = "11".repeat(32);

export function tmp(prefix = "msh-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/**
 * FFmpeg falso: se a URL de destino (último argumento) contém "fail", escreve um erro
 * com a URL (para testar a ocultação da key) e sai com código 1; senão emite progresso até SIGTERM.
 */
export function fakeFfmpeg(dir: string): string {
  const p = join(dir, "fake-ffmpeg.cjs");
  writeFileSync(
    p,
    `#!/usr/bin/env node
const target = process.argv[process.argv.length - 1];
if (target.includes("fail")) {
  process.stderr.write("[tcp] Connection to " + target + " failed: Connection refused\\n");
  setTimeout(() => process.exit(1), 20);
} else {
  let n = 0;
  const t = setInterval(() => {
    n++;
    process.stdout.write("fps=30.0\\nbitrate=2500.4kbits/s\\nout_time_us=" + n * 100000 + "\\nspeed=1.0x\\nprogress=continue\\n");
  }, 50);
  process.on("SIGTERM", () => { clearInterval(t); process.exit(0); });
}
`,
  );
  chmodSync(p, 0o755);
  return p;
}

export async function waitFor(cond: () => boolean | Promise<boolean>, timeoutMs = 5000, stepMs = 25): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error("timeout esperando condição");
}
