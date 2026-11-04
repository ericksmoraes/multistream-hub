import type { AdminSessions } from "../db/admin-sessions.js";
import type { SecretBox } from "../engine/crypto.js";
import { DUMMY_HASH, hashPassword, passwordProblem, randomPassword, verifyPassword } from "./password.js";
import { newTotpSecret, otpauthUri, verifyTotp } from "./totp.js";
import { ROLES, type Role, type User, type UserRepo } from "./types.js";

export class AuthError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
  }
}

export const LOCKOUT = { failures: 5, minutes: 15 };
const USERNAME = /^[a-z0-9][a-z0-9._-]{1,31}$/;

export interface LoginOk {
  token: string;
  user: User;
  mustEnroll2fa: boolean;
}

/** Regras de autenticação e de conta. A API só traduz HTTP <-> estas operações. */
export class AuthService {
  constructor(private readonly users: UserRepo, private readonly sessions: AdminSessions, private readonly box: SecretBox) {}

  async setupRequired(): Promise<boolean> {
    return (await this.users.count()) === 0;
  }

  /** Login. Não revela se o usuário existe; bloqueia o usuário após 5 erros seguidos (15 min). */
  async login(username: unknown, password: unknown, totp: unknown, ip: string | null, ua: string | null): Promise<LoginOk> {
    const invalid = () => new AuthError(401, "invalid_credentials", "usuário ou senha inválidos");
    if (typeof username !== "string" || typeof password !== "string" || password.length > 256) throw invalid();
    const u = await this.users.byName(username.trim());
    if (!u) {
      await verifyPassword(password, DUMMY_HASH); // mesmo tempo de resposta
      throw invalid();
    }
    if (u.lockedUntil && Date.parse(u.lockedUntil) > Date.now()) {
      const min = Math.ceil((Date.parse(u.lockedUntil) - Date.now()) / 60_000);
      throw new AuthError(423, "locked", `usuário bloqueado por excesso de tentativas; tente de novo em ${min} min`);
    }
    if (!(await verifyPassword(password, u.passwordHash))) {
      await this.fail(u);
      throw invalid();
    }
    if (u.disabled) throw new AuthError(403, "disabled", "usuário desativado");
    let step: number | null = null;
    if (u.totpSecretEnc) {
      if (typeof totp !== "string" || !totp.trim()) throw new AuthError(401, "totp_required", "informe o código do app autenticador");
      step = verifyTotp(this.box.decrypt(u.totpSecretEnc), totp.trim(), u.totpLastStep);
      if (step === null) {
        await this.fail(u);
        throw new AuthError(401, "totp_invalid", "código do autenticador inválido ou já usado");
      }
    }
    const now = new Date().toISOString();
    const user = (await this.users.update(u.id, { failedLogins: 0, lockedUntil: null, lastLoginAt: now, ...(step !== null ? { totpLastStep: step } : {}) }))!;
    const token = await this.sessions.create(u.id, ip, ua);
    return { token, user, mustEnroll2fa: user.role === "admin" && !user.totpSecretEnc };
  }

  private async fail(u: User): Promise<void> {
    const n = u.failedLogins + 1;
    await this.users.update(u.id, {
      failedLogins: n,
      ...(n % LOCKOUT.failures === 0 ? { lockedUntil: new Date(Date.now() + LOCKOUT.minutes * 60_000).toISOString() } : {}),
    });
  }

  validateUsername(username: unknown): string {
    if (typeof username !== "string" || !USERNAME.test(username.trim().toLowerCase()))
      throw new AuthError(400, "invalid_username", "nome de usuário: 2 a 32 caracteres, letras minúsculas, números, ponto, hífen ou sublinhado");
    return username.trim().toLowerCase();
  }

  validateRole(role: unknown): Role {
    if (!ROLES.includes(role as Role)) throw new AuthError(400, "invalid_role", "papel deve ser admin, operator ou viewer");
    return role as Role;
  }

  /** Cria usuário. Sem senha informada, gera uma aleatória (devolvida uma única vez). */
  async createUser(username: unknown, role: unknown, password?: unknown): Promise<{ user: User; generatedPassword: string | null }> {
    const name = this.validateUsername(username);
    const r = this.validateRole(role);
    let pw: string;
    let generated: string | null = null;
    if (password === undefined || password === null || password === "") pw = generated = randomPassword();
    else {
      const p = passwordProblem(password as string, name);
      if (p) throw new AuthError(400, "weak_password", p);
      pw = password as string;
    }
    if (await this.users.byName(name)) throw new AuthError(409, "exists", "já existe um usuário com esse nome");
    const user = await this.users.create({ username: name, passwordHash: await hashPassword(pw), role: r });
    return { user, generatedPassword: generated };
  }

  async changePassword(u: User, current: unknown, next: unknown, keepSessionId: string | null): Promise<void> {
    if (typeof current !== "string" || !(await verifyPassword(current, u.passwordHash))) throw new AuthError(403, "wrong_password", "senha atual incorreta");
    const p = passwordProblem(next as string, u.username);
    if (p) throw new AuthError(400, "weak_password", p);
    if (await verifyPassword(next as string, u.passwordHash)) throw new AuthError(400, "same_password", "a nova senha deve ser diferente da atual");
    await this.users.update(u.id, { passwordHash: await hashPassword(next as string), passwordChangedAt: new Date().toISOString() });
    await this.sessions.destroyUser(u.id, keepSessionId ?? undefined);
  }

  /** Admin redefine a senha de alguém: gera uma nova, encerra as sessões dele. */
  async resetPassword(u: User): Promise<string> {
    const pw = randomPassword();
    await this.users.update(u.id, { passwordHash: await hashPassword(pw), passwordChangedAt: new Date().toISOString(), failedLogins: 0, lockedUntil: null });
    await this.sessions.destroyUser(u.id);
    return pw;
  }

  async totpSetup(u: User): Promise<{ secret: string; uri: string }> {
    const secret = newTotpSecret();
    await this.users.update(u.id, { totpPendingEnc: this.box.encrypt(secret) });
    return { secret, uri: otpauthUri(secret, u.username) };
  }

  async totpEnable(u: User, code: unknown): Promise<void> {
    if (!u.totpPendingEnc) throw new AuthError(400, "no_setup", "inicie a configuração do 2FA primeiro");
    const step = verifyTotp(this.box.decrypt(u.totpPendingEnc), String(code ?? "").trim(), null);
    if (step === null) throw new AuthError(400, "totp_invalid", "código inválido: confira a hora do celular e tente de novo");
    await this.users.update(u.id, { totpSecretEnc: u.totpPendingEnc, totpPendingEnc: null, totpLastStep: step });
  }

  async totpDisable(u: User, password: unknown, code: unknown): Promise<void> {
    if (u.role === "admin") throw new AuthError(403, "required_for_admin", "o 2FA é obrigatório para administradores");
    if (!u.totpSecretEnc) return;
    if (typeof password !== "string" || !(await verifyPassword(password, u.passwordHash))) throw new AuthError(403, "wrong_password", "senha incorreta");
    if (verifyTotp(this.box.decrypt(u.totpSecretEnc), String(code ?? "").trim(), u.totpLastStep) === null)
      throw new AuthError(400, "totp_invalid", "código inválido");
    await this.users.update(u.id, { totpSecretEnc: null, totpPendingEnc: null, totpLastStep: null });
  }

  /** Impede ficar sem nenhum admin ativo. */
  async assertNotLastAdmin(u: User): Promise<void> {
    if (u.role !== "admin" || u.disabled) return;
    const admins = (await this.users.list()).filter((x) => x.role === "admin" && !x.disabled);
    if (admins.length <= 1) throw new AuthError(409, "last_admin", "este é o único administrador ativo");
  }
}
