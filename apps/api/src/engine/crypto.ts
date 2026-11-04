import { createCipheriv, createDecipheriv, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/** Criptografia de stream keys em repouso: AES-256-GCM. Formato "v1:<iv>:<tag>:<dados>" (base64url). */
export class SecretBox {
  private readonly key: Buffer;
  constructor(keyHex: string) {
    if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) throw new Error("chave de criptografia inválida (esperado 64 hex)");
    this.key = Buffer.from(keyHex, "hex");
  }
  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const data = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), data.toString("base64url")].join(":");
  }
  /**
   * Impressão do par URL + key para detectar destinos duplicados sem guardar a key em claro
   * (o texto cifrado usa IV aleatório e não serve para comparar). HMAC com subchave derivada.
   */
  fingerprint(url: string, streamKey: string): string {
    const sub = createHmac("sha256", this.key).update("msh-destination-fingerprint-v1").digest();
    return createHmac("sha256", sub).update(`${url}\n${streamKey}`).digest("base64url");
  }
  decrypt(box: string): string {
    const [v, iv, tag, data] = box.split(":");
    if (v !== "v1" || !iv || !tag || data === undefined) throw new Error("formato de segredo inválido");
    const d = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]).toString("utf8");
  }
}

const SCRYPT = { N: 16384, r: 8, p: 1 } as const;

/** Hash da stream key de ingestão (scrypt). Formato "scrypt:<salt>:<hash>". */
export function hashKey(key: string): string {
  const salt = randomBytes(16);
  const h = scryptSync(key, salt, 32, SCRYPT);
  return `scrypt:${salt.toString("base64url")}:${h.toString("base64url")}`;
}

export function verifyKey(key: string, stored: string): boolean {
  const [alg, salt, hash] = stored.split(":");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64url");
  const got = scryptSync(key, Buffer.from(salt, "base64url"), expected.length, SCRYPT);
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** Key aleatória para o OBS: 32 caracteres [A-Za-z0-9] (~190 bits). */
export function generateIngestKey(): string {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  while (out.length < 32) {
    for (const b of randomBytes(48)) {
      if (b < 248 && out.length < 32) out += abc[b % abc.length]; // 248 = 4*62: sem viés
    }
  }
  return out;
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
