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
import { AudienceSettings } from "./views/AudienceSettings";
import { AiSettings } from "./views/AiSettings";
import { Clips } from "./views/Clips";
import { Publish } from "./views/Publish";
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

type ViewId = "painel" | "destinos" | "saude" | "teste" | "corte" | "publicacao" | "historico" | "auditoria" | "config" | "seguranca" | "conta" | "sobre";
const IScissors = () => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M20 4L8.1 15.9M14.5 14.5L20 20M8.1 8.1L12 12" /></svg>;
const ISend = () => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d="M22 2L11 13" /><path d="M22 2l-7 20-4-9-9-4z" /></svg>;
const NAV: Array<{ id: ViewId; label: string; icon: ReactNode; admin?: boolean; badge?: string }> = [
  { id: "painel", label: "Dashboard", icon: <IHome /> },
  { id: "destinos", label: "Destinos", icon: <ITargets /> },
  { id: "saude", label: "Health Check", icon: <IHeart /> },
  { id: "teste", label: "Live Test", icon: <IFlask /> },
  { id: "corte", label: "Corte Automático", icon: <IScissors />, badge: "BETA" },
  { id: "publicacao", label: "Publ. Automática", icon: <ISend /> },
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

/** IP local e IP de internet do servidor. */
function ServerIps() {
  const [ips, setIps] = useState<{ localIps: string[]; publicIp: string | null } | null>(null);
  useEffect(() => { api<{ localIps: string[]; publicIp: string | null }>("GET", "/engine/server").then(setIps).catch(() => undefined); }, []);
  if (!ips) return <span className="muted num">{location.hostname}</span>;
  return (
    <span className="ips muted num">
      <span title="IP na rede local">Local {ips.localIps[0] ?? location.hostname}</span>
      {ips.publicIp && <span title="IP de internet do servidor"> · Internet {ips.publicIp}</span>}
    </span>
  );
}

/** Aviso pequeno no canto superior direito, por 5 s, quando a avaliação de segurança encontra problemas. */
function SecurityToast() {
  const [issues, setIssues] = useState<Array<{ id: string; level: string; message: string }>>([]);
  const [show, setShow] = useState(false);
  useEffect(() => {
    let last = "";
    const check = () => api<{ secure: boolean; issues: Array<{ id: string; level: string; message: string }> }>("GET", "/engine/security").then((r) => {
      const sig = r.issues.map((i) => i.id).join(",");
      if (!r.secure && sig !== last) { setIssues(r.issues); setShow(true); }
      last = sig;
    }).catch(() => undefined);
    void check();
    const t = setInterval(() => void check(), 5 * 60_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!show) return;
    const t = setTimeout(() => setShow(false), 5000);
    return () => clearTimeout(t);
  }, [show, issues]);
  if (!show || !issues.length) return null;
  const critical = issues.some((i) => i.level === "critical");
  return (
    <div className={`toast ${critical ? "toast-bad" : "toast-warn"}`} role="alert">
      <IShield size={22} />
      <div>
        <strong>{critical ? "Sistema inseguro" : "Atenção à segurança"}</strong>
        <ul>{issues.slice(0, 3).map((i) => <li key={i.id}>{i.message}</li>)}</ul>
      </div>
      <button className="iconbtn sm" onClick={() => setShow(false)} aria-label="Fechar">×</button>
    </div>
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
        <ServerIps />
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
  else if (view === "publicacao") page = <Publish />;
  else if (view === "sobre") page = <About />;
  else if (!status) page = <p className="muted">Conectando ao motor…</p>;
  else if (view === "destinos") page = <Destinations status={status} />;
  else if (view === "saude") page = <HealthPage status={status} />;
  else if (view === "teste") page = <LiveTest status={status} />;
  else if (view === "corte") page = <Clips status={status} />;
  else if (view === "config") page = isAdmin ? <div className="config-page"><AiSettings /><Ingest status={status} /><AudienceSettings /></div> : <About />;
  else page = <Dashboard status={status} series={series} user={me.user!.username} />;

  return (
    <div className="app">
      <aside className="sidebar">
        <a className="brand" href="#painel"><Logo size={42} /><span>MultiStream<br /><b>Hub</b></span></a>
        <nav aria-label="Seções">
          {NAV.filter((n) => !n.admin || isAdmin).map((n) => (
            <a key={n.id} href={`#${n.id}`} aria-current={view === n.id ? "page" : undefined}>{n.icon}<span>{n.label}</span>{n.badge && <em className="beta">{n.badge}</em>}</a>
          ))}
        </nav>
        <p className="version">MultiStream Hub v{__APP_VERSION__}</p>
      </aside>
      <div className="content">
        <Topbar me={me} status={status} connected={connected} onLogout={onLogout} />
        <main className="main">{page}</main>
        <SecurityToast />
      </div>
    </div>
  );
}
