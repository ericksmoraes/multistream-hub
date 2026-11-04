export type Role = "admin" | "operator" | "viewer";
export const ROLES: readonly Role[] = ["admin", "operator", "viewer"];
export const ROLE_RANK: Record<Role, number> = { viewer: 1, operator: 2, admin: 3 };

export interface User {
  id: string;
  username: string;
  passwordHash: string;
  role: Role;
  totpSecretEnc: string | null;
  totpPendingEnc: string | null;
  totpLastStep: number | null;
  disabled: boolean;
  failedLogins: number;
  lockedUntil: string | null;
  passwordChangedAt: string;
  lastLoginAt: string | null;
  createdAt: string;
}

export type UserPatch = Partial<Omit<User, "id" | "username" | "createdAt">>;

export interface UserRepo {
  count(): Promise<number>;
  list(): Promise<User[]>;
  byId(id: string): Promise<User | null>;
  byName(username: string): Promise<User | null>;
  create(u: { username: string; passwordHash: string; role: Role }): Promise<User>;
  update(id: string, patch: UserPatch): Promise<User | null>;
  remove(id: string): Promise<boolean>;
}

/** Usuário como aparece na API (sem hash nem segredos). */
export function publicUser(u: User) {
  return {
    id: u.id, username: u.username, role: u.role, totpEnabled: !!u.totpSecretEnc, disabled: u.disabled,
    locked: !!u.lockedUntil && Date.parse(u.lockedUntil) > Date.now(), lastLoginAt: u.lastLoginAt, createdAt: u.createdAt,
    passwordChangedAt: u.passwordChangedAt,
  };
}

export interface AuditEntry {
  actor: string;
  role?: string | null;
  ip?: string | null;
  action: string;
  target?: string | null;
  result: "ok" | "denied" | "error";
  details?: Record<string, unknown>;
}
export interface AuditRow extends Required<Omit<AuditEntry, "details">> {
  id: number;
  at: string;
  details: Record<string, unknown>;
  prevHash: string;
  hash: string;
}
export interface AuditQuery { limit: number; actor?: string; action?: string; since?: string; until?: string }
export interface AuditRepo {
  append(e: AuditEntry): Promise<void>;
  query(q: AuditQuery): Promise<AuditRow[]>;
  verify(): Promise<{ ok: boolean; count: number; brokenAt: number | null }>;
}
