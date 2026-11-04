import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { cpus } from "node:os";
import { log, redact } from "../log.js";
import type { Engine } from "./engine.js";
import { TEST_PATH } from "./engine.js";
import { buildFfmpegArgs, effectiveMode, targetUrl, type EffectiveMode } from "./ffmpeg-args.js";
import type { SourceState } from "./mediamtx.js";
import { detectPlatform, twitchBandwidthKey } from "./platforms.js";
import type { HistorySink, Store } from "./types.js";
import { ValidationError } from "./validate.js";
import { DestinationWorker, type WorkerSnapshot } from "./worker.js";

/**
 * Live Test (Etapa 5): valida a cadeia antes de uma live, com fonte sintética ou o OBS, e saída
 * interna (descartada), teste de banda da Twitch ou publicação real (só com confirmação explícita).
 */
export type TestSource = "synthetic" | "obs";
export type TestOutput = "internal" | "twitch_bandwidth" | "real";
export type Verdict = "aprovado" | "alertas" | "reprovado";

export const PROFILES = {
  "720p30": { width: 1280, height: 720, fps: 30, kbps: 2500 },
  "1080p30": { width: 1920, height: 1080, fps: 30, kbps: 4500 },
  "1080p60": { width: 1920, height: 1080, fps: 60, kbps: 6000 },
} as const;
export type Profile = keyof typeof PROFILES;

export const TEST_LIMITS = { minSeconds: 10, maxSeconds: 600, defaultSeconds: 60, maxTargets: 20 };

export interface TestSpecInput {
  source?: unknown;
  profile?: unknown;
  durationSeconds?: unknown;
  targets?: unknown;
}
export interface TestTarget {
  destinationId: string;
  output: TestOutput;
}
export interface TestSpec {
  source: TestSource;
  profile: Profile;
  durationSeconds: number;
  targets: TestTarget[];
}

interface Sample { kbps: number | null; fps: number | null; speed: number | null }
interface CpuMark { ticks: number; at: number }

export interface Stats { min: number | null; avg: number | null; max: number | null }
export interface TargetReport {
  destinationId: string;
  name: string;
  host: string;
  output: TestOutput;
  mode: EffectiveMode | null;
  verdict: Verdict;
  reasons: string[];
  connected: boolean;
  firstFrameMs: number | null;
  expectedKbps: number | null;
  bitrateKbps: Stats;
  fps: Stats;
  speed: Stats & { belowRealtimePct: number };
  dropFrames: number;
  dupFrames: number;
  restarts: number;
  cpuPct: { avg: number | null; max: number | null };
  samples: number;
  lastError: string | null;
}
export interface TestReport {
  id: number;
  startedAt: string;
  endedAt: string;
  status: "completed" | "cancelled" | "failed";
  endReason: string;
  source: TestSource;
  profile: Profile | null;
  durationSeconds: number;
  verdict: Verdict;
  targets: TargetReport[];
}
export interface TestStatus {
  id: number;
  phase: "starting" | "running" | "finishing";
  source: TestSource;
  profile: Profile | null;
  startedAt: string;
  endsAt: string | null;
  targets: Array<{ destinationId: string; name: string; output: TestOutput; worker: WorkerSnapshot | null }>;
}

export interface LiveTestRepo {
  create(startedAt: string): Promise<number>;
  finish(report: TestReport): Promise<void>;
  list(limit: number): Promise<TestReport[]>;
  get(id: number): Promise<TestReport | null>;
}

export class MemoryLiveTestRepo implements LiveTestRepo {
  private seq = 0;
  readonly reports: TestReport[] = [];
  async create(): Promise<number> { return ++this.seq; }
  async finish(r: TestReport): Promise<void> { this.reports.unshift(r); }
  async list(limit: number): Promise<TestReport[]> { return this.reports.slice(0, limit); }
  async get(id: number): Promise<TestReport | null> { return this.reports.find((r) => r.id === id) ?? null; }
}

// ---------------------------------------------------------------- validação

const OUTPUTS: readonly TestOutput[] = ["internal", "twitch_bandwidth", "real"];

/** Valida o pedido. Publicação real exige "confirm" igual ao nome do destino (sem isso, recusa). */
export function validateTestSpec(input: TestSpecInput, store: Store): TestSpec {
  if (typeof input !== "object" || input === null) throw new ValidationError("body", "JSON inválido");
  const source = input.source ?? "synthetic";
  if (source !== "synthetic" && source !== "obs") throw new ValidationError("source", "fonte deve ser synthetic ou obs");
  const profile = input.profile ?? "720p30";
  if (typeof profile !== "string" || !(profile in PROFILES)) throw new ValidationError("profile", `perfil deve ser ${Object.keys(PROFILES).join(", ")}`);
  const d = input.durationSeconds ?? TEST_LIMITS.defaultSeconds;
  if (typeof d !== "number" || !Number.isInteger(d) || d < TEST_LIMITS.minSeconds || d > TEST_LIMITS.maxSeconds)
    throw new ValidationError("durationSeconds", `duração entre ${TEST_LIMITS.minSeconds} e ${TEST_LIMITS.maxSeconds} segundos`);
  if (!Array.isArray(input.targets) || input.targets.length < 1 || input.targets.length > TEST_LIMITS.maxTargets)
    throw new ValidationError("targets", "escolha ao menos um destino");
  const seen = new Set<string>();
  const targets: TestTarget[] = input.targets.map((t: unknown) => {
    const x = t as { destinationId?: unknown; output?: unknown; confirm?: unknown };
    const dest = typeof x.destinationId === "string" ? store.get(x.destinationId) : undefined;
    if (!dest) throw new ValidationError("targets", "destino inexistente");
    if (seen.has(dest.id)) throw new ValidationError("targets", `${dest.name} aparece mais de uma vez`);
    seen.add(dest.id);
    const output = x.output ?? "internal";
    if (!OUTPUTS.includes(output as TestOutput)) throw new ValidationError("targets", "saída deve ser internal, twitch_bandwidth ou real");
    if (output === "twitch_bandwidth" && !detectPlatform(dest.url)?.bandwidthTest)
      throw new ValidationError("targets", `${dest.name} não é da Twitch: o teste de banda não se aplica`);
    if (output === "real" && x.confirm !== dest.name)
      throw new ValidationError("confirm", `publicar de verdade em ${dest.name} exige confirmar digitando o nome do destino`);
    return { destinationId: dest.id, output: output as TestOutput };
  });
  return { source, profile: profile as Profile, durationSeconds: d, targets };
}

// ---------------------------------------------------------------- avaliação

const WARMUP = 3; // primeiras amostras (conexão e buffer) não entram na avaliação

function stats(xs: Array<number | null>): Stats {
  const v = xs.filter((x): x is number => x !== null && Number.isFinite(x));
  if (!v.length) return { min: null, avg: null, max: null };
  const r = (n: number) => Math.round(n * 100) / 100;
  return { min: r(Math.min(...v)), avg: r(v.reduce((a, b) => a + b, 0) / v.length), max: r(Math.max(...v)) };
}

export interface EvalInput {
  output: TestOutput;
  samples: Sample[];
  connected: boolean;
  restarts: number;
  dropFrames: number;
  firstFrameMs: number | null;
  expectedKbps: number | null;
  cpu: number[];
  cores: number;
  lastError: string | null;
}

/** Regras do veredito (documentadas em ARCHITECTURE.md, Etapa 5). Função pura: testada à parte. */
export function evaluate(i: EvalInput): Pick<TargetReport, "verdict" | "reasons" | "bitrateKbps" | "fps" | "speed" | "cpuPct"> {
  const s = i.samples.slice(WARMUP);
  const bitrate = stats(s.map((x) => x.kbps));
  const fps = stats(s.map((x) => x.fps));
  const sp = s.map((x) => x.speed).filter((x): x is number => x !== null);
  const below = sp.length ? Math.round((sp.filter((x) => x < 0.98).length / sp.length) * 100) : 0;
  const speed = { ...stats(sp), belowRealtimePct: below };
  const cpuPct = { avg: stats(i.cpu).avg, max: stats(i.cpu).max };
  const fail: string[] = [];
  const warn: string[] = [];

  if (!i.connected) fail.push(`não conectou${i.lastError ? `: ${i.lastError}` : ""}`);
  if (i.connected && i.restarts > 0) fail.push(`caiu ${i.restarts} vez(es) durante o teste${i.lastError ? ` (último erro: ${i.lastError})` : ""}`);
  if (i.connected && below > 50) fail.push(`abaixo do tempo real em ${below}% do teste`);
  if (i.connected && !fail.length) {
    if (below > 10) warn.push(`velocidade abaixo do tempo real em ${below}% do teste`);
    if (i.output !== "internal" && i.expectedKbps && bitrate.avg !== null && bitrate.avg < 0.9 * i.expectedKbps)
      warn.push(`bitrate médio de ${Math.round(bitrate.avg)} kbps, abaixo de 90% do esperado (${i.expectedKbps} kbps)`);
    if (i.output !== "internal" && bitrate.min !== null && bitrate.avg && bitrate.min < 0.5 * bitrate.avg)
      warn.push(`bitrate instável (mínimo de ${Math.round(bitrate.min)} kbps)`);
    if (i.dropFrames > 0) warn.push(`${i.dropFrames} quadro(s) descartado(s)`);
    if (cpuPct.max !== null && cpuPct.max > 85 * i.cores) warn.push(`CPU alta (${Math.round(cpuPct.max)}%)`);
    if (i.firstFrameMs !== null && i.firstFrameMs > 10000) warn.push(`demorou ${(i.firstFrameMs / 1000).toFixed(1)} s para conectar`);
  }
  const verdict: Verdict = fail.length ? "reprovado" : warn.length ? "alertas" : "aprovado";
  return { verdict, reasons: [...fail, ...warn], bitrateKbps: bitrate, fps, speed, cpuPct };
}

// ---------------------------------------------------------------- execução

function procTicks(pid: number | null): number | null {
  if (!pid) return null;
  try {
    const f = readFileSync(`/proc/${pid}/stat`, "utf8");
    const parts = f.slice(f.lastIndexOf(")") + 2).split(" ");
    return Number(parts[11]) + Number(parts[12]); // utime + stime
  } catch {
    return null;
  }
}

const FONT = ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"].find((f) => existsSync(f));

export function syntheticArgs(profile: Profile, outUrl: string, font: string | null = FONT ?? null): string[] {
  const p = PROFILES[profile];
  const overlay = font
    ? ["-vf", [
      `drawtext=fontfile=${font}:text=TESTE MultiStream Hub:x=60:y=80:fontsize=${Math.round(p.height / 15)}:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=12`,
      `drawtext=fontfile=${font}:text=%{localtime}:x=60:y=${80 + Math.round(p.height / 10)}:fontsize=${Math.round(p.height / 20)}:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=10`,
    ].join(",")]
    : [];
  return [
    "-hide_banner", "-nostdin", "-loglevel", "error", "-re",
    "-f", "lavfi", "-i", `testsrc2=size=${p.width}x${p.height}:rate=${p.fps}`,
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
    ...overlay,
    "-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency", "-pix_fmt", "yuv420p",
    "-b:v", `${p.kbps}k`, "-maxrate", `${p.kbps}k`, "-bufsize", `${p.kbps * 2}k`, "-g", String(p.fps * 2),
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000",
    "-f", "flv", outUrl,
  ];
}

export interface LiveTestOptions {
  engine: Engine;
  store: Store;
  repo: LiveTestRepo;
  history?: HistorySink;
  probe: (path: string) => Promise<SourceState>;
  ffmpegPath: string;
  rtmpBase: string;      // rtmp://127.0.0.1:1935
  ingestPath: string;    // live
  sampleMs?: number;
  sourceTimeoutMs?: number;
  cores?: number;
}

interface Running {
  status: TestStatus;
  spec: TestSpec;
  workers: Map<string, DestinationWorker>;
  samples: Map<string, Sample[]>;
  cpu: Map<string, number[]>;
  cpuMark: Map<string, CpuMark>;
  bytes: Map<string, { bytes: number; at: number }>;
  connected: Set<string>;
  generator: ChildProcess | null;
  genError: string | null;
  tracks: string[];
  timer: NodeJS.Timeout | null;
  sampler: NodeJS.Timeout | null;
  ending: Promise<TestReport> | null;
  secrets: string[];
}

export class LiveTestRunner {
  private cur: Running | null = null;
  private lastReport: TestReport | null = null;
  private readonly sampleMs: number;
  private readonly cores: number;

  constructor(private readonly o: LiveTestOptions) {
    this.sampleMs = o.sampleMs ?? 1000;
    this.cores = o.cores ?? Math.max(1, cpus().length);
    o.engine.onArmStopTest(async (reason) => { await this.cancel(reason); });
  }

  status(): TestStatus | null {
    const c = this.cur;
    if (!c) return null;
    return { ...c.status, targets: c.status.targets.map((t) => ({ ...t, worker: c.workers.get(t.destinationId)?.snapshot() ?? null })) };
  }

  get last(): TestReport | null {
    return this.lastReport;
  }

  /** Inicia o teste e retorna logo; o andamento aparece em status() e o relatório no fim. */
  async start(input: TestSpecInput): Promise<TestStatus> {
    if (this.cur) throw new ValidationError("test", "já existe um teste em andamento");
    if (this.o.engine.isArmed) throw new ValidationError("test", "o motor está armado: desarme antes de testar (o teste nunca roda durante uma live)");
    const spec = validateTestSpec(input, this.o.store);
    if (spec.source === "obs" && !(await this.o.probe(this.o.ingestPath)).ready)
      throw new ValidationError("source", "o OBS não está publicando: inicie a transmissão no OBS ou use a fonte sintética");
    const startedAt = new Date().toISOString();
    const id = await this.o.repo.create(startedAt);
    const c: Running = {
      spec, workers: new Map(), samples: new Map(), cpu: new Map(), cpuMark: new Map(), bytes: new Map(), connected: new Set(),
      generator: null, genError: null, tracks: [], timer: null, sampler: null, ending: null, secrets: [],
      status: {
        id, phase: "starting", source: spec.source, profile: spec.source === "synthetic" ? spec.profile : null, startedAt, endsAt: null,
        targets: spec.targets.map((t) => ({ destinationId: t.destinationId, name: this.o.store.get(t.destinationId)!.name, output: t.output, worker: null })),
      },
    };
    this.cur = c;
    this.o.history?.event({ type: "test_started", message: `${spec.source === "synthetic" ? `fonte sintética ${spec.profile}` : "fonte OBS"}, ${spec.durationSeconds}s: ${c.status.targets.map((t) => `${t.name} (${t.output})`).join(", ")}` });
    log("info", "live test started", { id, source: spec.source, targets: c.status.targets.map((t) => ({ name: t.name, output: t.output })) });
    void this.run(c);
    return this.status()!;
  }

  async cancel(reason = "cancelado pelo operador"): Promise<TestReport | null> {
    const c = this.cur;
    if (!c) return null;
    return this.finish(c, "cancelled", reason);
  }

  private async run(c: Running): Promise<void> {
    try {
      const path = c.spec.source === "synthetic" ? TEST_PATH : this.o.ingestPath;
      if (c.spec.source === "synthetic") {
        const token = randomBytes(24).toString("base64url");
        c.secrets.push(token);
        this.o.engine.setTestPublishToken(token);
        const g = spawn(this.o.ffmpegPath, syntheticArgs(c.spec.profile, `${this.o.rtmpBase}/${TEST_PATH}?user=msh-test&pass=${token}`), { stdio: ["ignore", "ignore", "pipe"] });
        c.generator = g;
        g.stderr!.on("data", (d: Buffer) => { c.genError = redact(d.toString().trim().split("\n").pop() ?? "", c.secrets).slice(0, 300); });
        g.on("close", (code) => {
          if (this.cur === c && c.status.phase !== "finishing") void this.finish(c, "failed", `a fonte sintética parou (código ${code})${c.genError ? `: ${c.genError}` : ""}`);
        });
      }
      // espera a fonte ficar pronta no MediaMTX
      const deadline = Date.now() + (this.o.sourceTimeoutMs ?? 15000);
      let src = await this.o.probe(path);
      while (!src.ready && Date.now() < deadline && this.cur === c && c.status.phase === "starting") {
        await new Promise((r) => setTimeout(r, 300));
        src = await this.o.probe(path);
      }
      if (this.cur !== c || c.status.phase !== "starting") return;
      if (!src.ready) {
        await this.finish(c, "failed", c.spec.source === "synthetic" ? `a fonte sintética não ficou pronta${c.genError ? `: ${c.genError}` : ""}` : "o OBS parou de publicar");
        return;
      }
      c.tracks = src.tracks;

      for (const t of c.spec.targets) {
        const d = this.o.store.get(t.destinationId)!;
        const w = new DestinationWorker({
          id: d.id, name: `teste:${d.name}`, ffmpegPath: this.o.ffmpegPath,
          getSpec: () => this.specFor(c, t, `${this.o.rtmpBase}/${path}`),
          backoffBaseMs: 1000, backoffMaxMs: 4000,
        });
        c.workers.set(d.id, w);
        c.samples.set(d.id, []);
        c.cpu.set(d.id, []);
        w.start();
      }
      this.o.engine.setTestLock(c.spec.targets.some((t) => t.output !== "internal"));
      c.status.phase = "running";
      c.status.endsAt = new Date(Date.now() + c.spec.durationSeconds * 1000).toISOString();
      c.sampler = setInterval(() => this.sample(c), this.sampleMs);
      c.timer = setTimeout(() => void this.finish(c, "completed", "duração concluída"), c.spec.durationSeconds * 1000);
    } catch (e) {
      await this.finish(c, "failed", (e as Error).message);
    }
  }

  private specFor(c: Running, t: TestTarget, inputUrl: string) {
    const d = this.o.store.get(t.destinationId);
    if (!d) throw new Error("destino removido");
    const key = this.o.store.streamKey(t.destinationId);
    const mode = effectiveMode(d.mode, c.tracks);
    const outKey = t.output === "twitch_bandwidth" ? twitchBandwidthKey(key) : key;
    const args = buildFfmpegArgs({
      inputUrl, targetUrl: targetUrl(d.url, outKey), mode, discard: t.output === "internal",
      hasAudio: c.tracks.length === 0 || c.tracks.some((x) => /audio|opus|g711|lpcm|mp3/i.test(x)),
      ...(d.videoBitrateKbps !== undefined ? { videoBitrateKbps: d.videoBitrateKbps } : {}),
    });
    return { args, secrets: [key, outKey, ...c.secrets], mode };
  }

  private sample(c: Running): void {
    const now = Date.now();
    for (const [id, w] of c.workers) {
      const s = w.snapshot();
      if (s.state !== "running") { c.bytes.delete(id); c.cpuMark.delete(id); continue; }
      c.connected.add(id);
      // bitrate instantâneo a partir do total enviado (o "bitrate" do FFmpeg é média acumulada).
      // O progresso chega a cada ~2 s: só calcula quando o total muda, sobre o intervalo real.
      let kbps: number | null = null;
      const prev = c.bytes.get(id);
      if (s.totalBytes === null) kbps = s.bitrateKbps;
      else if (!prev) c.bytes.set(id, { bytes: s.totalBytes, at: now });
      else if (s.totalBytes > prev.bytes) {
        kbps = ((s.totalBytes - prev.bytes) * 8) / (now - prev.at);
        c.bytes.set(id, { bytes: s.totalBytes, at: now });
      }
      c.samples.get(id)!.push({ kbps, fps: s.fps, speed: s.speed });
      const ticks = procTicks(s.pid);
      const m = c.cpuMark.get(id);
      if (ticks !== null) {
        if (m && now > m.at) c.cpu.get(id)!.push(Math.round(((ticks - m.ticks) / 100 / ((now - m.at) / 1000)) * 100));
        c.cpuMark.set(id, { ticks, at: now });
      }
    }
  }

  private finish(c: Running, status: TestReport["status"], reason: string): Promise<TestReport> {
    if (c.ending) return c.ending;
    c.ending = (async () => {
      c.status.phase = "finishing";
      if (c.timer) clearTimeout(c.timer);
      if (c.sampler) clearInterval(c.sampler);
      const snaps = new Map([...c.workers].map(([id, w]) => [id, w.snapshot()]));
      await Promise.all([...c.workers.values()].map((w) => w.stop()));
      if (c.generator && c.generator.exitCode === null) {
        c.generator.kill("SIGTERM");
        await new Promise((r) => { c.generator!.once("close", r); setTimeout(r, 3000).unref(); });
      }
      this.o.engine.setTestPublishToken(null);
      this.o.engine.setTestLock(false);

      const prof = c.spec.source === "synthetic" ? PROFILES[c.spec.profile] : null;
      const targets: TargetReport[] = c.spec.targets.map((t) => {
        const d = this.o.store.get(t.destinationId);
        const s = snaps.get(t.destinationId);
        const mode = s?.mode ?? null;
        const expectedKbps = mode === "transcode" ? (d?.videoBitrateKbps ?? 6000) + 160 : prof ? prof.kbps + 128 : null;
        const ev = evaluate({
          output: t.output, samples: c.samples.get(t.destinationId) ?? [], connected: c.connected.has(t.destinationId),
          restarts: s?.restarts ?? 0, dropFrames: s?.dropFrames ?? 0, firstFrameMs: s?.firstFrameMs ?? null, expectedKbps,
          cpu: c.cpu.get(t.destinationId) ?? [], cores: this.cores, lastError: s?.lastError ?? null,
        });
        let host = "";
        try { host = d ? new URL(d.url).host : ""; } catch { /* ignora */ }
        return {
          destinationId: t.destinationId, name: d?.name ?? "(removido)", host, output: t.output, mode, expectedKbps,
          connected: c.connected.has(t.destinationId), firstFrameMs: s?.firstFrameMs ?? null,
          dropFrames: s?.dropFrames ?? 0, dupFrames: s?.dupFrames ?? 0, restarts: s?.restarts ?? 0,
          samples: Math.max(0, (c.samples.get(t.destinationId)?.length ?? 0) - WARMUP), lastError: s?.lastError ?? null,
          ...ev,
        };
      });
      const order: Verdict[] = ["aprovado", "alertas", "reprovado"];
      const verdict: Verdict = status === "failed" ? "reprovado"
        : targets.reduce<Verdict>((acc, t) => (order.indexOf(t.verdict) > order.indexOf(acc) ? t.verdict : acc), "aprovado");
      const report: TestReport = {
        id: c.status.id, startedAt: c.status.startedAt, endedAt: new Date().toISOString(), status, endReason: reason,
        source: c.spec.source, profile: c.status.profile, durationSeconds: c.spec.durationSeconds, verdict, targets,
      };
      // nenhuma key em relatório: as mensagens do FFmpeg já vêm mascaradas pelo worker
      await this.o.repo.finish(report).catch((e: Error) => log("error", "live test save failed", { error: e.message }));
      this.o.history?.event({ type: "test_finished", message: `${verdict} (${status}: ${reason})` });
      log("info", "live test finished", { id: report.id, status, reason, verdict });
      this.lastReport = report;
      if (this.cur === c) this.cur = null;
      return report;
    })();
    return c.ending;
  }

  list(limit: number): Promise<TestReport[]> {
    return this.o.repo.list(limit);
  }
  get(id: number): Promise<TestReport | null> {
    return this.o.repo.get(id);
  }
}
