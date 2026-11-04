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
  speed: number | null;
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
  platform: string | null;
  audienceChannel: string | null;
}
export interface Status {
  armed: boolean;
  live: boolean;
  liveSince: string | null;
  paused?: boolean;
  pausedSince?: string | null;
  ai?: { provider: string; autoClip: boolean; recording: boolean };
  source: { ready: boolean; reachable: boolean; tracks: string[]; readyTime: string | null; disarmInSeconds: number | null;
    bitrateKbps?: number | null; fps?: number | null; width?: number | null; height?: number | null };
  ingest: { configured: boolean; user: string; path: string; rotatedAt: string | null; server?: string };
  destinations: Destination[];
  test: TestStatus | null;
  audience?: AudienceSnapshot;
}
export interface AudienceSnapshot {
  total: number | null;
  counted: number;
  updatedAt: string | null;
  destinations: Array<{ destinationId: string; name: string; platform: string | null; viewers: number | null; status: "ok" | "offline" | "unsupported" | "no_channel" | "no_credentials" | "error"; message?: string }>;
}
export const fmtViewers = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${(n / 1000).toFixed(1)}K` : n.toLocaleString("pt-BR"));
export type TestOutput = "internal" | "twitch_bandwidth" | "real";
export type Verdict = "aprovado" | "alertas" | "reprovado";
export interface TestStatus {
  id: number;
  phase: "starting" | "running" | "finishing";
  source: "synthetic" | "obs";
  profile: string | null;
  startedAt: string;
  endsAt: string | null;
  targets: Array<{ destinationId: string; name: string; output: TestOutput; worker: Worker | null }>;
}
type Stats = { min: number | null; avg: number | null; max: number | null };
export interface TestReport {
  id: number;
  startedAt: string;
  endedAt: string;
  status: "completed" | "cancelled" | "failed";
  endReason: string;
  source: "synthetic" | "obs";
  profile: string | null;
  durationSeconds: number;
  verdict: Verdict;
  targets: Array<{
    destinationId: string; name: string; host: string; output: TestOutput; mode: "copy" | "transcode" | null;
    verdict: Verdict; reasons: string[]; connected: boolean; firstFrameMs: number | null; expectedKbps: number | null;
    bitrateKbps: Stats; fps: Stats; speed: Stats & { belowRealtimePct: number };
    dropFrames: number; dupFrames: number; restarts: number; cpuPct: { avg: number | null; max: number | null };
  }>;
}
export interface Platform {
  id: string;
  name: string;
  servers: Array<{ label: string; url: string }>;
  where: string;
  notes?: string;
  bandwidthTest?: boolean;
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

export type Role = "admin" | "operator" | "viewer";
export const ROLE_LABEL: Record<Role, string> = { admin: "Administrador", operator: "Operador", viewer: "Leitura" };
export const can = (role: Role, need: Role) => ({ viewer: 1, operator: 2, admin: 3 })[role] >= ({ viewer: 1, operator: 2, admin: 3 })[need];
export interface PanelUser {
  id: string;
  username: string;
  role: Role;
  totpEnabled: boolean;
  disabled: boolean;
  locked: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}
export interface Me {
  authenticated: boolean;
  setupRequired: boolean;
  user?: PanelUser;
  mustEnroll2fa?: boolean;
  session?: { idleMinutes: number; maxHours: number };
}
