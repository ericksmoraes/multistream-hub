import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { MemoryAuditRepo } from "../db/audit.js";
import { MemoryUserRepo } from "../db/users.js";
import { SecurityService } from "./security.js";
import { tmp } from "./test-helpers.js";

test("segurança: backup antigo/ausente, admin sem 2FA, auditoria adulterada e ataques de login", async () => {
  const dir = tmp();
  const users = new MemoryUserRepo(), audit = new MemoryAuditRepo();
  const svc = new SecurityService({ users, audit, tlsCertPath: join(dir, "nao-existe.crt"), backupStatusPath: join(dir, "backup.status") });
  assert.deepEqual((await svc.issues()).map((i) => i.id), ["backup_none"]);
  writeFileSync(join(dir, "backup.status"), JSON.stringify({ lastOk: new Date().toISOString(), copyFailed: false, lastError: "" }));
  assert.deepEqual(await svc.issues(), [], "tudo certo = seguro");
  writeFileSync(join(dir, "backup.status"), JSON.stringify({ lastOk: new Date(Date.now() - 40 * 3600_000).toISOString(), copyFailed: true }));
  await users.create({ username: "chefe", passwordHash: "scrypt:1:a:b", role: "admin" });
  for (let i = 0; i < 10; i++) await audit.append({ actor: "x", action: "POST /auth/login", result: "denied", details: { reason: "invalid_credentials" } });
  const ids = (await new SecurityService({ users, audit, tlsCertPath: "x", backupStatusPath: join(dir, "backup.status") }).issues()).map((i) => i.id);
  assert.deepEqual(ids, ["backup_old", "backup_copy", "admin_2fa", "login_attacks"]);
  audit.rows[0]!.actor = "outro";
  const ids2 = (await new SecurityService({ users, audit, tlsCertPath: "x", backupStatusPath: join(dir, "backup.status") }).issues()).map((i) => i.id);
  assert.ok(ids2.includes("audit_broken"));
});
