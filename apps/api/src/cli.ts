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
  test --dest ID[:saida] [--dest ...] [--fonte sintetica|obs] [--perfil 720p30|1080p30|1080p60] [--duracao S]
                                 Live Test. Saídas: interno (padrão, nada sai do servidor), twitch (teste de
                                 banda, só Twitch) ou real (publica de verdade: pede para digitar o nome)
  test cancelar | test ultimo | test lista
  plataformas                    servidores das principais plataformas e onde achar a key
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
  if (cmd === "plataformas") {
    type P = { name: string; servers: Array<{ label: string; url: string }>; where: string; notes?: string };
    for (const p of (await call("GET", "/engine/platforms")) as P[]) {
      console.log(`${p.name}`);
      if (p.servers.length) for (const x of p.servers) console.log(`  ${x.label.padEnd(30)} ${x.url}`);
      else console.log("  servidor: cada conta/live tem o seu (copie da plataforma)");
      console.log(`  onde: ${p.where}${p.notes ? `\n  obs.: ${p.notes}` : ""}`);
    }
    return;
  }
  if (cmd === "test") return runTest(sub, rest);
  if (cmd === "user") return runUser(sub, rest);
  if (cmd === "audit-note" && sub) { await call("POST", "/admin/audit/note", { action: sub }); return; }
  if (cmd === "sessions") {
    if (sub === "encerrar" && rest[0]) { await call("DELETE", `/admin/sessions/${rest[0]}`); return void console.log("Sessão encerrada."); }
    type S = { id: string; username: string; ip: string | null; lastSeenAt: string; createdAt: string };
    const list = (await call("GET", "/admin/sessions")) as S[];
    if (!list.length) return void console.log("Nenhuma sessão aberta no painel.");
    for (const x of list) console.log(`${x.id}  ${x.username.padEnd(16)} ${String(x.ip ?? "-").padEnd(16)} ativa em ${new Date(x.lastSeenAt).toLocaleString("pt-BR")}`);
    return;
  }
  if (cmd === "audit") {
    if (sub === "verify") {
      const v = (await call("GET", "/admin/audit/verify")) as { ok: boolean; count: number; brokenAt: number | null };
      if (v.ok) return void console.log(`Auditoria íntegra: ${v.count} registro(s), cadeia de hashes conferida.`);
      process.exitCode = 1;
      return void console.log(`ATENÇÃO: a cadeia está quebrada no registro #${v.brokenAt}. Algum registro foi alterado ou apagado fora do sistema.`);
    }
    const f = flags(sub ? [sub, ...rest] : rest);
    const q = new URLSearchParams({ limit: String(f.limite ?? 30) });
    if (typeof f.usuario === "string") q.set("actor", f.usuario);
    if (typeof f.acao === "string") q.set("action", f.acao);
    type A = { id: number; at: string; actor: string; ip: string | null; action: string; target: string | null; result: string };
    for (const a of ((await call("GET", `/admin/audit?${q}`)) as A[]).reverse())
      console.log(`#${String(a.id).padEnd(5)} ${new Date(a.at).toLocaleString("pt-BR")}  ${a.actor.padEnd(14)} ${String(a.ip ?? "").padEnd(15)} ${a.result.padEnd(6)} ${a.action}${a.target ? ` [${a.target}]` : ""}`);
    return;
  }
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

type Report = {
  id: number; status: string; endReason: string; verdict: string; durationSeconds: number; source: string; profile: string | null;
  targets: Array<{
    name: string; output: string; mode: string | null; verdict: string; reasons: string[]; firstFrameMs: number | null;
    bitrateKbps: { min: number | null; avg: number | null; max: number | null }; fps: { avg: number | null };
    speed: { avg: number | null }; dropFrames: number; cpuPct: { avg: number | null; max: number | null };
  }>;
};
const VERDICT: Record<string, string> = { aprovado: "APROVADO", alertas: "COM ALERTAS", reprovado: "REPROVADO" };
const OUTPUT: Record<string, string> = { internal: "interno", twitch_bandwidth: "teste de banda", real: "PUBLICAÇÃO REAL" };

function printReport(r: Report): void {
  console.log(`\nTeste #${r.id}: ${VERDICT[r.verdict] ?? r.verdict} (${r.status === "completed" ? "concluído" : r.status === "cancelled" ? "cancelado" : "falhou"}: ${r.endReason})`);
  for (const t of r.targets) {
    const n = (x: number | null, u = "") => (x === null ? "–" : `${Math.round(x)}${u}`);
    console.log(`  ${t.name.padEnd(16)} ${(VERDICT[t.verdict] ?? t.verdict).padEnd(12)} ${OUTPUT[t.output]}${t.mode ? `, ${t.mode === "copy" ? "sem recodificar" : "recodificando"}` : ""}`);
    console.log(`      conexão ${t.firstFrameMs === null ? "–" : `${(t.firstFrameMs / 1000).toFixed(1)} s`} | bitrate ${n(t.bitrateKbps.min)}/${n(t.bitrateKbps.avg)}/${n(t.bitrateKbps.max)} kbps (mín/méd/máx) | fps ${n(t.fps.avg)} | velocidade ${t.speed.avg ?? "–"}x | CPU ${n(t.cpuPct.avg, "%")} | descartados ${t.dropFrames}`);
    for (const reason of t.reasons) console.log(`      - ${reason}`);
  }
}

async function ask(q: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(q, (a) => { rl.close(); resolve(a.trim()); }));
}

async function runTest(sub: string | undefined, rest: string[]): Promise<void> {
  if (sub === "cancelar") return void printReport((await call("POST", "/engine/tests/current/cancel")) as Report);
  if (sub === "ultimo") {
    const r = (await call("GET", "/engine/tests/current")) as { last: Report | null };
    return r.last ? printReport(r.last) : void console.log("Nenhum teste desde que o serviço iniciou. Veja: msh test lista");
  }
  if (sub === "lista") {
    for (const r of (await call("GET", "/engine/tests?limit=15")) as Array<Report & { startedAt: string }>)
      console.log(`#${String(r.id).padEnd(4)} ${new Date(r.startedAt).toLocaleString("pt-BR")}  ${(VERDICT[r.verdict] ?? r.verdict).padEnd(12)} ${r.targets.map((t) => t.name).join(", ")}`);
    return;
  }
  const args = sub ? [sub, ...rest] : rest;
  const dests = (await call("GET", "/engine/destinations")) as Dest[];
  const targets: Array<{ destinationId: string; output: string; confirm?: string }> = [];
  let source = "synthetic", profile = "720p30", duration = 60;
  for (let i = 0; i < args.length; i++) {
    const a = args[i], v = args[i + 1];
    if (a === "--dest" && v) {
      const [id, out = "interno"] = v.split(":");
      const d = dests.find((x) => x.id === id || x.name.toLowerCase() === id!.toLowerCase());
      if (!d) throw new Error(`destino não encontrado: ${id}`);
      const output = { interno: "internal", twitch: "twitch_bandwidth", real: "real" }[out];
      if (!output) throw new Error(`saída inválida: ${out} (use interno, twitch ou real)`);
      const t: { destinationId: string; output: string; confirm?: string } = { destinationId: d.id, output };
      if (output === "real") {
        console.log(`ATENÇÃO: o teste vai PUBLICAR DE VERDADE em ${d.name} (${d.url}). Quem segue o canal pode ver.`);
        if (!process.stdin.isTTY) throw new Error("publicação real exige confirmação interativa");
        t.confirm = await ask(`Para confirmar, digite o nome do destino (${d.name}): `);
      }
      targets.push(t);
      i++;
    } else if (a === "--fonte" && v) { source = v === "obs" ? "obs" : v === "sintetica" ? "synthetic" : v; i++; }
    else if (a === "--perfil" && v) { profile = v; i++; }
    else if (a === "--duracao" && v) { duration = Number(v); i++; }
  }
  if (!targets.length) throw new Error("informe ao menos um --dest ID[:interno|twitch|real]");
  const st = (await call("POST", "/engine/tests", { source, profile, durationSeconds: duration, targets })) as { id: number };
  console.log(`Teste #${st.id} iniciado (${source === "synthetic" ? `fonte sintética ${profile}` : "fonte OBS"}, ${duration}s). Ctrl+C cancela.`);
  let cancelled = false;
  process.once("SIGINT", () => { cancelled = true; void call("POST", "/engine/tests/current/cancel").catch(() => undefined); });
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000));
    const cur = (await call("GET", "/engine/tests/current")) as {
      current: null | { phase: string; endsAt: string | null; targets: Array<{ name: string; worker: { state: string; bitrateKbps: number | null } | null }> };
      last: Report | null;
    };
    if (!cur.current) {
      if (cur.last) printReport(cur.last);
      if (cancelled) process.exitCode = 130;
      return;
    }
    const left = cur.current.endsAt ? Math.max(0, Math.round((Date.parse(cur.current.endsAt) - Date.now()) / 1000)) : null;
    console.log(`  ${cur.current.phase === "starting" ? "preparando a fonte..." : `faltam ${left}s`}  ${cur.current.targets.map((t) => `${t.name}: ${t.worker?.state ?? "-"}${t.worker?.bitrateKbps ? ` ${t.worker.bitrateKbps} kbps` : ""}`).join(" | ")}`);
  }
}

async function readNewPassword(): Promise<string> {
  if (!process.stdin.isTTY) return (await readSecret("")).trim();
  const a = await readSecret("Senha (mínimo 12 caracteres; Enter vazio gera uma): ");
  if (!a) return "";
  const b = await readSecret("Repita a senha: ");
  if (a !== b) throw new Error("as senhas não conferem");
  return a;
}

async function runUser(sub: string | undefined, rest: string[]): Promise<void> {
  type U = { id: string; username: string; role: string; totpEnabled: boolean; disabled: boolean; locked: boolean; lastLoginAt: string | null };
  const ROLE: Record<string, string> = { admin: "admin", operator: "operador", viewer: "leitura" };
  const find = async (name: string | undefined): Promise<U> => {
    const u = ((await call("GET", "/admin/users")) as U[]).find((x) => x.username === name?.toLowerCase());
    if (!u) throw new Error(`usuário não encontrado: ${name ?? ""}`);
    return u;
  };
  const showPw = (pw: string | null) => { if (pw) console.log(`Senha gerada (mostrada só agora): ${pw}`); };
  switch (sub) {
    case undefined:
    case "list": {
      const list = (await call("GET", "/admin/users")) as U[];
      if (!list.length) return void console.log("Nenhum usuário. Crie o primeiro admin: sudo msh user add NOME --role admin");
      for (const u of list) console.log(`${u.username.padEnd(20)} ${ROLE[u.role]?.padEnd(9)} 2FA:${u.totpEnabled ? "sim" : "não"}${u.disabled ? "  DESATIVADO" : ""}${u.locked ? "  BLOQUEADO" : ""}  último login: ${u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString("pt-BR") : "nunca"}`);
      return;
    }
    case "add": {
      const f = flags(rest.slice(1));
      const password = await readNewPassword();
      const r = (await call("POST", "/admin/users", { username: rest[0], role: f.role ?? "viewer", ...(password ? { password } : {}) })) as { user: U; generatedPassword: string | null };
      console.log(`Usuário ${r.user.username} criado (${ROLE[r.user.role]}).`);
      showPw(r.generatedPassword);
      if (r.user.role === "admin") console.log("No primeiro login, o painel pede para ativar o 2FA (obrigatório para admin).");
      return;
    }
    case "role": { const u = await find(rest[0]); await call("PATCH", `/admin/users/${u.id}`, { role: rest[1] }); return void console.log("Papel alterado (vale a partir do próximo login)."); }
    case "disable": case "enable": { const u = await find(rest[0]); await call("PATCH", `/admin/users/${u.id}`, { disabled: sub === "disable" }); return void console.log(sub === "disable" ? "Usuário desativado e desconectado." : "Usuário reativado."); }
    case "unlock": { const u = await find(rest[0]); await call("PATCH", `/admin/users/${u.id}`, { unlock: true }); return void console.log("Usuário desbloqueado."); }
    case "passwd": { const u = await find(rest[0]); const r = (await call("PATCH", `/admin/users/${u.id}`, { resetPassword: true })) as { generatedPassword: string }; showPw(r.generatedPassword); return; }
    case "reset-2fa": { const u = await find(rest[0]); await call("PATCH", `/admin/users/${u.id}`, { reset2fa: true }); return void console.log("2FA removido; será pedido de novo no próximo login (admin)."); }
    case "rm": { const u = await find(rest[0]); await call("DELETE", `/admin/users/${u.id}`); return void console.log("Usuário removido."); }
  }
  throw new Error("subcomando de user desconhecido (veja: msh help)");
}

main(process.argv.slice(2)).catch((e: unknown) => {
  const msg = (e as Error).message;
  console.error(`erro: ${/fetch failed|ECONNREFUSED/.test(msg) ? "API indisponível (systemctl status msh-api)" : msg}`);
  process.exitCode = 1;
});
