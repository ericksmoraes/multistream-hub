import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";

/** Senhas: scrypt (N=2^15) assíncrono para não travar o processo. Formato "scrypt:N:salt:hash". */
const N = 32768;
function scrypt(pw: string, salt: Buffer, len: number, o: ScryptOptions): Promise<Buffer> {
  return new Promise((res, rej) => scryptCb(pw, salt, len, o, (e, k) => (e ? rej(e) : res(k))));
}
const OPTS = (n: number): ScryptOptions => ({ N: n, r: 8, p: 1, maxmem: 128 * n * 8 * 2 });

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const h = await scrypt(pw.normalize("NFKC"), salt, 32, OPTS(N));
  return `scrypt:${N}:${salt.toString("base64url")}:${h.toString("base64url")}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, n, salt, hash] = stored.split(":");
  if (alg !== "scrypt" || !n || !salt || !hash) return false;
  const exp = Buffer.from(hash, "base64url");
  const got = await scrypt(pw.normalize("NFKC"), Buffer.from(salt, "base64url"), exp.length, OPTS(Number(n)));
  return got.length === exp.length && timingSafeEqual(got, exp);
}

/** Hash fixo para gastar o mesmo tempo quando o usuário não existe (não revela quem existe). */
export const DUMMY_HASH = "scrypt:32768:AAAAAAAAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const COMMON = new Set([
  "123456789012", "senha1234567", "password1234", "qwertyuiopas", "abcdefghijkl", "000000000000", "111111111111",
  "123123123123", "iloveyou1234", "admin1234567", "multistream1", "multistreamhub", "senhasenha12", "trocar123456",
]);

/** Política: 12 a 128 caracteres; não comum; não igual/contendo o usuário; não repetitiva. Retorna o problema ou null. */
export function passwordProblem(pw: string, username: string): string | null {
  if (typeof pw !== "string" || pw.length < 12) return "a senha deve ter pelo menos 12 caracteres";
  if (pw.length > 128) return "a senha deve ter no máximo 128 caracteres";
  const low = pw.toLowerCase();
  if (COMMON.has(low)) return "senha muito comum";
  if (username && low.includes(username.toLowerCase())) return "a senha não pode conter o nome de usuário";
  if (new Set(pw).size < 5) return "a senha precisa de mais variedade de caracteres";
  return null;
}

export function randomPassword(): string {
  return randomBytes(18).toString("base64url");
}
