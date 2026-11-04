import { useCallback, useEffect, useState } from "react";
import { api, ROLE_LABEL, type Me } from "./api";
import { RoleContext } from "./role";
import { Account } from "./views/Account";
import { Audit } from "./views/Audit";
import { Dashboard } from "./views/Dashboard";
import { Destinations } from "./views/Destinations";
import { History } from "./views/History";
import { Ingest } from "./views/Ingest";
import { LiveTest } from "./views/LiveTest";
import { Login } from "./views/Login";
import { Tally } from "./views/Tally";
import { EnrollRequired } from "./views/TwoFactor";
import { Users } from "./views/Users";
import { useStatus } from "./useStatus";
import "./styles.css";

const VIEWS = [
  { id: "painel", label: "Painel" },
  { id: "destinos", label: "Destinos" },
  { id: "obs", label: "Key do OBS", admin: true },
  { id: "teste", label: "Teste" },
  { id: "historico", label: "Histórico" },
  { id: "usuarios", label: "Usuários", admin: true },
  { id: "auditoria", label: "Auditoria", admin: true },
  { id: "conta", label: "Minha conta" },
] as const;
type ViewId = (typeof VIEWS)[number]["id"];

function currentView(): ViewId {
  const h = location.hash.slice(1);
  return (VIEWS.find((v) => v.id === h)?.id ?? "painel") as ViewId;
}

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const refresh = useCallback(() => {
    api<Me>("GET", "/auth/me").then(setMe).catch(() => setMe({ authenticated: false, setupRequired: false }));
  }, []);
  useEffect(() => {
    refresh();
    const out = () => refresh();
    window.addEventListener("msh:logout", out);
    return () => window.removeEventListener("msh:logout", out);
  }, [refresh]);

  async function logout() {
    await api("POST", "/auth/logout").catch(() => undefined);
    refresh();
  }

  if (!me) return <p className="boot">Carregando…</p>;
  if (!me.authenticated || !me.user) return <Login setupRequired={me.setupRequired} onLogin={refresh} />;
  if (me.mustEnroll2fa) return <EnrollRequired username={me.user.username} onDone={refresh} onLogout={() => void logout()} />;
  return (
    <RoleContext.Provider value={me.user.role}>
      <Shell me={me} onLogout={() => void logout()} onChange={refresh} />
    </RoleContext.Provider>
  );
}

function Shell({ me, onLogout, onChange }: { me: Me; onLogout: () => void; onChange: () => void }) {
  const [view, setView] = useState<ViewId>(currentView);
  const { status, connected } = useStatus();
  const isAdmin = me.user!.role === "admin";
  useEffect(() => {
    const f = () => setView(currentView());
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);
  const visible = VIEWS.filter((v) => !("admin" in v) || isAdmin);

  return (
    <div className="shell">
      <Tally status={status} connected={connected} />
      <nav className="nav" aria-label="Seções">
        {visible.map((v) => (
          <a key={v.id} href={`#${v.id}`} aria-current={view === v.id ? "page" : undefined}>{v.label}</a>
        ))}
        <span className="who muted small">{me.user!.username} · {ROLE_LABEL[me.user!.role]}</span>
        <button className="link" onClick={onLogout}>Sair</button>
      </nav>
      <main className="main">
        {view === "conta" ? <Account me={me} onChange={onChange} />
          : view === "usuarios" && isAdmin ? <Users meId={me.user!.id} />
          : view === "auditoria" && isAdmin ? <Audit />
          : view === "historico" ? <History />
          : !status ? <p className="muted">Conectando ao motor…</p>
          : view === "destinos" ? <Destinations status={status} />
          : view === "obs" && isAdmin ? <Ingest status={status} />
          : view === "teste" ? <LiveTest status={status} />
          : <Dashboard status={status} />}
      </main>
    </div>
  );
}
