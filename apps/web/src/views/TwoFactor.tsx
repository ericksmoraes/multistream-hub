import qrcode from "qrcode-generator";
import { useState, type FormEvent } from "react";
import { api, ApiError } from "../api";

/** Configuração do 2FA: QR code + código de confirmação. */
export function TwoFactorSetup({ onDone }: { onDone: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function start() {
    setError(null);
    try {
      setSetup(await api<{ secret: string; uri: string }>("POST", "/auth/2fa/setup", {}));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function confirm(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("POST", "/auth/2fa/enable", { code: code.trim() });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Falha ao ativar.");
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  if (!setup) return <button className="primary" onClick={() => void start()}>Configurar o app autenticador</button>;
  const qr = qrcode(0, "M");
  qr.addData(setup.uri);
  qr.make();
  return (
    <div className="twofa">
      <ol>
        <li>No celular, abra um app autenticador (Google Authenticator, Aegis, 1Password, Authy…).</li>
        <li>Leia o QR code abaixo, ou digite a chave manualmente.</li>
        <li>Digite o código de 6 dígitos que o app mostrar.</li>
      </ol>
      <img className="qr" src={qr.createDataURL(5, 2)} alt="QR code para o app autenticador" width={220} height={220} />
      <p className="muted small">Chave: <code>{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</code></p>
      <form onSubmit={(e) => void confirm(e)} className="inline">
        <label>Código
          <input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} required autoFocus />
        </label>
        <button className="primary" disabled={busy}>Ativar</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

/** Tela obrigatória para administradores sem 2FA. */
export function EnrollRequired({ username, onDone, onLogout }: { username: string; onDone: () => void; onLogout: () => void }) {
  return (
    <main className="login wide">
      <h1>Ative a verificação em duas etapas</h1>
      <p>Olá, {username}. Para administradores, o 2FA é obrigatório: além da senha, o login pede um código do celular.</p>
      <TwoFactorSetup onDone={onDone} />
      <button className="link" onClick={onLogout}>Sair</button>
    </main>
  );
}
