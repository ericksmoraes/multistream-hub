/** Cliente da API. Sessão por cookie HttpOnly; mutações levam o cabeçalho anti-CSRF. */
export type WorkerState = "stopped" | "starting" | "running" | "backoff";
export interface Worker {
  state: WorkerState;
  pid: number | null;
  mode: "copy" | "transcode" | null;
  uptimeSeconds: number;
  restarts: number;
  nextRetryInMs: number | null;
  fps: number | null;
  bitrateKbps: number | null;
  lastError: string | null;
}
export type Mode = "auto" | "copy" | "transcode";
export type HealthStatus = "healthy" | "degraded" | "unreachable" | "unknown";
interface Step { ok: boolean; ms: number | null; error?: string }
export interface CheckResult {
  status: HealthStatus;
  checkedAt: string;
  totalMs: number;
  target: { host: string; port: number; tls: boolean };
  dns: Step & { addresses: string[] };
  tcp: (Step & { samplesMs: number[]; reachable: number; tried: number }) | null;
  tls: (Step & { daysLeft: number | null; validTo: string | null; protocol: string | null }) | null;
  rtmp: Step | null;
  reasons: string[];
}
export interface Health {
  status: HealthStatus;
  source: "live" | "check" | "stale" | "never" | "running_check";
  checkedAt: string | null;
  tcpMs: number | null;
  reasons: string[];
  last: CheckResult | null;
}
export interface HealthPoint { at: string; status: HealthStatus; tcpMs: number | null; totalMs: number }
export interface Destination {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  mode: Mode;
  videoBitrateKbps: number | null;
  flaggedDuplicate: boolean;
  worker: Worker | null;
  health: Health | null;
}
export interface Status {
  armed: boolean;
  live: boolean;
  source: { ready: boolean; reachable: boolean; tracks: string[]; readyTime: string | null; disarmInSeconds: number | null };
  ingest: { configured: boolean; user: string; path: string; rotatedAt: string | null; server?: string };
  destinations: Destination[];
}
export interface LiveSession {
  id: number;
  startedAt: string;
  endedAt: string | null;
  endReason: string | null;
  durationSeconds: number;
  destinations: Array<{ id: string; name: string }>;
  failures: number;
}
export interface EngineEvent {
  id: number;
  at: string;
  type: string;
  destinationName: string | null;
  liveSessionId: number | null;
  message: string | null;
}

export class ApiError extends Error {
  constructor(public readonly status: number, message: string, public readonly field?: string) {
    super(message);
  }
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: "same-origin",
    headers: { "content-type": "application/json", ...(method !== "GET" ? { "x-msh-csrf": "1" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (res.status === 401 && path !== "/auth/login") window.dispatchEvent(new Event("msh:logout"));
  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    const msg = String(data.message ?? data.error ?? `Erro ${res.status}`);
    throw new ApiError(res.status, msg.charAt(0).toUpperCase() + msg.slice(1), data.field as string | undefined);
  }
  return data as T;
}

export const PRESETS: Array<{ label: string; url: string }> = [
  { label: "YouTube", url: "rtmp://a.rtmp.youtube.com/live2" },
  { label: "YouTube (RTMPS)", url: "rtmps://a.rtmps.youtube.com:443/live2" },
  { label: "Twitch", url: "rtmp://live.twitch.tv/app" },
  { label: "Facebook", url: "rtmps://live-api-s.facebook.com:443/rtmp" },
  { label: "Kick", url: "" },
  { label: "TikTok", url: "" },
  { label: "Outro", url: "" },
];

export function duration(s: number): string {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}h ${String(m).padStart(2, "0")}min` : m ? `${m}min ${String(sec).padStart(2, "0")}s` : `${sec}s`;
}

export function when(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function host(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
