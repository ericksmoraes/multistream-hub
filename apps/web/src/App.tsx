import { useEffect, useState } from "react";
import { api } from "./api";
import { Dashboard } from "./views/Dashboard";
import { Destinations } from "./views/Destinations";
import { History } from "./views/History";
import { Ingest } from "./views/Ingest";
import { LiveTest } from "./views/LiveTest";
import { Login } from "./views/Login";
import { Tally } from "./views/Tally";
import { useStatus } from "./useStatus";
import "./styles.css";

const VIEWS = [
  { id: "painel", label: "Painel" },
  { id: "destinos", label: "Destinos" },
  { id: "obs", label: "Key do OBS" },
  { id: "teste", label: "Teste" },
  { id: "historico", label: "Histórico" },
] as const;
type ViewId = (typeof VIEWS)[number]["id"];

function currentView(): ViewId {
  const h = location.hash.slice(1);
  return (VIEWS.find((v) => v.id === h)?.id ?? "painel") as ViewId;
}

export function App() {
  const [auth, setAuth] = useState<boolean | null>(null);
  useEffect(() => {
    api<{ authenticated: boolean }>("GET", "/auth/me").then((r) => setAuth(r.authenticated)).catch(() => setAuth(false));
    const out = () => setAuth(false);
    window.addEventListener("msh:logout", out);
    return () => window.removeEventListener("msh:logout", out);
  }, []);
  if (auth === null) return <p className="boot">Carregando…</p>;
  if (!auth) return <Login onLogin={() => setAuth(true)} />;
  return <Shell onLogout={() => setAuth(false)} />;
}

function Shell({ onLogout }: { onLogout: () => void }) {
  const [view, setView] = useState<ViewId>(currentView);
  const { status, connected } = useStatus();
  useEffect(() => {
    const f = () => setView(currentView());
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);

  async function logout() {
    await api("POST", "/auth/logout").catch(() => undefined);
    onLogout();
  }

  return (
    <div className="shell">
      <Tally status={status} connected={connected} />
      <nav className="nav" aria-label="Seções">
        {VIEWS.map((v) => (
          <a key={v.id} href={`#${v.id}`} aria-current={view === v.id ? "page" : undefined}>{v.label}</a>
        ))}
        <button className="link" onClick={() => void logout()}>Sair</button>
      </nav>
      <main className="main">
        {!status ? <p className="muted">Conectando ao motor…</p> : (
          <>
            {view === "painel" && <Dashboard status={status} />}
            {view === "destinos" && <Destinations status={status} />}
            {view === "obs" && <Ingest status={status} />}
            {view === "teste" && <LiveTest status={status} />}
            {view === "historico" && <History />}
          </>
        )}
      </main>
    </div>
  );
}
