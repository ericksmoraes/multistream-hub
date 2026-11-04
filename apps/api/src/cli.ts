/**
 * msh — linha de comando do motor (Etapa 2, até o painel da Etapa 3).
 * Instalado como /usr/local/sbin/msh (root); lê ADMIN_API_TOKEN de /etc/multistream-hub/api.env.
 * Stream keys de destino são lidas de forma oculta (ou da entrada padrão), nunca de argumentos.
 */
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { loadConfig } from "./config.js";

const cfg = loadConfig();
const base = `http://127.0.0.1:${cfg.port}`;

const HELP = `Uso: msh <comando>

  status                         estado da fonte, do motor e de cada destino
  arm | disarm                   arma/desarma a transmissão para os destinos
  check [ID]                     Link Health Check (DNS, TCP, TLS, RTMP) de um destino ou de todos
  ingest rotate                  gera uma NOVA key para o OBS (a antiga deixa de valer)
  dest list                      lista destinos (sem as keys)
  dest add --name N --url URL [--mode auto|copy|transcode] [--bitrate KBPS] [--disabled]
                                 pede a stream key de forma oculta (ou lê da entrada padrão)
  dest key ID                    troca a stream key de um destino
  dest set ID [--name N] [--url URL] [--mode M] [--bitrate KBPS]
  dest enable ID | dest disable ID | dest rm ID | dest restart ID
  history                        últimas lives (início, duração, destinos, falhas)
`;

async function call(method: string, path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${cfg.adminToken}`, "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const d = data as { message?: string; error?: string } | null;
    throw new Error(`${res.status} ${d?.message ?? d?.error ?? ""}`.trim());
  }
  return data;
}

function flags(args: string[]): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith("--")) continue;
    const next = args[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      out[a.slice(2)] = next;
      i++;
    } else out[a.slice(2)] = true;
  }
  return out;
}

async function readSecret(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) {
    let s = "";
    for await (const c of process.stdin as AsyncIterable<Buffer>) s += c.toString("utf8");
    return s.trim();
  }
  return new Promise((resolve) => {
    process.stderr.write(prompt);
    const muted = new Writable({ write: (_c, _e, cb) => cb() }); // não ecoa o que é digitado
    const rl = createInterface({ input: process.stdin, output: muted, terminal: true });
    rl.on("line", (l) => {
      rl.close();
      process.stderr.write("\n");
      resolve(l.trim());
    });
  });
}

type Health = {
  status: string; source: string; reasons: string[]; tcpMs: number | null;
  last: null | {
    dns: { ok: boolean; ms: number | null; addresses: string[]; error?: string };
    tcp: null | { ok: boolean; ms: number | null; reachable: number; tried: number; error?: string };
    tls: null | { ok: boolean; ms: number | null; daysLeft: number | null; error?: string };
    rtmp: null | { ok: boolean; ms: number | null; error?: string };
  };
};
const HEALTH: Record<string, string> = { healthy: "OK", degraded: "ALERTA", unreachable: "FALHA", unknown: "?" };
type Dest = {
  id: string; name: string; url: string; enabled: boolean; mode: string; flaggedDuplicate?: boolean; health?: Health | null;
  worker: null | { state: string; mode: string | null; fps: number | null; bitrateKbps: number | null; restarts: number; uptimeSeconds: number; lastError: string | null; nextRetryInMs: number | null };
};
type Status = {
  armed: boolean; live: boolean;
  source: { ready: boolean; reachable: boolean; tracks: string[]; disarmInSeconds: number | null };
  ingest: { configured: boolean; user: string; path: string; rotatedAt: string | null };
  destinations: Dest[];
};

function printStatus(s: Status): void {
  const src = !s.source.reachable ? "MediaMTX inacessível" : s.source.ready ? `ONLINE (${s.source.tracks.join(", ")})` : "offline";
  console.log(`Fonte (OBS): ${src}`);
  console.log(`Key do OBS:  ${s.ingest.configured ? `configurada (${s.ingest.rotatedAt})` : "NÃO configurada — rode: msh ingest rotate"}`);
  console.log(`Motor:       ${s.armed ? "ARMADO" : "desarmado"}${s.live ? " — AO VIVO (live.lock ativo)" : ""}`);
  if (s.source.disarmInSeconds !== null) console.log(`             sem fonte: desarma em ${s.source.disarmInSeconds}s`);
  console.log(`Destinos (${s.destinations.length}):`);
  for (const d of s.destinations) {
    const w = d.worker;
    const st = d.flaggedDuplicate ? "DUPLICADO" : !d.enabled ? "desabilitado" : !w ? "parado" : w.state;
    let extra = "";
    if (w?.state === "running") extra = ` ${w.mode} ${w.bitrateKbps ?? "?"} kbps${w.fps ? ` ${w.fps} fps` : ""} no ar há ${w.uptimeSeconds}s`;
    if (w?.state === "backoff") extra = ` nova tentativa em ${Math.ceil((w.nextRetryInMs ?? 0) / 1000)}s`;
    if (w && w.restarts) extra += ` (reinícios: ${w.restarts})`;
    const hl = d.health ? `link:${HEALTH[d.health.status] ?? d.health.status}` : "";
    console.log(`  ${d.id}  ${d.name.padEnd(16)} ${st.padEnd(12)} ${hl.padEnd(12)} ${d.url}${extra}`);
    if (d.health && d.health.status !== "healthy" && d.health.reasons.length) console.log(`      link: ${d.health.reasons.join("; ")}`);
    if (w && w.state !== "running" && w.lastError) console.log(`      último erro: ${w.lastError}`);
  }
}

function destBody(f: Record<string, string | true>): Record<string, unknown> {
  const b: Record<string, unknown> = {};
  if (typeof f.name === "string") b.name = f.name;
  if (typeof f.url === "string") b.url = f.url;
  if (typeof f.mode === "string") b.mode = f.mode;
  if (typeof f.bitrate === "string") b.videoBitrateKbps = Number(f.bitrate);
  return b;
}

async function main(argv: string[]): Promise<void> {
  const [cmd, sub, ...rest] = argv;
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") return void console.log(HELP);
  if (!cfg.adminToken) throw new Error("ADMIN_API_TOKEN não definido (rode como root: sudo msh ...)");

  if (cmd === "status") return printStatus((await call("GET", "/engine/status")) as Status);
  if (cmd === "check") {
    const target = sub;
    const show = (name: string, h: Health) => {
      const L = h.last;
      const step = (label: string, x: { ok: boolean; ms: number | null; error?: string } | null, extra = "") =>
        x ? `${label} ${x.ok ? "ok" : "FALHOU"}${x.ms !== null ? ` ${x.ms} ms` : ""}${extra}${x.error ? ` (${x.error})` : ""}` : null;
      console.log(`${name.padEnd(16)} ${HEALTH[h.status] ?? h.status}${h.source === "live" ? " (no ar: sem sondagem)" : ""}`);
      if (L && h.source !== "live") {
        const parts = [
          step("DNS", L.dns, L.dns.addresses.length ? ` [${L.dns.addresses.join(", ")}]` : ""),
          step("TCP", L.tcp, L.tcp && L.tcp.tried > 1 ? ` (${L.tcp.reachable}/${L.tcp.tried} endereços)` : ""),
          step("TLS", L.tls, L.tls?.daysLeft != null ? `, certificado vale mais ${L.tls.daysLeft} dias` : ""),
          step("RTMP", L.rtmp),
        ].filter(Boolean);
        console.log(`    ${parts.join(" | ")}`);
      }
      if (h.reasons.length && h.status !== "healthy") console.log(`    motivo: ${h.reasons.join("; ")}`);
    };
    if (target) {
      const r = (await call("POST", `/engine/destinations/${target}/check`)) as { health: Health };
      const d = ((await call("GET", "/engine/destinations")) as Dest[]).find((x) => x.id === target);
      return show(d?.name ?? target, r.health);
    }
    console.log("Verificando todos os destinos (pode levar alguns segundos)...");
    for (const d of (await call("POST", "/engine/check")) as Array<{ name: string; health: Health }>) show(d.name, d.health);
    return;
  }
  if (cmd === "arm") {
    const st = (await call("GET", "/engine/status")) as Status;
    const bad = st.destinations.filter((d) => d.enabled && !d.flaggedDuplicate && d.health?.status === "unreachable");
    if (bad.length && !rest.includes("--yes") && sub !== "--yes") {
      console.log(`Atenção: ${bad.map((d) => d.name).join(", ")} não está(ão) alcançável(is) na última verificação.`);
      if (!process.stdin.isTTY) throw new Error("use 'msh arm --yes' para armar mesmo assim");
      const ans = await new Promise<string>((resolve) => {
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        rl.question("Armar mesmo assim? [s/N] ", (a) => { rl.close(); resolve(a); });
      });
      if (!/^s(im)?$/i.test(ans.trim())) return void console.log("Cancelado.");
    }
  }
  if (cmd === "arm" || cmd === "disarm") {
    const s = (await call("POST", `/engine/${cmd}`)) as Status;
    if (cmd === "arm" && !s.source.ready) console.log("Armado. Os destinos começam assim que o OBS publicar.");
    return printStatus(s);
  }
  if (cmd === "history") {
    type S = { startedAt: string; endedAt: string | null; durationSeconds: number; destinations: Array<{ name: string }>; failures: number; endReason: string | null };
    const list = (await call("GET", "/engine/history/sessions?limit=15")) as S[];
    if (!list.length) return void console.log("Nenhuma live registrada.");
    for (const s of list) {
      const dur = s.endedAt ? `${Math.floor(s.durationSeconds / 60)}min ${s.durationSeconds % 60}s` : "NO AR";
      console.log(`${new Date(s.startedAt).toLocaleString("pt-BR")}  ${dur.padEnd(10)} falhas: ${String(s.failures).padEnd(3)} ${s.destinations.map((d) => d.name).join(", ")}${s.endReason ? `  (${s.endReason})` : ""}`);
    }
    return;
  }
  if (cmd === "ingest" && sub === "rotate") {
    const r = (await call("POST", "/engine/ingest/rotate")) as { user: string; key: string };
    console.log("Nova key do OBS gerada (a anterior deixou de valer).\n");
    console.log("No OBS: Configurações > Transmissão > Serviço: Personalizado");
    console.log(`  Servidor:            ${cfg.publicRtmpUrl}`);
    console.log(`  Chave de transmissão: ${cfg.ingestPath}?user=${r.user}&pass=${r.key}\n`);
    console.log("Guarde agora: esta key não será mostrada de novo.");
    return;
  }
  if (cmd === "dest") {
    const f = flags(rest);
    const id = rest[0] && !rest[0].startsWith("--") ? rest[0] : undefined;
    switch (sub) {
      case "list":
        return printStatus((await call("GET", "/engine/status")) as Status);
      case "add": {
        const streamKey = await readSecret("Stream key do destino (não aparece na tela): ");
        const b = { ...destBody(f), streamKey, ...(f.disabled ? { enabled: false } : {}) };
        const d = (await call("POST", "/engine/destinations", b)) as Dest;
        return void console.log(`Destino criado: ${d.id} (${d.name})`);
      }
      case "key": {
        if (!id) throw new Error("informe o ID");
        const streamKey = await readSecret("Nova stream key (não aparece na tela): ");
        await call("PATCH", `/engine/destinations/${id}`, { streamKey });
        return void console.log("Stream key atualizada.");
      }
      case "set":
        if (!id) throw new Error("informe o ID");
        await call("PATCH", `/engine/destinations/${id}`, destBody(f));
        return void console.log("Destino atualizado.");
      case "enable":
      case "disable":
        if (!id) throw new Error("informe o ID");
        await call("PATCH", `/engine/destinations/${id}`, { enabled: sub === "enable" });
        return void console.log(`Destino ${sub === "enable" ? "habilitado" : "desabilitado"}.`);
      case "rm":
        if (!id) throw new Error("informe o ID");
        await call("DELETE", `/engine/destinations/${id}`);
        return void console.log("Destino removido.");
      case "restart":
        if (!id) throw new Error("informe o ID");
        await call("POST", `/engine/destinations/${id}/restart`);
        return void console.log("Destino reiniciado.");
    }
  }
  console.error(HELP);
  process.exitCode = 2;
}

main(process.argv.slice(2)).catch((e: unknown) => {
  const msg = (e as Error).message;
  console.error(`erro: ${/fetch failed|ECONNREFUSED/.test(msg) ? "API indisponível (systemctl status msh-api)" : msg}`);
  process.exitCode = 1;
});
