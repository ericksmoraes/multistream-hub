import { log } from "../log.js";
import { checkLink, type CheckOptions, type CheckResult, type HealthStatus } from "./linkcheck.js";
import type { HistorySink, Store } from "./types.js";

export interface HealthPoint {
  at: string;
  status: HealthStatus;
  tcpMs: number | null;
  totalMs: number;
}

/** Persistência das verificações (PostgreSQL ou memória). */
export interface HealthRepo {
  save(destinationId: string, r: CheckResult): Promise<void>;
  latest(): Promise<Map<string, CheckResult>>;
  history(destinationId: string, hours: number): Promise<HealthPoint[]>;
}

export class MemoryHealthRepo implements HealthRepo {
  readonly rows: Array<{ id: string; r: CheckResult }> = [];
  async save(id: string, r: CheckResult) { this.rows.push({ id, r }); }
  async latest() {
    const m = new Map<string, CheckResult>();
    for (const x of this.rows) m.set(x.id, x.r);
    return m;
  }
  async history(id: string, hours: number) {
    const since = Date.now() - hours * 3600_000;
    return this.rows.filter((x) => x.id === id && Date.parse(x.r.checkedAt) >= since)
      .map((x) => ({ at: x.r.checkedAt, status: x.r.status, tcpMs: x.r.tcp?.ms ?? null, totalMs: x.r.totalMs }));
  }
}

export interface HealthOptions {
  store: Store;
  repo: HealthRepo;
  history?: HistorySink;
  isRunning: (destinationId: string) => boolean;
  intervalSeconds: number;
  staleSeconds: number;
  concurrency: number;
  check: CheckOptions;
  /** Para testes. */
  checker?: (url: string, o: CheckOptions) => Promise<CheckResult>;
}

/** Saúde efetiva de um destino, como aparece na API e no painel. */
export interface DestinationHealth {
  status: HealthStatus;
  /** "live": está transmitindo agora; "check": última verificação; "stale"/"never": desconhecido. */
  source: "live" | "check" | "stale" | "never" | "running_check";
  checkedAt: string | null;
  tcpMs: number | null;
  reasons: string[];
  last: CheckResult | null;
}

/**
 * Executa as verificações: periódicas (com espalhamento) e sob demanda. No máximo N ao mesmo tempo;
 * cada etapa tem timeout próprio, então um destino travado não segura os outros nem o motor.
 * Destinos que estão transmitindo não são sondados: o envio em curso já prova o link.
 */
export class HealthMonitor {
  private latest = new Map<string, CheckResult>();
  private inflight = new Map<string, Promise<CheckResult | null>>();
  private active = 0;
  private waiting: Array<() => void> = [];
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private readonly checker: (url: string, o: CheckOptions) => Promise<CheckResult>;

  constructor(private readonly o: HealthOptions) {
    this.checker = o.checker ?? checkLink;
  }

  async start(): Promise<void> {
    this.latest = await this.o.repo.latest();
    const loop = () => {
      if (this.stopped) return;
      void this.checkDue().finally(() => {
        if (!this.stopped) this.timer = setTimeout(loop, 15_000);
      });
    };
    this.timer = setTimeout(loop, 3_000);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** Verifica os destinos cuja última verificação passou do intervalo (ou que nunca foram verificados). */
  async checkDue(): Promise<void> {
    const now = Date.now();
    const due = this.o.store.list().filter((d) => {
      if (this.o.isRunning(d.id)) return false;
      const l = this.latest.get(d.id);
      return !l || now - Date.parse(l.checkedAt) >= this.o.intervalSeconds * 1000;
    });
    await Promise.all(due.map((d) => this.checkOne(d.id)));
  }

  /** Verifica todos agora (os que estão no ar ficam de fora). */
  async checkAll(): Promise<void> {
    await Promise.all(this.o.store.list().filter((d) => !this.o.isRunning(d.id)).map((d) => this.checkOne(d.id)));
  }

  /** Verifica um destino; chamadas repetidas enquanto ele está em andamento recebem o mesmo resultado. */
  checkOne(id: string): Promise<CheckResult | null> {
    const cur = this.inflight.get(id);
    if (cur) return cur;
    const p = this.run(id).finally(() => this.inflight.delete(id));
    this.inflight.set(id, p);
    return p;
  }

  /** Destino mudou de URL ou foi removido: o resultado antigo deixa de valer. */
  forget(id: string): void {
    this.latest.delete(id);
  }

  private async slot(): Promise<() => void> {
    if (this.active >= this.o.concurrency) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    return () => {
      this.active--;
      this.waiting.shift()?.();
    };
  }

  private async run(id: string): Promise<CheckResult | null> {
    const release = await this.slot();
    try {
      const d = this.o.store.get(id);
      if (!d) return null;
      const before = this.effective(id).status;
      const r = await this.checker(d.url, this.o.check);
      if (this.o.store.get(id)?.url !== d.url) return null; // URL mudou durante a verificação
      this.latest.set(id, r);
      await this.o.repo.save(id, r).catch((e: Error) => log("error", "health save failed", { error: e.message }));
      const changed = before === "unknown" ? r.status !== "healthy" : before !== r.status;
      if (changed) {
        this.o.history?.event({ type: "link_status", destinationId: id, destinationName: d.name, message: `${r.status}${r.reasons.length ? `: ${r.reasons.join("; ")}` : ""}` });
      }
      log(r.status === "healthy" ? "debug" : "info", "link check", { destination: id, name: d.name, status: r.status, reasons: r.reasons });
      return r;
    } catch (e) {
      log("error", "link check failed", { destination: id, error: (e as Error).message });
      return null;
    } finally {
      release();
    }
  }

  effective(id: string): DestinationHealth {
    const last = this.latest.get(id) ?? null;
    const base = { checkedAt: last?.checkedAt ?? null, tcpMs: last?.tcp?.ms ?? null, last };
    if (this.o.isRunning(id)) return { ...base, status: "healthy", source: "live", reasons: [] };
    if (this.inflight.has(id) && !last) return { ...base, status: "unknown", source: "running_check", reasons: [] };
    if (!last) return { ...base, status: "unknown", source: "never", reasons: [] };
    if (Date.now() - Date.parse(last.checkedAt) > this.o.staleSeconds * 1000)
      return { ...base, status: "unknown", source: "stale", reasons: ["última verificação antiga"] };
    return { ...base, status: last.status, source: this.inflight.has(id) ? "running_check" : "check", reasons: last.reasons };
  }

  history(id: string, hours: number): Promise<HealthPoint[]> {
    return this.o.repo.history(id, hours);
  }
}
