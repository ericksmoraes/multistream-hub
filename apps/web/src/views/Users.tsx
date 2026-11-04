import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, ROLE_LABEL, when, type PanelUser, type Role } from "../api";

interface Session { id: string; username: string; ip: string | null; userAgent: string | null; lastSeenAt: string; createdAt: string; current: boolean }

export function Users({ meId }: { meId: string }) {
  const [users, setUsers] = useState<PanelUser[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [reveal, setReveal] = useState<{ user: string; password: string } | null>(null);
  const [form, setForm] = useState({ username: "", role: "operator" as Role, password: "" });

  const load = () => {
    api<PanelUser[]>("GET", "/admin/users").then(setUsers).catch((e: Error) => setError(e.message));
    api<Session[]>("GET", "/admin/sessions").then(setSessions).catch(() => undefined);
  };
  useEffect(load, []);

  async function act(fn: () => Promise<unknown>, question?: string) {
    if (question && !confirm(question)) return;
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Falha.");
    }
    load();
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    await act(async () => {
      const r = await api<{ user: PanelUser; generatedPassword: string | null }>("POST", "/admin/users", { username: form.username, role: form.role, ...(form.password ? { password: form.password } : {}) });
      if (r.generatedPassword) setReveal({ user: r.user.username, password: r.generatedPassword });
      setForm({ username: "", role: "operator", password: "" });
    });
  }

  const patch = (u: PanelUser, body: Record<string, unknown>) => api<{ generatedPassword: string | null }>("PATCH", `/admin/users/${u.id}`, body);

  return (
    <div className="users">
      <section>
        <h2>Usuários</h2>
        {error && <p className="error" role="alert">{error}</p>}
        {reveal && (
          <div className="reveal" role="status">
            <p>Senha de <strong>{reveal.user}</strong> (mostrada só agora; entregue por um canal seguro):</p>
            <code className="big">{reveal.password}</code>
            <div><button onClick={() => setReveal(null)}>Ok, anotei</button></div>
          </div>
        )}
        <table className="list">
          <thead><tr><th>Usuário</th><th>Papel</th><th>2FA</th><th>Situação</th><th>Último login</th><th /></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>{u.username}{u.id === meId && <span className="muted small"> (você)</span>}</td>
                <td>
                  <select value={u.role} disabled={u.id === meId} aria-label={`Papel de ${u.username}`}
                    onChange={(e) => void act(() => patch(u, { role: e.target.value }), `Mudar ${u.username} para ${ROLE_LABEL[e.target.value as Role]}? Ele precisará entrar de novo.`)}>
                    {(["admin", "operator", "viewer"] as Role[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                  </select>
                </td>
                <td>{u.totpEnabled ? "Ativo" : <span className={u.role === "admin" ? "warn" : "muted"}>Não</span>}</td>
                <td>{u.disabled ? <span className="warn">Desativado</span> : u.locked ? <span className="error">Bloqueado</span> : "Ativo"}</td>
                <td className="muted">{u.lastLoginAt ? when(u.lastLoginAt) : "nunca"}</td>
                <td className="actions">
                  {u.locked && <button onClick={() => void act(() => patch(u, { unlock: true }))}>Desbloquear</button>}
                  <button onClick={() => void act(async () => { const r = await patch(u, { resetPassword: true }); if (r.generatedPassword) setReveal({ user: u.username, password: r.generatedPassword }); }, `Gerar uma senha nova para ${u.username}? As sessões dele serão encerradas.`)}>Nova senha</button>
                  {u.totpEnabled && <button onClick={() => void act(() => patch(u, { reset2fa: true }), `Remover o 2FA de ${u.username}? (use se ele perdeu o celular)`)}>Zerar 2FA</button>}
                  {u.id !== meId && <button onClick={() => void act(() => patch(u, { disabled: !u.disabled }), u.disabled ? undefined : `Desativar ${u.username}?`)}>{u.disabled ? "Reativar" : "Desativar"}</button>}
                  {u.id !== meId && <button className="danger" onClick={() => void act(() => api("DELETE", `/admin/users/${u.id}`), `Remover ${u.username} de vez?`)}>Remover</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="narrow">
        <h2>Novo usuário</h2>
        <form className="form" onSubmit={(e) => void create(e)}>
          <label>Usuário<input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value.toLowerCase() })} pattern="[a-z0-9][a-z0-9._\-]{1,31}" required />
            <small>Letras minúsculas, números, ponto, hífen ou sublinhado.</small></label>
          <label>Papel
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
              <option value="viewer">Leitura: só acompanha</option>
              <option value="operator">Operador: arma, desarma, reinicia, verifica e testa (sem publicar de verdade)</option>
              <option value="admin">Administrador: tudo, inclusive destinos, keys, usuários e auditoria</option>
            </select></label>
          <label>Senha inicial (opcional)<input type="password" autoComplete="new-password" minLength={12} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            <small>Em branco, o sistema gera uma senha forte e mostra uma única vez.</small></label>
          <div className="form-actions"><button className="primary">Criar usuário</button></div>
        </form>
      </section>
      <section>
        <h2>Sessões abertas</h2>
        <table className="list">
          <thead><tr><th>Usuário</th><th>IP</th><th>Navegador</th><th>Entrou</th><th>Última atividade</th><th /></tr></thead>
          <tbody>
            {sessions.map((s) => (
              <tr key={s.id}>
                <td>{s.username}{s.current && <span className="muted small"> (esta)</span>}</td>
                <td className="num">{s.ip ?? "–"}</td>
                <td className="muted small">{s.userAgent?.slice(0, 60) ?? "–"}</td>
                <td className="muted">{when(s.createdAt)}</td>
                <td className="muted">{when(s.lastSeenAt)}</td>
                <td className="actions">{!s.current && <button onClick={() => void act(() => api("DELETE", `/admin/sessions/${s.id}`), `Encerrar a sessão de ${s.username}?`)}>Encerrar</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
