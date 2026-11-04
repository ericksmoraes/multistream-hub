import { useEffect, useRef, useState } from "react";
import type { Status } from "./api";

export interface Point { t: number; bitrate: number; upload: number; running: number; errors: number }

/** Guarda amostras do status ao vivo (a cada 5 s, até 2 h) para os gráficos do painel. */
export function useSeries(status: Status | null): Point[] {
  const [points, setPoints] = useState<Point[]>([]);
  const last = useRef(0);
  useEffect(() => {
    if (!status) return;
    const now = Date.now();
    if (now - last.current < 5000) return;
    last.current = now;
    const run = status.destinations.filter((d) => d.worker?.state === "running");
    const rates = run.map((d) => d.worker!.bitrateKbps ?? 0);
    const p: Point = {
      t: now,
      bitrate: rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length / 1000 : 0,
      upload: rates.reduce((a, b) => a + b, 0) / 1000,
      running: run.length,
      errors: status.destinations.filter((d) => d.worker?.state === "backoff").length,
    };
    setPoints((xs) => [...xs.filter((x) => now - x.t < 2 * 3600_000), p]);
  }, [status]);
  return points;
}
