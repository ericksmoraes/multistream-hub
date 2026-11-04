import { useState, type FormEvent } from "react";
import { api, ApiError } from "../api";

export function Login({ onLogin }: { onLogin: () => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("POST", "/auth/login", { token: token.trim() });
      onLogin();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível falar com a API.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <h1>MultiStream Hub</h1>
      <form onSubmit={(e) => void submit(e)}>
        <label htmlFor="token">Token de acesso</label>
        <input id="token" type="password" autoComplete="current-password" value={token} onChange={(e) => setToken(e.target.value)} autoFocus required />
        <p className="hint">
          No servidor: <code>sudo grep ADMIN_API_TOKEN /etc/multistream-hub/api.env</code>
        </p>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy || !token}>Entrar</button>
      </form>
    </main>
  );
}
