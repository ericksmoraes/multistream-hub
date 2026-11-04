/** Logger JSON de uma linha (journald). Nunca registre stream keys: use redact(). */
type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const min = ORDER[(process.env.LOG_LEVEL as Level) ?? "info"] ?? ORDER.info;

export function log(level: Level, msg: string, fields: Record<string, unknown> = {}): void {
  if (ORDER[level] < min || process.env.MSH_SILENT === "1") return;
  const line = JSON.stringify({ level, msg, ...fields });
  if (level === "error" || level === "warn") process.stderr.write(line + "\n");
  else process.stdout.write(line + "\n");
}

/** Substitui cada segredo (e suas formas codificadas em URL) por "***". */
export function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) {
    if (!s) continue;
    for (const v of new Set([s, encodeURIComponent(s), encodeURI(s)])) out = out.split(v).join("***");
  }
  return out;
}
