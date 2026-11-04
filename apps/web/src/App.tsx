import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, ROLE_LABEL, type Me, type Status } from "./api";
import {
  IBell, IFilm, IFlask, IGear, IHeart, IHome, IInfo, IList, ILogout, IMoon, IShield, ISun, ITargets, IUser, Logo,
} from "./icons";
import { RoleContext } from "./role";
import { useSeries } from "./useSeries";
import { useStatus } from "./useStatus";
import { About } from "./views/About";
import { Account } from "./views/Account";
import { Audit } from "./views/Audit";
import { Dashboard } from "./views/Dashboard";
import { Destinations } from "./views/Destinations";
import { HealthPage } from "./views/Health";
import { History } from "./views/History";
import { Ingest } from "./views/Ingest";
import { LiveTest } from "./views/LiveTest";
import { Login } from "./views/Login";
import { EnrollRequired } from "./views/TwoFactor";
import { Users } from "./views/Users";
import "./styles.css";

type ViewId = "painel" | "destinos" | "saude" | "teste" | "historico" | "auditoria" | "config" | "seguranca" | "conta" | "sobre";
const NAV: Array<{ id: ViewId; label: string; icon: ReactNode; admin?: boolean }> = [
  { id: "painel", label: "Dashboard", icon: <IHome /> },
  { id: "destinos", label: "Destinos", icon: <ITargets /> },
  { id: "saude", label: "Health Check", icon: <IHeart /> },
  { id: "teste", label: "Live Test", icon: <IFlask /> },
  { id: "historico", label: "Transmissões", icon: <IFilm /> },
  { id: "auditoria", label: "Logs", icon: <IList />, admin: true },
  { id: "config", label: "Configurações", icon: <IGear /> },
  { id: "seguranca", label: "Segurança", icon: <IShield />, admin: true },
  { id: "sobre", label: "Sobre", icon: <IInfo /> },
];
const ALIASES: Record<string, ViewId> = { obs: "config", usuarios: "seguranca" };

function currentView(): ViewId {
  const h = location.hash.slice(1).split("?")[0] ?? "";
  if (h in ALIASES) return ALIASES[h]!;
  return (NAV.some((n) => n.id === h) || h === "conta" ? h : "painel") as ViewId;
}

/** Tema: escuro por padrão; a escolha fica neste navegador. */
function useTheme(): [string, () => void] {
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem("msh-theme") ?? "dark"; } catch { return "dark"; }
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem("msh-theme", theme); } catch { /* sem armazenamento: só nesta sessão */ }
  }, [theme]);
  return [theme, () => setTheme((t) => (t === "dark" ? "light" : "dark"))];
}

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  useTheme();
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

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t); }, []);
  return <span className="clock num">{now.toLocaleString("pt-BR")}</span>;
}

function Topbar({ me, status, connected, onLogout }: { me: Me; status: Status | null; connected: boolean; onLogout: () => void }) {
  const [, toggle] = useTheme();
  const [menu, setMenu] = useState(false);
  const errors = status?.destinations.filter((d) => d.worker?.state === "backoff").length ?? 0;
  return (
    <header className="topbar">
      <div className="srv">
        <span className={`dot ${connected ? "dot-ok" : "dot-bad"}`} />
        <strong className={connected ? "ok" : "error"}>{connected ? "Servidor online" : "Sem conexão com o servidor"}</strong>
        <span className="muted num">{location.hostname}</span>
        {status?.live && <span className="live-pill">AO VIVO</span>}
        {status?.test && <span className="test-pill">TESTE</span>}
      </div>
      <div className="top-right">
        <Clock />
        <span className="sep" />
        <div className="usermenu">
          <button className="userbtn" onClick={() => setMenu(!menu)} aria-expanded={menu}>
            <span className="avatar"><IUser size={18} /></span>
            <span>{me.user!.username}</span>
          </button>
          {menu && (
            <div className="menu" onClick={() => setMenu(false)}>
              <span className="muted small">{ROLE_LABEL[me.user!.role]}</span>
              <a href="#conta"><IUser size={16} /> Minha conta</a>
              <button onClick={onLogout}><ILogout size={16} /> Sair</button>
            </div>
          )}
        </div>
        <span className="sep" />
        <a className="iconbtn" href="#painel" title={errors ? `${errors} destino(s) com erro` : "Sem alertas"} aria-label="Alertas">
          <IBell />{errors > 0 && <span className="bubble">{errors}</span>}
        </a>
        <button className="iconbtn" onClick={toggle} title="Alternar tema claro/escuro" aria-label="Alternar tema">
          {document.documentElement.dataset.theme === "light" ? <IMoon /> : <ISun />}
        </button>
      </div>
    </header>
  );
}

function Shell({ me, onLogout, onChange }: { me: Me; onLogout: () => void; onChange: () => void }) {
  const [view, setView] = useState<ViewId>(currentView);
  const { status, connected } = useStatus();
  const series = useSeries(status);
  const isAdmin = me.user!.role === "admin";
  useEffect(() => {
    const f = () => setView(currentView());
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);

  let page: ReactNode;
  if (view === "conta") page = <Account me={me} onChange={onChange} />;
  else if (view === "seguranca" && isAdmin) page = <Users meId={me.user!.id} />;
  else if (view === "auditoria" && isAdmin) page = <Audit />;
  else if (view === "historico") page = <History />;
  else if (view === "sobre") page = <About />;
  else if (!status) page = <p className="muted">Conectando ao motor…</p>;
  else if (view === "destinos") page = <Destinations status={status} />;
  else if (view === "saude") page = <HealthPage status={status} />;
  else if (view === "teste") page = <LiveTest status={status} />;
  else if (view === "config") page = isAdmin ? <Ingest status={status} /> : <About />;
  else page = <Dashboard status={status} series={series} user={me.user!.username} />;

  return (
    <div className="app">
      <aside className="sidebar">
        <a className="brand" href="#painel"><Logo size={42} /><span>MultiStream<br /><b>Hub</b></span></a>
        <nav aria-label="Seções">
          {NAV.filter((n) => !n.admin || isAdmin).map((n) => (
            <a key={n.id} href={`#${n.id}`} aria-current={view === n.id ? "page" : undefined}>{n.icon}<span>{n.label}</span></a>
          ))}
        </nav>
        <div className="secure-card">
          <IShield size={30} />
          <strong>Sistema seguro</strong>
          <span>HTTPS · acesso restrito por IP{me.user!.totpEnabled ? " · 2FA ativo" : ""}</span>
          <a href="#conta">Ver detalhes →</a>
        </div>
        <p className="version">MultiStream Hub v{__APP_VERSION__}</p>
      </aside>
      <div className="content">
        <Topbar me={me} status={status} connected={connected} onLogout={onLogout} />
        <main className="main">{page}</main>
      </div>
    </div>
  );
}
