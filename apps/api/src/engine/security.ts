import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AuditRepo, UserRepo } from "../auth/types.js";

/** Avaliação de segurança mostrada como aviso no painel (o mesmo espírito do "msh doctor"). */
export interface SecurityIssue { id: string; level: "warn" | "critical"; message: string }

export class SecurityService {
  private auditCheck: { at: number; ok: boolean } | null = null;

  constructor(private readonly o: { users: UserRepo; audit: AuditRepo; tlsCertPath: string; backupStatusPath: string; now?: () => number }) {}

  async issues(): Promise<SecurityIssue[]> {
    const now = this.o.now?.() ?? Date.now();
    const out: SecurityIssue[] = [];
    try {
      const cert = new X509Certificate(readFileSync(this.o.tlsCertPath));
      const days = Math.floor((Date.parse(cert.validTo) - now) / 86_400_000);
      if (days < 0) out.push({ id: "tls_expired", level: "critical", message: "O certificado HTTPS do painel expirou (sudo msh-tls renew)" });
      else if (days < 14) out.push({ id: "tls_expiring", level: "warn", message: `O certificado HTTPS do painel vence em ${days} dia(s)` });
    } catch { /* sem certificado (desenvolvimento) */ }
    try {
      const st = JSON.parse(readFileSync(this.o.backupStatusPath, "utf8")) as { lastOk?: string; copyFailed?: boolean; lastError?: string };
      if (st.lastError) out.push({ id: "backup_failed", level: "critical", message: "O último backup falhou (sudo msh backup)" });
      else if (!st.lastOk || now - Date.parse(st.lastOk) > 36 * 3600_000) out.push({ id: "backup_old", level: "warn", message: "Nenhum backup nas últimas 36 h" });
      if (st.copyFailed) out.push({ id: "backup_copy", level: "warn", message: "A cópia do backup para fora do servidor falhou" });
    } catch { out.push({ id: "backup_none", level: "warn", message: "Nenhum backup registrado ainda (sudo msh backup)" }); }
    const admins = (await this.o.users.list()).filter((u) => u.role === "admin" && !u.disabled && !u.totpSecretEnc);
    if (admins.length) out.push({ id: "admin_2fa", level: "warn", message: `Administrador sem 2FA: ${admins.map((u) => u.username).join(", ")}` });
    if (!this.auditCheck || now - this.auditCheck.at > 10 * 60_000) this.auditCheck = { at: now, ok: (await this.o.audit.verify()).ok };
    if (!this.auditCheck.ok) out.push({ id: "audit_broken", level: "critical", message: "A auditoria foi alterada fora do sistema (msh audit verify)" });
    const since = new Date(now - 3600_000).toISOString();
    const fails = (await this.o.audit.query({ limit: 500, action: "POST /auth/login", since })).filter((r) => r.result === "denied" && (r.details as { reason?: string }).reason !== "totp_required");
    if (fails.length >= 10) out.push({ id: "login_attacks", level: "warn", message: `${fails.length} tentativas de login com falha na última hora` });
    return out;
  }
}
