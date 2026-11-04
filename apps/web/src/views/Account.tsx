import { useState, type FormEvent } from "react";
import { api, ApiError, ROLE_LABEL, when, type Me } from "../api";
import { TwoFactorSetup } from "./TwoFactor";

export function Account({ me, onChange }: { me: Me; onChange: () => void }) {
  const u = me.user!;
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [off, setOff] = useState({ password: "", code: "" });

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    if (next !== repeat) return setMsg({ ok: false, text: "As senhas novas não conferem." });
    try {
      await api("POST", "/auth/password", { current, next });
      setMsg({ ok: true, text: "Senha alterada. As outras sessões foram encerradas." });
      setCurrent(""); setNext(""); setRepeat("");
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiError ? err.message : "Falha ao alterar." });
    }
  }
  async function disable2fa(e: FormEvent) {
    e.preventDefault();
    try {
      await api("POST", "/auth/2fa/disable", off);
      onChange();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    }
  }

  return (
    <div className="account">
      <section className="narrow">
        <h2>Minha conta</h2>
        <p>{u.username}, {ROLE_LABEL[u.role]}. Último acesso: {u.lastLoginAt ? when(u.lastLoginAt) : "agora"}.</p>
        {me.session && <p className="muted small">A sessão encerra após {me.session.idleMinutes} min sem uso ou {me.session.maxHours} h no total.</p>}
      </section>
      <section className="narrow">
        <h2>Trocar senha</h2>
        <form className="form" onSubmit={(e) => void changePassword(e)}>
          <label>Senha atual<input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required /></label>
          <label>Nova senha<input type="password" autoComplete="new-password" minLength={12} value={next} onChange={(e) => setNext(e.target.value)} required />
            <small>Mínimo de 12 caracteres. Uma frase longa é mais forte e mais fácil de lembrar.</small></label>
          <label>Repita a nova senha<input type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} required /></label>
          {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.text}</p>}
          <div className="form-actions"><button className="primary">Alterar senha</button></div>
        </form>
      </section>
      <section className="narrow">
        <h2>Verificação em duas etapas</h2>
        {u.totpEnabled ? (
          u.role === "admin" ? <p>Ativa. Obrigatória para administradores.</p> : (
            <form className="form" onSubmit={(e) => void disable2fa(e)}>
              <p>Ativa. Para desativar, confirme com a senha e um código do app.</p>
              <label>Senha<input type="password" value={off.password} onChange={(e) => setOff({ ...off, password: e.target.value })} required /></label>
              <label>Código<input inputMode="numeric" maxLength={6} value={off.code} onChange={(e) => setOff({ ...off, code: e.target.value })} required /></label>
              <div className="form-actions"><button className="danger">Desativar 2FA</button></div>
            </form>
          )
        ) : (
          <>
            <p>Desativada. Recomendado ativar: protege a conta mesmo se a senha vazar.</p>
            <TwoFactorSetup onDone={onChange} />
          </>
        )}
      </section>
    </div>
  );
}
