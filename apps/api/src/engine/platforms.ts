/**
 * Catálogo das principais plataformas. Servidores fixos são preenchidos automaticamente;
 * nas plataformas em que o servidor é por conta ou por live, o painel orienta onde copiar.
 * Usado pela API (/engine/platforms), pelo painel e pela CLI.
 */
export interface Platform {
  id: string;
  name: string;
  /** Servidores conhecidos (o primeiro é o recomendado). Vazio = cada conta/live tem o seu. */
  servers: Array<{ label: string; url: string }>;
  /** Onde o usuário encontra servidor e key. */
  where: string;
  /** Observações úteis (limites, exigências). */
  notes?: string;
  /** Suporta teste de banda sem ficar público (Twitch). */
  bandwidthTest?: boolean;
}

export const PLATFORMS: Platform[] = [
  {
    id: "youtube", name: "YouTube",
    servers: [
      { label: "RTMPS (recomendado)", url: "rtmps://a.rtmps.youtube.com:443/live2" },
      { label: "RTMP", url: "rtmp://a.rtmp.youtube.com/live2" },
    ],
    where: "YouTube Studio > Transmitir ao vivo > Configurações da transmissão > Chave de transmissão",
    notes: "Para testar sem público, crie a transmissão como Não listada ou Privada.",
  },
  {
    id: "twitch", name: "Twitch",
    servers: [
      { label: "RTMPS automático (recomendado)", url: "rtmps://ingest.global-contribute.live-video.net/app" },
      { label: "RTMP automático", url: "rtmp://live.twitch.tv/app" },
    ],
    where: "Painel do criador > Configurações > Transmissão > Chave de transmissão principal",
    notes: "O Live Test pode usar o modo teste de banda, que não deixa a live pública.",
    bandwidthTest: true,
  },
  {
    id: "kick", name: "Kick",
    servers: [{ label: "RTMPS", url: "rtmps://fa723fc1b171.global-contribute.live-video.net/app" }],
    where: "kick.com > Dashboard > Stream (URL e chave)",
    notes: "Defina título e categoria no Kick antes de transmitir. Só H.264, até 60 fps.",
  },
  {
    id: "facebook", name: "Facebook",
    servers: [{ label: "RTMPS", url: "rtmps://live-api-s.facebook.com:443/rtmp" }],
    where: "Facebook > Vídeo ao vivo > Software de transmissão > Chave de transmissão",
    notes: "O Facebook aceita apenas RTMPS.",
  },
  {
    id: "tiktok", name: "TikTok", servers: [],
    where: "TikTok LIVE Studio/Centro LIVE > Chave de transmissão: copie a URL do servidor e a chave",
    notes: "Exige acesso à chave de transmissão na conta; o servidor muda a cada live.",
  },
  {
    id: "instagram", name: "Instagram", servers: [],
    where: "Instagram (computador) > Criar > Vídeo ao vivo: copie a URL de transmissão e a chave",
    notes: "URL e chave são geradas para cada live.",
  },
  {
    id: "x", name: "X (Twitter)", servers: [],
    where: "X Media Studio > Producer > Fontes: copie a URL RTMP e a chave",
  },
  {
    id: "linkedin", name: "LinkedIn", servers: [],
    where: "LinkedIn > Evento ao vivo > Configurar transmissão: copie a URL e a chave",
    notes: "URL e chave são geradas para cada evento.",
  },
  {
    id: "rumble", name: "Rumble", servers: [],
    where: "Rumble > Studio > Live Stream: copie a URL do servidor e a chave",
  },
];

/** Identifica a plataforma pelo host do servidor (para teste de banda, ajustes e rótulos). */
export function detectPlatform(url: string): Platform | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  const is = (id: string) => PLATFORMS.find((p) => p.id === id) ?? null;
  if (host.endsWith("youtube.com")) return is("youtube");
  if (host.endsWith("twitch.tv") || (host.startsWith("ingest") && host.endsWith("contribute.live-video.net"))) return is("twitch");
  if (host === "fa723fc1b171.global-contribute.live-video.net") return is("kick");
  if (host.endsWith("facebook.com")) return is("facebook");
  if (host.includes("tiktok")) return is("tiktok");
  if (host.endsWith("fbcdn.net") || host.includes("instagram")) return is("instagram");
  if (host.endsWith("pscp.tv") || host.endsWith("periscope.tv")) return is("x");
  if (host.includes("linkedin")) return is("linkedin");
  if (host.includes("rumble")) return is("rumble");
  return null;
}

/**
 * Ajustes conhecidos na URL colada pelo usuário. O painel do Kick mostra o servidor sem o "/app",
 * mas o ingest exige esse caminho: completa automaticamente.
 */
export function normalizePlatformUrl(url: string): string {
  const p = detectPlatform(url);
  if (p?.id === "kick" || p?.id === "twitch") {
    const u = new URL(url);
    if (u.pathname === "" || u.pathname === "/") return `${url.replace(/\/+$/, "")}/app`;
  }
  return url;
}

/** Key para o modo teste de banda da Twitch (a live não fica pública). */
export function twitchBandwidthKey(key: string): string {
  return key.includes("bandwidthtest=") ? key : `${key}${key.includes("?") ? "&" : "?"}bandwidthtest=true`;
}
