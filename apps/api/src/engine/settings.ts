import type { SecretBox } from "./crypto.js";
import type { AiConfig, AiProvider, CaptionStyle, TranscribeConfig } from "./ai.js";

/** Configurações do Corte IA e da Publicação (segredos cifrados; a API nunca devolve os valores). */
export interface SettingsRepo { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> }
export class MemorySettingsRepo implements SettingsRepo {
  m = new Map<string, unknown>();
  async get(k: string) { return this.m.get(k) ?? null; }
  async set(k: string, v: unknown) { this.m.set(k, JSON.parse(JSON.stringify(v))); }
}

export interface AiSettings {
  provider: AiProvider; model: string; apiKeyEnc: string | null; ollamaUrl: string;
  transcription: "none" | "local" | "openai"; transcriptionKeyEnc: string | null; whisperBin: string; whisperModel: string;
}
export interface ClipSettings {
  auto: boolean; autoApprove: boolean; maxPerHour: number; sensitivityDb: number; preSeconds: number; postSeconds: number;
  subtitles: boolean; context: string; retentionHours: number; maxGb: number; clipRetentionDays: number;
}
export type PublishSettings = CaptionStyle;
export interface LiveSettings { slateText: string }

export const DEFAULTS = {
  ai: { provider: "none", model: "", apiKeyEnc: null, ollamaUrl: "http://127.0.0.1:11434", transcription: "none", transcriptionKeyEnc: null, whisperBin: "/usr/local/bin/whisper-cli", whisperModel: "/var/lib/multistream-hub/models/ggml-base.bin" } as AiSettings,
  clips: { auto: false, autoApprove: false, maxPerHour: 6, sensitivityDb: 8, preSeconds: 20, postSeconds: 10, subtitles: true, context: "", retentionHours: 24, maxGb: 20, clipRetentionDays: 30 } as ClipSettings,
  publish: { tone: "animado", hashtags: "", extra: "", language: "português do Brasil" } as PublishSettings,
  live: { slateText: "Intervalo — voltamos já" } as LiveSettings,
};
type Key = keyof typeof DEFAULTS;

export class SettingsService {
  private cache: { [K in Key]: (typeof DEFAULTS)[K] } = JSON.parse(JSON.stringify(DEFAULTS));
  constructor(private readonly repo: SettingsRepo, private readonly box: SecretBox) {}

  async load(): Promise<this> {
    for (const k of Object.keys(DEFAULTS) as Key[]) {
      const v = (await this.repo.get(k)) as object | null;
      if (v) (this.cache as Record<Key, unknown>)[k] = { ...DEFAULTS[k], ...v };
    }
    return this;
  }
  get<K extends Key>(k: K): (typeof DEFAULTS)[K] { return this.cache[k]; }

  /** Versão pública (sem segredos): só diz se a chave existe. */
  public(): Record<string, unknown> {
    const { apiKeyEnc, transcriptionKeyEnc, ...ai } = this.cache.ai;
    return { ai: { ...ai, hasApiKey: !!apiKeyEnc, hasTranscriptionKey: !!transcriptionKeyEnc }, clips: this.cache.clips, publish: this.cache.publish, live: this.cache.live };
  }

  async update(input: Record<string, unknown>): Promise<void> {
    const ai = input.ai as Record<string, unknown> | undefined;
    if (ai) {
      const next = { ...this.cache.ai };
      if (ai.provider !== undefined) {
        if (!["none", "claude", "openai", "ollama"].includes(String(ai.provider))) throw new Error("IA deve ser none, claude, openai ou ollama");
        next.provider = ai.provider as AiProvider;
      }
      if (typeof ai.model === "string") next.model = ai.model.trim().slice(0, 80);
      if (typeof ai.ollamaUrl === "string") {
        if (!/^https?:\/\/[^\s]+$/.test(ai.ollamaUrl)) throw new Error("endereço do Ollama inválido");
        next.ollamaUrl = ai.ollamaUrl;
      }
      if (typeof ai.apiKey === "string") next.apiKeyEnc = ai.apiKey.trim() ? this.box.encrypt(ai.apiKey.trim()) : null;
      if (ai.transcription !== undefined) {
        if (!["none", "local", "openai"].includes(String(ai.transcription))) throw new Error("transcrição deve ser none, local ou openai");
        next.transcription = ai.transcription as AiSettings["transcription"];
      }
      if (typeof ai.transcriptionKey === "string") next.transcriptionKeyEnc = ai.transcriptionKey.trim() ? this.box.encrypt(ai.transcriptionKey.trim()) : null;
      for (const k of ["whisperBin", "whisperModel"] as const) if (typeof ai[k] === "string") {
        if (!/^\/[\w./-]+$/.test(ai[k] as string)) throw new Error(`${k} deve ser um caminho absoluto`);
        next[k] = ai[k] as string;
      }
      this.cache.ai = next;
      await this.repo.set("ai", next);
    }
    const c = input.clips as Record<string, unknown> | undefined;
    if (c) {
      const next = { ...this.cache.clips };
      for (const k of ["auto", "autoApprove", "subtitles"] as const) if (typeof c[k] === "boolean") next[k] = c[k] as boolean;
      const num = (k: keyof ClipSettings, min: number, max: number) => {
        if (c[k] === undefined) return;
        const v = Number(c[k]);
        if (!Number.isFinite(v) || v < min || v > max) throw new Error(`${k} deve estar entre ${min} e ${max}`);
        (next as Record<string, unknown>)[k] = v;
      };
      num("maxPerHour", 1, 30); num("sensitivityDb", 3, 20); num("preSeconds", 5, 45); num("postSeconds", 5, 30);
      num("retentionHours", 1, 168); num("maxGb", 2, 500); num("clipRetentionDays", 1, 365);
      if (typeof c.context === "string") next.context = c.context.slice(0, 500);
      this.cache.clips = next;
      await this.repo.set("clips", next);
    }
    const p = input.publish as Record<string, unknown> | undefined;
    if (p) {
      const next = { ...this.cache.publish };
      for (const k of ["tone", "hashtags", "extra", "language"] as const) if (typeof p[k] === "string") next[k] = (p[k] as string).slice(0, k === "extra" ? 500 : 120);
      this.cache.publish = next;
      await this.repo.set("publish", next);
    }
    const l = input.live as Record<string, unknown> | undefined;
    if (l && typeof l.slateText === "string") {
      this.cache.live = { slateText: l.slateText.slice(0, 60) || DEFAULTS.live.slateText };
      await this.repo.set("live", this.cache.live);
    }
  }

  aiConfig(): AiConfig | null {
    const a = this.cache.ai;
    if (a.provider === "none") return null;
    return { provider: a.provider, model: a.model, ...(a.apiKeyEnc ? { apiKey: this.box.decrypt(a.apiKeyEnc) } : {}), ollamaUrl: a.ollamaUrl };
  }
  transcribeConfig(): TranscribeConfig {
    const a = this.cache.ai;
    const openaiKey = a.transcriptionKeyEnc ? this.box.decrypt(a.transcriptionKeyEnc) : a.provider === "openai" && a.apiKeyEnc ? this.box.decrypt(a.apiKeyEnc) : undefined;
    return { mode: a.transcription, ...(openaiKey ? { openaiKey } : {}), whisperBin: a.whisperBin, whisperModel: a.whisperModel };
  }
}
