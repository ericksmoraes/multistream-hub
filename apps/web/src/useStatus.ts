import { useEffect, useState } from "react";
import type { Status } from "./api";

/** Status ao vivo por Server-Sent Events; o navegador reconecta sozinho. */
export function useStatus(): { status: Status | null; connected: boolean } {
  const [status, setStatus] = useState<Status | null>(null);
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    const es = new EventSource("/api/engine/stream");
    es.addEventListener("status", (e) => {
      setStatus(JSON.parse((e as MessageEvent<string>).data) as Status);
      setConnected(true);
    });
    es.onerror = () => {
      setConnected(false);
      // 401 não é visível no EventSource: confere a sessão
      void fetch("/api/auth/me").then((r) => r.json()).then((m: { authenticated: boolean }) => {
        if (!m.authenticated) window.dispatchEvent(new Event("msh:logout"));
      }).catch(() => undefined);
    };
    return () => es.close();
  }, []);
  return { status, connected };
}
