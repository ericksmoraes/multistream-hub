import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { Card } from "../ui";

interface S {
  ai: { provider: string; model: string; ollamaUrl: string; transcription: string; whisperBin: string; whisperModel: string; hasApiKey: boolean; hasTranscriptionKey: boolean };
  clips: { auto: boolean; autoApprove: boolean; maxPerHour: number; sensitivityDb: number; preSeconds: number; postSeconds: number; subtitles: boolean; context: string; retentionHours: number; maxGb: number; clipRetentionDays: number };
  publish: { tone: string; hashtags: string; extra: string; language: string };
  live: { slateText: string };
}
const MODELS: Record<string, string> = { claude: "claude-sonnet-5-5", openai: "gpt-4.1-mini", ollama: "llava" };

/** Configurações do agente de IA, do corte automático, do estilo dos textos e da tela de intervalo. */
export function AiSettings() {
  const [s, setS] = useState<S | null>(null);
  const [key, setKey] = useState(""); const [tkey, setTkey] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  useEffect(() => { api<S>("GET", "/engine/settings").then(setS).catch(() => undefined); }, []);
  if (!s) return null;
  const upd = <K extends keyof S>(k: K, v: Partial<S[K]>) => setS({ ...s, [k]: { ...s[k], ...v } });
  async function save() {
    setMsg(null);
    try {
      const body = { ai: { provider: s!.ai.provider, model: s!.ai.model, ollamaUrl: s!.ai.ollamaUrl, transcription: s!.ai.transcription, whisperBin: s!.ai.whisperBin, whisperModel: s!.ai.whisperModel, ...(key ? { apiKey: key } : {}), ...(tkey ? { transcriptionKey: tkey } : {}) }, clips: s!.clips, publish: s!.publish, live: s!.live };
      setS(await api<S>("PUT", "/engine/settings", body)); setKey(""); setTkey("");
      setMsg({ ok: true, t: "Configurações salvas." });
    } catch (e) { setMsg({ ok: false, t: e instanceof ApiError ? e.message : "Falha ao salvar." }); }
  }
  const p = s.ai.provider;
  return (
    <Card title="Agente de IA e cortes">
      <div className="ai-grid">
        <div className="form">
          <h3>Inteligência artificial</h3>
          <label>Provedor
            <select value={p} onChange={(e) => upd("ai", { provider: e.target.value, model: "" })}>
              <option value="none">Nenhuma (cortes por picos de áudio e público)</option>
              <option value="claude">Claude (Anthropic)</option><option value="openai">OpenAI</option><option value="ollama">Modelo local (Ollama)</option>
            </select></label>
          {p !== "none" && <label>Modelo<input value={s.ai.model} placeholder={MODELS[p]} onChange={(e) => upd("ai", { model: e.target.value })} /><small>Precisa aceitar imagens. Vazio usa {MODELS[p]}.</small></label>}
          {(p === "claude" || p === "openai") && <label>Chave de API<input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={s.ai.hasApiKey ? "configurada (deixe em branco para manter)" : ""} /><small>Gravada cifrada. O uso é cobrado pela {p === "claude" ? "Anthropic" : "OpenAI"} na sua conta.</small></label>}
          {p === "ollama" && <label>Endereço do Ollama<input value={s.ai.ollamaUrl} onChange={(e) => upd("ai", { ollamaUrl: e.target.value })} /><small>Sem custo por uso; precisa de um servidor com memória (e de preferência GPU) para modelos de visão.</small></label>}
          <label>Transcrição da fala
            <select value={s.ai.transcription} onChange={(e) => upd("ai", { transcription: e.target.value })}>
              <option value="none">Desligada</option><option value="local">Whisper local (whisper.cpp)</option><option value="openai">OpenAI (Whisper)</option>
            </select><small>Melhora a escolha dos momentos e gera legendas nos cortes.</small></label>
          {s.ai.transcription === "local" && <>
            <label>Programa<input value={s.ai.whisperBin} onChange={(e) => upd("ai", { whisperBin: e.target.value })} /></label>
            <label>Modelo<input value={s.ai.whisperModel} onChange={(e) => upd("ai", { whisperModel: e.target.value })} /><small>Instalação: <code>sudo msh ia instalar-whisper</code></small></label>
          </>}
          {s.ai.transcription === "openai" && p !== "openai" && <label>Chave da OpenAI para transcrição<input type="password" autoComplete="off" value={tkey} onChange={(e) => setTkey(e.target.value)} placeholder={s.ai.hasTranscriptionKey ? "configurada" : ""} /></label>}
        </div>
        <div className="form">
          <h3>Corte automático</h3>
          <label className="check"><input type="checkbox" checked={s.clips.auto} onChange={(e) => upd("clips", { auto: e.target.checked })} /> Gerar cortes automaticamente durante a live</label>
          <label className="check"><input type="checkbox" checked={s.clips.autoApprove} onChange={(e) => upd("clips", { autoApprove: e.target.checked })} /> Aprovar sozinho (vai direto para a publicação)</label>
          <label className="check"><input type="checkbox" checked={s.clips.subtitles} onChange={(e) => upd("clips", { subtitles: e.target.checked })} /> Legenda no vídeo vertical (com transcrição)</label>
          <div className="inline">
            <label>Máx. por hora<input type="number" min={1} max={30} value={s.clips.maxPerHour} onChange={(e) => upd("clips", { maxPerHour: Number(e.target.value) })} /></label>
            <label>Sensibilidade (dB)<input type="number" min={3} max={20} value={s.clips.sensitivityDb} onChange={(e) => upd("clips", { sensitivityDb: Number(e.target.value) })} /></label>
          </div>
          <div className="inline">
            <label>Antes do pico (s)<input type="number" min={5} max={45} value={s.clips.preSeconds} onChange={(e) => upd("clips", { preSeconds: Number(e.target.value) })} /></label>
            <label>Depois (s)<input type="number" min={5} max={30} value={s.clips.postSeconds} onChange={(e) => upd("clips", { postSeconds: Number(e.target.value) })} /></label>
          </div>
          <label>Sobre a sua live (ajuda a IA)<input value={s.clips.context} maxLength={500} placeholder="ex.: gameplay de futebol, público jovem, humor" onChange={(e) => upd("clips", { context: e.target.value })} /></label>
          <div className="inline">
            <label>Guardar gravação (h)<input type="number" min={1} max={168} value={s.clips.retentionHours} onChange={(e) => upd("clips", { retentionHours: Number(e.target.value) })} /></label>
            <label>Limite (GB)<input type="number" min={2} max={500} value={s.clips.maxGb} onChange={(e) => upd("clips", { maxGb: Number(e.target.value) })} /></label>
            <label>Cortes (dias)<input type="number" min={1} max={365} value={s.clips.clipRetentionDays} onChange={(e) => upd("clips", { clipRetentionDays: Number(e.target.value) })} /></label>
          </div>
        </div>
        <div className="form">
          <h3>Textos das redes</h3>
          <label>Tom<input value={s.publish.tone} onChange={(e) => upd("publish", { tone: e.target.value })} /></label>
          <label>Hashtags fixas<input value={s.publish.hashtags} placeholder="ex.: #live #gameplay" onChange={(e) => upd("publish", { hashtags: e.target.value })} /></label>
          <label>Instruções extras<input value={s.publish.extra} maxLength={500} placeholder="ex.: sempre chamar para a próxima live às 20h" onChange={(e) => upd("publish", { extra: e.target.value })} /></label>
          <h3>Tela de intervalo (Pausar)</h3>
          <label>Texto<input value={s.live.slateText} maxLength={60} onChange={(e) => upd("live", { slateText: e.target.value })} /></label>
        </div>
      </div>
      {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.t}</p>}
      <div className="form-actions"><button className="primary" onClick={() => void save()}>Salvar configurações</button></div>
    </Card>
  );
}
