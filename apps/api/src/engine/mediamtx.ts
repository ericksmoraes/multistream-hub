/** Estado da fonte (OBS) segundo a API local do MediaMTX. */
export interface SourceState {
  ready: boolean;
  tracks: string[];
  readyTime: string | null;
  reachable: boolean;
  /** Total recebido do OBS (para medir o bitrate de entrada). */
  bytesReceived?: number;
}

export type SourceProbe = () => Promise<SourceState>;

export function mediamtxProbe(apiUrl: string, path: string, timeoutMs = 2000): SourceProbe {
  return async () => {
    try {
      const res = await fetch(`${apiUrl}/v3/paths/get/${encodeURIComponent(path)}`, { signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 404) return { ready: false, tracks: [], readyTime: null, reachable: true };
      if (!res.ok) return { ready: false, tracks: [], readyTime: null, reachable: false };
      const j = (await res.json()) as { ready?: boolean; tracks?: unknown; readyTime?: string | null; bytesReceived?: number };
      const tracks = Array.isArray(j.tracks) ? j.tracks.filter((t): t is string => typeof t === "string") : [];
      return { ready: j.ready === true, tracks, readyTime: j.readyTime ?? null, reachable: true, ...(typeof j.bytesReceived === "number" ? { bytesReceived: j.bytesReceived } : {}) };
    } catch {
      return { ready: false, tracks: [], readyTime: null, reachable: false };
    }
  };
}
