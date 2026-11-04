/** Validação de entradas de destinos. Nunca inclui a stream key em mensagens de erro. */
import { normalizePlatformUrl } from "./platforms.js";
export type Mode = "auto" | "copy" | "transcode";
export const MODES: readonly Mode[] = ["auto", "copy", "transcode"];
export const MAX_DESTINATIONS = 20;

export interface DestinationInput {
  name?: unknown;
  url?: unknown;
  streamKey?: unknown;
  enabled?: unknown;
  mode?: unknown;
  videoBitrateKbps?: unknown;
  audienceChannel?: unknown;
}

export interface ValidDestination {
  name?: string;
  url?: string;
  streamKey?: string;
  enabled?: boolean;
  mode?: Mode;
  videoBitrateKbps?: number;
  audienceChannel?: string | null;
}

export class ValidationError extends Error {
  constructor(public readonly field: string, message: string) {
    super(message);
  }
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

export function validateUrl(raw: string): string {
  if (raw.length > 512 || CONTROL.test(raw) || /\s/.test(raw)) throw new ValidationError("url", "URL inválida");
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ValidationError("url", "URL inválida");
  }
  if (u.protocol !== "rtmp:" && u.protocol !== "rtmps:") throw new ValidationError("url", "use rtmp:// ou rtmps://");
  if (!u.hostname) throw new ValidationError("url", "URL sem host");
  if (u.username || u.password) throw new ValidationError("url", "não coloque credenciais na URL; use o campo stream key");
  if (u.hash) throw new ValidationError("url", "URL não pode ter #fragmento");
  return normalizePlatformUrl(raw.replace(/\/+$/, ""));
}

export function validateStreamKey(raw: string): string {
  if (raw.length < 1 || raw.length > 512) throw new ValidationError("streamKey", "stream key deve ter de 1 a 512 caracteres");
  if (CONTROL.test(raw) || /\s/.test(raw)) throw new ValidationError("streamKey", "stream key contém espaços ou caracteres inválidos");
  return raw;
}

/** Valida uma criação (partial=false) ou alteração (partial=true). */
export function validateDestination(input: DestinationInput, partial: boolean): ValidDestination {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new ValidationError("body", "JSON inválido");
  const out: ValidDestination = {};
  const has = (k: keyof DestinationInput) => input[k] !== undefined;

  if (has("name") || !partial) {
    if (typeof input.name !== "string") throw new ValidationError("name", "nome obrigatório");
    const n = input.name.trim();
    if (n.length < 1 || n.length > 64 || CONTROL.test(n)) throw new ValidationError("name", "nome deve ter de 1 a 64 caracteres");
    out.name = n;
  }
  if (has("url") || !partial) {
    if (typeof input.url !== "string") throw new ValidationError("url", "URL obrigatória");
    out.url = validateUrl(input.url.trim());
  }
  if (has("streamKey") || !partial) {
    if (typeof input.streamKey !== "string") throw new ValidationError("streamKey", "stream key obrigatória");
    out.streamKey = validateStreamKey(input.streamKey.trim());
  }
  if (has("enabled")) {
    if (typeof input.enabled !== "boolean") throw new ValidationError("enabled", "enabled deve ser true/false");
    out.enabled = input.enabled;
  }
  if (has("mode")) {
    if (!MODES.includes(input.mode as Mode)) throw new ValidationError("mode", "mode deve ser auto, copy ou transcode");
    out.mode = input.mode as Mode;
  }
  if (has("videoBitrateKbps")) {
    const b = input.videoBitrateKbps;
    if (typeof b !== "number" || !Number.isInteger(b) || b < 300 || b > 20000)
      throw new ValidationError("videoBitrateKbps", "videoBitrateKbps deve ser inteiro entre 300 e 20000");
    out.videoBitrateKbps = b;
  }
  if (has("audienceChannel")) {
    const c = input.audienceChannel;
    if (c === null || c === "") out.audienceChannel = null;
    else if (typeof c !== "string" || !/^[A-Za-z0-9_.@-]{2,64}$/.test(c.trim()))
      throw new ValidationError("audienceChannel", "canal: 2 a 64 letras, números, ponto, hífen, sublinhado ou @");
    else out.audienceChannel = c.trim().replace(/^@/, "");
  }
  return out;
}
