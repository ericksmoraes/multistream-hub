import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { createServer as createTlsServer } from "node:tls";
import { join } from "node:path";
import { checkLink } from "./linkcheck.js";
import { tmp } from "./test-helpers.js";

/** Servidor RTMP mínimo: responde S0+S1+S2 ao C0+C1 e registra TUDO o que recebe. */
function rtmpBehavior(received: Buffer[]) {
  return (s: Socket) => {
    let buf = Buffer.alloc(0);
    let answered = false;
    s.on("data", (d: Buffer) => {
      received.push(d);
      buf = Buffer.concat([buf, d]);
      if (!answered && buf.length >= 1537) {
        answered = true;
        s.write(Buffer.concat([Buffer.from([3]), Buffer.alloc(1536 * 2)]));
      }
    });
    s.on("error", () => undefined);
  };
}

async function listen(server: Server, host = "127.0.0.1"): Promise<number> {
  await new Promise<void>((r) => server.listen(0, host, r));
  return (server.address() as AddressInfo).port;
}

async function freePort(): Promise<number> {
  const s = createServer();
  const p = await listen(s);
  await new Promise((r) => s.close(r));
  return p;
}

test("servidor RTMP saudável: todas as etapas ok; só C0+C1 são enviados (nada de key ou publish)", async () => {
  const received: Buffer[] = [];
  const srv = createServer(rtmpBehavior(received));
  const port = await listen(srv);
  const r = await checkLink(`rtmp://127.0.0.1:${port}/live2`, { timeoutMs: 2000 });
  srv.close();
  assert.equal(r.status, "healthy", JSON.stringify(r.reasons));
  assert.ok(r.dns.ok && r.tcp?.ok && r.rtmp?.ok);
  assert.equal(r.tls, null);
  assert.equal(r.tcp?.samplesMs.length, 3);
  const all = Buffer.concat(received);
  assert.equal(all.length, 1537, "apenas o handshake C0+C1");
  assert.equal(all[0], 3);
  assert.ok(!all.includes(Buffer.from("live2")) && !all.includes(Buffer.from("publish")) && !all.includes(Buffer.from("connect")));
});

test("conexão recusada => unreachable na etapa TCP", async () => {
  const r = await checkLink(`rtmp://127.0.0.1:${await freePort()}/app`, { timeoutMs: 1000 });
  assert.equal(r.status, "unreachable");
  assert.equal(r.tcp?.ok, false);
  assert.match(r.reasons[0]!, /conexão recusada/);
});

test("DNS inexistente => unreachable na etapa DNS", async () => {
  const r = await checkLink("rtmp://nao-existe.invalid/app", { timeoutMs: 3000 });
  assert.equal(r.status, "unreachable");
  assert.equal(r.dns.ok, false);
  assert.equal(r.tcp, null);
  assert.match(r.reasons[0]!, /^DNS/);
});

test("servidor que aceita e nunca responde => unreachable por timeout no RTMP, dentro do limite", async () => {
  const conns: Socket[] = [];
  const srv = createServer((s) => { conns.push(s); s.on("error", () => undefined); });
  const port = await listen(srv);
  const t0 = Date.now();
  const r = await checkLink(`rtmp://127.0.0.1:${port}/app`, { timeoutMs: 300 });
  assert.ok(Date.now() - t0 < 2000);
  conns.forEach((c) => c.destroy());
  srv.close();
  assert.equal(r.status, "unreachable");
  assert.equal(r.rtmp?.ok, false);
  assert.match(r.reasons[0]!, /não respondeu ao handshake/);
});

test("servidor que não fala RTMP (HTTP) => unreachable", async () => {
  const srv = createServer((s) => {
    s.once("data", () => s.end("HTTP/1.1 400 Bad Request\r\n\r\n"));
    s.on("error", () => undefined);
  });
  const port = await listen(srv);
  const r = await checkLink(`rtmp://127.0.0.1:${port}/app`, { timeoutMs: 1000 });
  srv.close();
  assert.equal(r.status, "unreachable");
  assert.match(r.reasons[0]!, /não fala RTMP/);
});

test("latência acima do limite => degraded", async () => {
  const srv = createServer(rtmpBehavior([]));
  const port = await listen(srv);
  const r = await checkLink(`rtmp://127.0.0.1:${port}/app`, { latencyWarnMs: -1 });
  srv.close();
  assert.equal(r.status, "degraded");
  assert.match(r.reasons.join(), /latência alta/);
});

test("só parte dos endereços do DNS responde => degraded", async () => {
  const srv = createServer(rtmpBehavior([]));
  const port = await listen(srv, "127.0.0.1"); // 127.0.0.2 não escuta
  const r = await checkLink(`rtmp://exemplo.test:${port}/app`, { timeoutMs: 1000, lookup: async () => ["127.0.0.1", "127.0.0.2"] });
  srv.close();
  assert.equal(r.status, "degraded");
  assert.match(r.reasons.join(), /só 1 de 2 endereços/);
});

// ---------- TLS (rtmps): certificados gerados na hora com openssl
let hasOpenssl = true;
try { execFileSync("openssl", ["version"]); } catch { hasOpenssl = false; }
const skipTls = !hasOpenssl && "openssl indisponível";

function cert(cn: string, days: number): { key: Buffer; cert: Buffer } {
  const d = tmp("msh-cert-");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(d, "k.pem"), "-out", join(d, "c.pem"),
    "-days", String(days), "-subj", `/CN=${cn}`, "-addext", `subjectAltName=DNS:${cn}`], { stdio: "ignore" });
  return { key: readFileSync(join(d, "k.pem")), cert: readFileSync(join(d, "c.pem")) };
}

async function rtmps(c: { key: Buffer; cert: Buffer }): Promise<{ port: number; close: () => void }> {
  const srv = createTlsServer({ key: c.key, cert: c.cert }, rtmpBehavior([]));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  return { port: (srv.address() as AddressInfo).port, close: () => srv.close() };
}
const lookupLocal = async () => ["127.0.0.1"];

test("rtmps válido: TLS ok com dias até expirar", { skip: skipTls }, async () => {
  const c = cert("live.exemplo.test", 90);
  const s = await rtmps(c);
  const r = await checkLink(`rtmps://live.exemplo.test:${s.port}/app`, { ca: c.cert, lookup: lookupLocal });
  s.close();
  assert.equal(r.status, "healthy", JSON.stringify(r.reasons));
  assert.equal(r.tls?.ok, true);
  assert.ok(r.tls!.daysLeft! >= 88);
});

test("rtmps com certificado perto de expirar => degraded", { skip: skipTls }, async () => {
  const c = cert("live.exemplo.test", 5);
  const s = await rtmps(c);
  const r = await checkLink(`rtmps://live.exemplo.test:${s.port}/app`, { ca: c.cert, lookup: lookupLocal });
  s.close();
  assert.equal(r.status, "degraded");
  assert.match(r.reasons.join(), /certificado expira em [45] dia/);
});

test("rtmps com certificado de outro nome => unreachable", { skip: skipTls }, async () => {
  const c = cert("outro.exemplo.test", 90);
  const s = await rtmps(c);
  const r = await checkLink(`rtmps://live.exemplo.test:${s.port}/app`, { ca: c.cert, lookup: lookupLocal });
  s.close();
  assert.equal(r.status, "unreachable");
  assert.match(r.reasons[0]!, /não corresponde ao nome/);
});

test("rtmps autoassinado (não confiável) => unreachable", { skip: skipTls }, async () => {
  const c = cert("live.exemplo.test", 90);
  const s = await rtmps(c);
  const r = await checkLink(`rtmps://live.exemplo.test:${s.port}/app`, { lookup: lookupLocal });
  s.close();
  assert.equal(r.status, "unreachable");
  assert.match(r.reasons[0]!, /autoassinado/);
});
