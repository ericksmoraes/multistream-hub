import { useEffect, useState } from "react";
import { api, when } from "../api";

interface Row { id: number; at: string; actor: string; role: string | null; ip: string | null; action: string; target: string | null; result: "ok" | "denied" | "error"; details: Record<string, unknown> }

const NAMES: Array<[RegExp, string]> = [
  [/^POST \/auth\/login$/, "Login"], [/^POST \/auth\/logout$/, "Logout"], [/^POST \/auth\/password$/, "Troca de senha"],
  [/^POST \/auth\/2fa\/setup$/, "Iniciou configuração do 2FA"], [/^POST \/auth\/2fa\/enable$/, "Ativou 2FA"], [/^POST \/auth\/2fa\/disable$/, "Desativou 2FA"],
  [/^POST \/engine\/arm$/, "Armou o motor"], [/^POST \/engine\/disarm$/, "Desarmou o motor"],
  [/^POST \/engine\/destinations$/, "Criou destino"], [/^PATCH \/engine\/destinations\/:id$/, "Alterou destino"],
  [/^DELETE \/engine\/destinations\/:id$/, "Removeu destino"], [/^POST \/engine\/destinations\/:id\/restart$/, "Reiniciou destino"],
  [/^POST \/engine\/ingest\/rotate$/, "Nova key do OBS"], [/^POST \/engine\/tests$/, "Iniciou Live Test"],
  [/^POST \/engine\/tests\/current\/cancel$/, "Cancelou Live Test"], [/check$/, "Verificou link"],
  [/^POST \/admin\/users$/, "Criou usuário"], [/^PATCH \/admin\/users\/:id$/, "Alterou usuário"], [/^DELETE \/admin\/users\/:id$/, "Removeu usuário"],
  [/^DELETE \/admin\/sessions\/:id$/, "Encerrou sessão"], [/^POST \/admin\/audit\/note$/, "Trocou o token da CLI"], [/^GET \/admin\/audit\.csv$/, "Exportou auditoria"],
  [/^service\.start$/, "Serviço iniciado"], [/^audit\.prune$/, "Retenção da auditoria"],
];
const nice = (a: string) => NAMES.find(([re]) => re.test(a))?.[1] ?? a;
const RESULT: Record<Row["result"], string> = { ok: "ok", denied: "negado", error: "erro" };
const REASON: Record<string, string> = {
  invalid_credentials: "senha incorreta ou usuário inexistente", totp_required: "pediu o código 2FA", totp_invalid: "código 2FA inválido",
  locked: "usuário bloqueado", disabled: "usuário desativado", csrf: "origem inválida",
};

export function Audit() {
  const [rows, setRows] = useState<Row[]>([]);
  const [actor, setActor] = useState("");
  const [verify, setVerify] = useState<{ ok: boolean; count: number; brokenAt: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    const q = new URLSearchParams({ limit: "300", ...(actor ? { actor } : {}) });
    api<Row[]>("GET", `/admin/audit?${q}`).then(setRows).catch((e: Error) => setError(e.message));
  };
  useEffect(load, []);

  return (
    <section>
      <div className="section-head">
        <h2>Auditoria</h2>
        <div className="form-actions">
          <button onClick={() => void api<typeof verify>("GET", "/admin/audit/verify").then(setVerify)}>Conferir integridade</button>
          <a className="button" href="/api/admin/audit.csv?limit=100000" download>Exportar CSV</a>
        </div>
      </div>
      {verify && (verify.ok
        ? <p className="ok" role="status">Íntegra: {verify.count} registros, cadeia de hashes conferida.</p>
        : <p className="error" role="alert">Cadeia quebrada no registro #{verify.brokenAt}: algum registro foi alterado ou apagado fora do sistema.</p>)}
      <form className="inline filters" onSubmit={(e) => { e.preventDefault(); load(); }}>
        <label>Usuário<input value={actor} onChange={(e) => setActor(e.target.value)} placeholder="todos" /></label>
        <button>Filtrar</button>
      </form>
      {error && <p className="error">{error}</p>}
      <table className="list audit">
        <thead><tr><th>#</th><th>Quando</th><th>Quem</th><th>IP</th><th>Ação</th><th>Alvo</th><th>Resultado</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className={`r-${r.result}`}>
              <td className="num muted">{r.id}</td>
              <td className="num">{when(r.at)}</td>
              <td>{r.actor}</td>
              <td className="num muted">{r.ip ?? ""}</td>
              <td title={r.action}>{nice(r.action)}</td>
              <td className="muted small">{r.target ?? ""}</td>
              <td>{RESULT[r.result]}{typeof r.details.reason === "string" ? `: ${REASON[r.details.reason] ?? r.details.reason}` : typeof r.details.status === "number" && r.result !== "ok" ? ` (${r.details.status})` : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
