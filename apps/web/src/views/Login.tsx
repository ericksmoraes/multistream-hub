import { useState, type FormEvent } from "react";
import { api, ApiError, type Me } from "../api";

export function Login({ setupRequired, onLogin }: { setupRequired: boolean; onLogin: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [needTotp, setNeedTotp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api<Me>("POST", "/auth/login", { username: username.trim(), password, ...(needTotp ? { totp: totp.trim() } : {}) });
      onLogin();
    } catch (err) {
      if (err instanceof ApiError && /informe o código/i.test(err.message)) {
        setNeedTotp(true);
      } else setError(err instanceof ApiError ? err.message : "Não foi possível falar com a API.");
      setTotp("");
    } finally {
      setBusy(false);
    }
  }

  if (setupRequired)
    return (
      <main className="login">
        <h1>MultiStream Hub</h1>
        <p>Nenhum usuário cadastrado ainda. No servidor, crie o primeiro administrador:</p>
        <pre className="cmd">sudo msh user add SEU_NOME --role admin</pre>
        <p className="hint">Depois recarregue esta página. No primeiro login o painel pede para ativar a verificação em duas etapas.</p>
      </main>
    );

  return (
    <main className="login">
      <h1>MultiStream Hub</h1>
      <form onSubmit={(e) => void submit(e)}>
        {!needTotp ? (
          <>
            <label htmlFor="user">Usuário</label>
            <input id="user" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus required />
            <label htmlFor="pw">Senha</label>
            <input id="pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </>
        ) : (
          <>
            <label htmlFor="totp">Código do app autenticador</label>
            <input id="totp" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={totp} onChange={(e) => setTotp(e.target.value)} autoFocus required />
            <p className="hint">Abra o app (Google Authenticator, Aegis ou similar) e digite os 6 dígitos.</p>
          </>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{needTotp ? "Confirmar" : "Entrar"}</button>
        {needTotp && <button type="button" className="link" onClick={() => { setNeedTotp(false); setPassword(""); }}>Voltar</button>}
      </form>
    </main>
  );
}
