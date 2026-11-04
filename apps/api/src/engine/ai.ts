import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";

/**
 * Agente de IA (escolha nas Configurações): Claude (Anthropic), OpenAI ou modelo local (Ollama).
 * Duas tarefas: escolher os melhores momentos (texto + imagens) e escrever o texto de cada rede.
 */
export type AiProvider = "none" | "claude" | "openai" | "ollama";
export interface AiConfig { provider: AiProvider; model: string; apiKey?: string; ollamaUrl?: string }
export interface TranscribeConfig { mode: "none" | "local" | "openai"; openaiKey?: string; whisperBin?: string; whisperModel?: string }

type Fetch = typeof fetch;
export const DEFAULT_MODELS: Record<Exclude<AiProvider, "none">, string> = { claude: "claude-sonnet-5-5", openai: "gpt-4.1-mini", ollama: "llava" };

export class AiError extends Error {}

/** Chamada genérica: instruções + texto + imagens JPEG -> texto. */
export async function aiComplete(cfg: AiConfig, system: string, text: string, images: Buffer[] = [], f: Fetch = fetch, timeoutMs = 90_000): Promise<string> {
  const signal = AbortSignal.timeout(timeoutMs);
  const b64 = images.map((i) => i.toString("base64"));
  if (cfg.provider === "claude") {
    const r = await f("https://api.anthropic.com/v1/messages", {
      method: "POST", signal,
      headers: { "content-type": "application/json", "x-api-key": cfg.apiKey ?? "", "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: cfg.model || DEFAULT_MODELS.claude, max_tokens: 2000, system,
        messages: [{ role: "user", content: [...b64.map((d) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: d } })), { type: "text", text }] }] }),
    });
    const j = (await r.json().catch(() => ({}))) as { content?: Array<{ type: string; text?: string }>; error?: { message?: string } };
    if (!r.ok) throw new AiError(`Claude recusou (HTTP ${r.status}${j.error?.message ? `: ${j.error.message}` : ""})`);
    return (j.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
  }
  if (cfg.provider === "openai") {
    const r = await f("https://api.openai.com/v1/chat/completions", {
      method: "POST", signal,
      headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey ?? ""}` },
      body: JSON.stringify({ model: cfg.model || DEFAULT_MODELS.openai, response_format: { type: "json_object" },
        messages: [{ role: "system", content: system }, { role: "user", content: [{ type: "text", text }, ...b64.map((d) => ({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${d}` } }))] }] }),
    });
    const j = (await r.json().catch(() => ({}))) as { choices?: Array<{ message?: { content?: string } }>; error?: { message?: string } };
    if (!r.ok) throw new AiError(`OpenAI recusou (HTTP ${r.status}${j.error?.message ? `: ${j.error.message}` : ""})`);
    return j.choices?.[0]?.message?.content ?? "";
  }
  if (cfg.provider === "ollama") {
    const base = (cfg.ollamaUrl || "http://127.0.0.1:11434").replace(/\/+$/, "");
    const r = await f(`${base}/api/chat`, {
      method: "POST", signal, headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: cfg.model || DEFAULT_MODELS.ollama, stream: false, format: "json",
        messages: [{ role: "system", content: system }, { role: "user", content: text, ...(b64.length ? { images: b64 } : {}) }] }),
    });
    const j = (await r.json().catch(() => ({}))) as { message?: { content?: string }; error?: string };
    if (!r.ok) throw new AiError(`Ollama recusou (HTTP ${r.status}${j.error ? `: ${j.error}` : ""})`);
    return j.message?.content ?? "";
  }
  throw new AiError("nenhuma IA configurada");
}

/** Extrai o primeiro objeto JSON da resposta (os modelos às vezes envolvem em texto ou ```json). */
export function parseJson<T>(s: string): T {
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b < a) throw new AiError("a IA não respondeu em JSON");
  return JSON.parse(s.slice(a, b + 1)) as T;
}

export interface MomentCandidate { id: string; seconds: number; signals: string; transcript: string | null; frames: Buffer[] }
export interface MomentDecision { id: string; keep: boolean; score: number; startTrim: number; endTrim: number; title: string; reason: string }

const MOMENT_SYSTEM = `Você é editor de cortes de lives. Recebe trechos candidatos (sinais medidos, transcrição se houver e quadros do vídeo, na ordem).
Decida quais viram cortes curtos que funcionam sozinhos nas redes (momento engraçado, reação forte, jogada, revelação, frase de impacto).
Descarte trechos sem contexto, monótonos, com tela parada ou conteúdo impróprio.
Responda SOMENTE com JSON: {"decisions":[{"id":"...","keep":true,"score":0-100,"startTrim":segundos a cortar do início (0-15),"endTrim":segundos a cortar do fim (0-15),"title":"título curto em português, sem hashtags","reason":"por que este momento (uma frase)"}]}`;

export async function decideMoments(cfg: AiConfig, cands: MomentCandidate[], context: string, f: Fetch = fetch): Promise<MomentDecision[]> {
  const out: MomentDecision[] = [];
  for (const c of cands) {
    const text = `Contexto da live: ${context || "(não informado)"}\nCandidato id=${c.id}, duração ${c.seconds}s.\nSinais: ${c.signals}\nTranscrição: ${c.transcript?.slice(0, 3000) || "(sem transcrição)"}\nAs imagens são do início, meio e fim do trecho.`;
    const r = parseJson<{ decisions?: Array<Partial<MomentDecision>> }>(await aiComplete(cfg, MOMENT_SYSTEM, text, c.frames, f));
    const d = r.decisions?.find((x) => x.id === c.id) ?? r.decisions?.[0];
    if (!d) continue;
    const clampT = (v: unknown) => Math.max(0, Math.min(15, Number(v) || 0));
    out.push({ id: c.id, keep: d.keep === true, score: Math.max(0, Math.min(100, Number(d.score) || 0)), startTrim: clampT(d.startTrim), endTrim: clampT(d.endTrim),
      title: String(d.title ?? "").slice(0, 100) || "Melhor momento", reason: String(d.reason ?? "").slice(0, 300) });
  }
  return out;
}

export type Network = "x" | "tiktok" | "instagram";
export const CAPTION_LIMITS: Record<Network, number> = { x: 280, tiktok: 2200, instagram: 2200 };

export interface CaptionStyle { tone: string; hashtags: string; extra: string; language: string }

/** Texto de cada rede, respeitando o limite de caracteres. Sem IA, usa um modelo simples. */
export async function writeCaptions(cfg: AiConfig | null, clip: { title: string; reason: string; transcript: string | null }, nets: Network[], style: CaptionStyle, f: Fetch = fetch): Promise<Record<Network, string>> {
  const tags = style.hashtags.split(/[\s,]+/).filter(Boolean).map((t) => (t.startsWith("#") ? t : `#${t}`)).join(" ");
  const fallback = (n: Network) => fit(`${clip.title}${tags ? ` ${tags}` : ""}`, CAPTION_LIMITS[n]);
  const res = Object.fromEntries(nets.map((n) => [n, fallback(n)])) as Record<Network, string>;
  if (!cfg || cfg.provider === "none" || !nets.length) return res;
  const system = `Você escreve legendas de cortes de live para redes sociais, em ${style.language || "português do Brasil"}, tom ${style.tone || "animado"}.
Limites: X até 260 caracteres (curto, sem link); TikTok e Instagram até 600 caracteres com 3 a 6 hashtags relevantes no fim.
Hashtags fixas a incluir quando couber: ${tags || "(nenhuma)"}. ${style.extra ? `Instruções do criador: ${style.extra}` : ""}
Não invente fatos que não estejam no título, no motivo ou na transcrição. Responda SOMENTE JSON: {${nets.map((n) => `"${n}":"..."`).join(",")}}`;
  const text = `Título: ${clip.title}\nPor que é um bom momento: ${clip.reason}\nTranscrição: ${clip.transcript?.slice(0, 2500) || "(sem transcrição)"}`;
  const j = parseJson<Partial<Record<Network, string>>>(await aiComplete(cfg, system, text, [], f));
  for (const n of nets) if (typeof j[n] === "string" && j[n]!.trim()) res[n] = fit(j[n]!.trim(), CAPTION_LIMITS[n]);
  return res;
}

function fit(s: string, max: number): string {
  if ([...s].length <= max) return s;
  return [...s].slice(0, max - 1).join("").replace(/\s+\S*$/, "") + "…";
}

/** Transcrição: Whisper local (whisper.cpp) ou API da OpenAI. Retorna texto e legenda SRT. */
export async function transcribe(cfg: TranscribeConfig, wavPath: string, f: Fetch = fetch): Promise<{ text: string; srt: string } | null> {
  if (cfg.mode === "openai") {
    const fd = new FormData();
    fd.append("file", new Blob([readFileSync(wavPath)], { type: "audio/wav" }), "audio.wav");
    fd.append("model", "whisper-1");
    fd.append("language", "pt");
    fd.append("response_format", "srt");
    const r = await f("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { authorization: `Bearer ${cfg.openaiKey ?? ""}` }, body: fd, signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new AiError(`transcrição recusada (HTTP ${r.status})`);
    const srt = await r.text();
    return { srt, text: srtText(srt) };
  }
  if (cfg.mode === "local") {
    if (!cfg.whisperBin || !cfg.whisperModel) throw new AiError("Whisper local não configurado");
    const prefix = wavPath.replace(/\.wav$/, "");
    await new Promise<void>((resolve, reject) => execFile(cfg.whisperBin!, ["-m", cfg.whisperModel!, "-f", wavPath, "-l", "pt", "-osrt", "-of", prefix, "-np"],
      { timeout: 600_000 }, (e) => (e ? reject(new AiError(`Whisper local falhou: ${e.message}`)) : resolve())));
    const srt = readFileSync(`${prefix}.srt`, "utf8");
    return { srt, text: srtText(srt) };
  }
  return null;
}

export function srtText(srt: string): string {
  return srt.split(/\r?\n/).filter((l) => l.trim() && !/^\d+$/.test(l.trim()) && !/-->/.test(l)).join(" ").replace(/\s+/g, " ").trim();
}

/** Desloca uma legenda SRT (para quando o corte final começa depois do trecho transcrito). */
export function shiftSrt(srt: string, deltaSeconds: number): string {
  const conv = (t: string) => {
    const [h, m, rest] = t.split(":"); const [s, ms] = rest!.split(",");
    let v = Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000 - deltaSeconds;
    v = Math.max(0, v);
    const p = (n: number, l = 2) => String(Math.floor(n)).padStart(l, "0");
    return `${p(v / 3600)}:${p((v % 3600) / 60)}:${p(v % 60)},${p((v % 1) * 1000, 3)}`;
  };
  return srt.replace(/(\d{2}:\d{2}:\d{2},\d{3}) --> (\d{2}:\d{2}:\d{2},\d{3})/g, (_m, a: string, b: string) => `${conv(a)} --> ${conv(b)}`);
}
