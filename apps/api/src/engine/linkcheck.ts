import { randomBytes } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP, Socket, connect as netConnect } from "node:net";
import { performance } from "node:perf_hooks";
import { connect as tlsConnect, type TLSSocket } from "node:tls";

/**
 * Link Health Check: verifica se um destino é alcançável SEM publicar nada.
 * Etapas: DNS -> TCP -> TLS (só rtmps) -> handshake RTMP (C0/C1 -> S0/S1) e desconecta.
 * Nunca envia app, stream key nem comandos RTMP (connect/publish): só os 1537 bytes do C0+C1.
 */
export type HealthStatus = "healthy" | "degraded" | "unreachable" | "unknown";

export interface StepResult {
  ok: boolean;
  ms: number | null;
  error?: string;
}
export interface CheckResult {
  status: HealthStatus;
  checkedAt: string;
  totalMs: number;
  target: { host: string; port: number; tls: boolean };
  dns: StepResult & { addresses: string[] };
  tcp: (StepResult & { samplesMs: number[]; reachable: number; tried: number }) | null;
  tls: (StepResult & { daysLeft: number | null; validTo: string | null; protocol: string | null }) | null;
  rtmp: StepResult | null;
  /** Motivos de Degraded/Unreachable, em português. */
  reasons: string[];
}

export interface CheckOptions {
  timeoutMs?: number;
  latencyWarnMs?: number;
  certWarnDays?: number;
  samples?: number;
  /** Para testes: resolvedor e CAs extras. */
  lookup?: (host: string) => Promise<string[]>;
  ca?: string | Buffer;
}

const C1_SIZE = 1536;

class StepError extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise<T>((_, rej) => { t = setTimeout(() => rej(new StepError(`${what}: sem resposta em ${ms} ms`)), ms); }),
  ]);
}

const TLS_ERRORS: Record<string, string> = {
  CERT_HAS_EXPIRED: "certificado expirado",
  ERR_TLS_CERT_ALTNAME_INVALID: "certificado não corresponde ao nome do servidor",
  DEPTH_ZERO_SELF_SIGNED_CERT: "certificado autoassinado (não confiável)",
  SELF_SIGNED_CERT_IN_CHAIN: "cadeia com certificado autoassinado (não confiável)",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "não foi possível validar a cadeia do certificado",
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: "emissor do certificado desconhecido",
  CERT_NOT_YET_VALID: "certificado ainda não é válido",
};

function netError(e: unknown): string {
  const err = e as NodeJS.ErrnoException;
  if (err instanceof StepError) return err.message;
  switch (err.code) {
    case "ECONNREFUSED": return "conexão recusada";
    case "ETIMEDOUT": return "tempo esgotado";
    case "EHOSTUNREACH": case "ENETUNREACH": return "rede/host inalcançável";
    case "ECONNRESET": return "conexão encerrada pelo servidor";
    case "ENOTFOUND": return "nome não encontrado no DNS";
    case "EAI_AGAIN": return "falha temporária de DNS";
  }
  if (err.code && TLS_ERRORS[err.code]) return TLS_ERRORS[err.code]!;
  return err.code ? `${err.code}: ${err.message}` : err.message;
}

function tcpConnect(host: string, port: number, timeoutMs: number): Promise<{ socket: Socket; ms: number }> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const s = netConnect({ host, port });
    const timer = setTimeout(() => { s.destroy(); reject(new StepError(`TCP: sem resposta em ${timeoutMs} ms`)); }, timeoutMs);
    s.once("connect", () => { clearTimeout(timer); resolve({ socket: s, ms: performance.now() - t0 }); });
    s.once("error", (e) => { clearTimeout(timer); s.destroy(); reject(e); });
  });
}

function tlsHandshake(socket: Socket, servername: string, timeoutMs: number, ca?: string | Buffer): Promise<{ tls: TLSSocket; ms: number }> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const s = tlsConnect({ socket, servername: isIP(servername) ? undefined : servername, rejectUnauthorized: true, ...(ca ? { ca } : {}) });
    const timer = setTimeout(() => { s.destroy(); reject(new StepError(`TLS: sem resposta em ${timeoutMs} ms`)); }, timeoutMs);
    s.once("secureConnect", () => { clearTimeout(timer); resolve({ tls: s, ms: performance.now() - t0 }); });
    s.once("error", (e) => { clearTimeout(timer); s.destroy(); reject(e); });
  });
}

/** Envia C0+C1 e espera S0+S1. Não envia mais nada. */
function rtmpHandshake(s: Socket | TLSSocket, timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    let got = Buffer.alloc(0);
    const done = (e?: Error) => {
      clearTimeout(timer);
      s.removeAllListeners("data");
      if (e) reject(e);
      else resolve(performance.now() - t0);
    };
    const timer = setTimeout(() => done(new StepError(`RTMP: o servidor não respondeu ao handshake em ${timeoutMs} ms`)), timeoutMs);
    s.on("data", (d: Buffer) => {
      got = Buffer.concat([got, d]);
      if (got[0] !== 3) return done(new StepError("RTMP: o servidor respondeu, mas não fala RTMP"));
      if (got.length >= 1 + C1_SIZE) done();
    });
    s.once("close", () => done(new StepError("RTMP: o servidor fechou a conexão durante o handshake")));
    s.once("error", (e) => done(e));
    const c1 = randomBytes(1 + C1_SIZE);
    c1[0] = 3; // C0: versão 3
    c1.fill(0, 1, 9); // C1: timestamp 0 + 4 bytes zero
    s.write(c1);
  });
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}
const r1 = (n: number) => Math.round(n * 10) / 10;

export function parseTarget(url: string): { host: string; port: number; tls: boolean } {
  const u = new URL(url);
  const tls = u.protocol === "rtmps:";
  const host = u.hostname.replace(/^\[|\]$/g, "");
  return { host, port: u.port ? Number(u.port) : tls ? 443 : 1935, tls };
}

export async function checkLink(url: string, o: CheckOptions = {}): Promise<CheckResult> {
  const timeoutMs = o.timeoutMs ?? 5000;
  const warnMs = o.latencyWarnMs ?? 300;
  const certWarnDays = o.certWarnDays ?? 14;
  const samples = o.samples ?? 3;
  const started = performance.now();
  const target = parseTarget(url);
  const reasons: string[] = [];
  const res: CheckResult = {
    status: "unknown", checkedAt: new Date().toISOString(), totalMs: 0, target,
    dns: { ok: false, ms: null, addresses: [] }, tcp: null, tls: null, rtmp: null, reasons,
  };
  const finish = (status: HealthStatus) => {
    res.status = status;
    res.totalMs = r1(performance.now() - started);
    return res;
  };

  // 1) DNS
  const t0 = performance.now();
  try {
    const addrs = isIP(target.host)
      ? [target.host]
      : await withTimeout(o.lookup ? o.lookup(target.host) : dnsLookup(target.host, { all: true }).then((a) => a.map((x) => x.address)), timeoutMs, "DNS");
    if (!addrs.length) throw new StepError("DNS: nenhum endereço");
    res.dns = { ok: true, ms: r1(performance.now() - t0), addresses: [...new Set(addrs)].slice(0, 8) };
  } catch (e) {
    res.dns = { ok: false, ms: r1(performance.now() - t0), addresses: [], error: netError(e) };
    reasons.push(`DNS: ${netError(e).replace(/^DNS: /, "")}`);
    return finish("unreachable");
  }

  // 2) TCP: tenta até 4 endereços; mede a latência no primeiro que responde
  const tried = res.dns.addresses.slice(0, 4);
  let reachable = 0;
  let firstOk: string | null = null;
  let tcpErr: string | undefined;
  await Promise.all(tried.map(async (a) => {
    try {
      const { socket } = await tcpConnect(a, target.port, timeoutMs);
      socket.destroy();
      reachable++;
      firstOk ??= a;
    } catch (e) {
      tcpErr ??= netError(e);
    }
  }));
  if (!firstOk) {
    res.tcp = { ok: false, ms: null, samplesMs: [], reachable: 0, tried: tried.length, ...(tcpErr ? { error: tcpErr } : {}) };
    reasons.push(`TCP ${target.port}: ${tcpErr ?? "falhou"}`);
    return finish("unreachable");
  }
  const addr: string = firstOk;
  const sampleMs: number[] = [];
  let live: Socket | null = null;
  for (let i = 0; i < samples; i++) {
    try {
      const { socket, ms } = await tcpConnect(addr, target.port, timeoutMs);
      sampleMs.push(r1(ms));
      if (i === samples - 1) live = socket; // a última conexão segue para TLS/RTMP
      else socket.destroy();
    } catch (e) {
      tcpErr = netError(e);
    }
  }
  if (!live) {
    try { live = (await tcpConnect(addr, target.port, timeoutMs)).socket; } catch (e) {
      res.tcp = { ok: false, ms: null, samplesMs: sampleMs, reachable, tried: tried.length, error: netError(e) };
      reasons.push(`TCP ${target.port}: conexão instável (${netError(e)})`);
      return finish("unreachable");
    }
  }
  const tcpMs = sampleMs.length ? median(sampleMs) : null;
  res.tcp = { ok: true, ms: tcpMs, samplesMs: sampleMs, reachable, tried: tried.length };
  if (reachable < tried.length) reasons.push(`só ${reachable} de ${tried.length} endereços do DNS responderam`);
  if (sampleMs.length < samples) reasons.push("conexão TCP instável (amostras falharam)");
  if (tcpMs !== null && tcpMs > warnMs) reasons.push(`latência alta: ${tcpMs} ms (limite ${warnMs} ms)`);

  let sock: Socket | TLSSocket = live;
  try {
    // 3) TLS
    if (target.tls) {
      try {
        const { tls, ms } = await tlsHandshake(live, target.host, timeoutMs, o.ca);
        const cert = tls.getPeerCertificate();
        const validTo = cert?.valid_to ? new Date(cert.valid_to) : null;
        const daysLeft = validTo ? Math.floor((validTo.getTime() - Date.now()) / 86_400_000) : null;
        res.tls = { ok: true, ms: r1(ms), daysLeft, validTo: validTo?.toISOString() ?? null, protocol: tls.getProtocol() };
        if (daysLeft !== null && daysLeft < certWarnDays) reasons.push(`certificado expira em ${daysLeft} dia(s)`);
        sock = tls;
      } catch (e) {
        res.tls = { ok: false, ms: null, daysLeft: null, validTo: null, protocol: null, error: netError(e) };
        reasons.push(`TLS: ${netError(e).replace(/^TLS: /, "")}`);
        return finish("unreachable");
      }
    }
    // 4) RTMP
    try {
      res.rtmp = { ok: true, ms: r1(await rtmpHandshake(sock, timeoutMs)) };
    } catch (e) {
      res.rtmp = { ok: false, ms: null, error: netError(e) };
      reasons.push(netError(e));
      return finish("unreachable");
    }
  } finally {
    sock.destroy();
    live.destroy();
  }
  return finish(reasons.length ? "degraded" : "healthy");
}
