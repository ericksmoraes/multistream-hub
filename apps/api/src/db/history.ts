import type pg from "pg";
import { log } from "../log.js";
import type { EngineEvent, HistorySink, LiveSessionDestination } from "../engine/types.js";

export interface LiveSessionRow {
  id: number;
  startedAt: string;
  endedAt: string | null;
  endReason: string | null;
  durationSeconds: number;
  destinations: LiveSessionDestination[];
  failures: number;
}

export interface EventRow {
  id: number;
  at: string;
  type: string;
  destinationId: string | null;
  destinationName: string | null;
  liveSessionId: number | null;
  message: string | null;
}

export interface HistoryReader {
  sessions(limit: number): Promise<LiveSessionRow[]>;
  events(q: { limit: number; destinationId?: string; sessionId?: number }): Promise<EventRow[]>;
}

/** Grava eventos e sessões de live no PostgreSQL, em fila (ordem preservada, sem bloquear o motor). */
export class PgHistory implements HistorySink, HistoryReader {
  private queue: Promise<unknown> = Promise.resolve();
  private sessionId: number | null = null;

  constructor(private readonly pool: pg.Pool) {}

  private enqueue(fn: () => Promise<unknown>): void {
    this.queue = this.queue.then(fn).catch((e: Error) => log("error", "history write failed", { error: e.message }));
  }

  /** Aguarda as gravações pendentes (testes e desligamento). */
  flush(): Promise<unknown> {
    return this.queue;
  }

  /** Na subida: fecha sessões que ficaram abertas (queda do serviço) e apaga histórico antigo. */
  async startup(retentionDays = 90): Promise<void> {
    await this.pool.query("UPDATE live_sessions SET ended_at = now(), end_reason = 'serviço reiniciado' WHERE ended_at IS NULL");
    await this.pool.query("DELETE FROM engine_events WHERE at < now() - make_interval(days => $1)", [retentionDays]);
    await this.pool.query("DELETE FROM live_sessions WHERE started_at < now() - make_interval(days => $1)", [retentionDays * 4]);
    await this.pool.query("DELETE FROM admin_sessions WHERE expires_at < now()");
  }

  event(e: EngineEvent): void {
    this.enqueue(() =>
      this.pool.query(
        "INSERT INTO engine_events (type, destination_id, destination_name, live_session_id, message) VALUES ($1,$2,$3,$4,$5)",
        [e.type, e.destinationId ?? null, e.destinationName ?? null, this.sessionId, e.message?.slice(0, 500) ?? null],
      ),
    );
  }

  liveStarted(destinations: LiveSessionDestination[]): void {
    this.enqueue(async () => {
      const r = await this.pool.query<{ id: string }>("INSERT INTO live_sessions (destinations) VALUES ($1) RETURNING id", [JSON.stringify(destinations)]);
      this.sessionId = Number(r.rows[0]!.id);
    });
    this.event({ type: "live_started", message: destinations.map((d) => d.name).join(", ") });
  }

  liveEnded(reason: string): void {
    this.event({ type: "live_ended", message: reason });
    this.enqueue(async () => {
      if (this.sessionId === null) return;
      await this.pool.query("UPDATE live_sessions SET ended_at = now(), end_reason = $2 WHERE id = $1 AND ended_at IS NULL", [this.sessionId, reason]);
      this.sessionId = null;
    });
  }

  async sessions(limit: number): Promise<LiveSessionRow[]> {
    const r = await this.pool.query<{
      id: string; started_at: Date; ended_at: Date | null; end_reason: string | null; destinations: LiveSessionDestination[]; failures: string;
    }>(
      `SELECT s.*, (SELECT count(*) FROM engine_events e WHERE e.live_session_id = s.id AND e.type = 'dest_exited') AS failures
         FROM live_sessions s ORDER BY s.started_at DESC LIMIT $1`,
      [limit],
    );
    return r.rows.map((s) => ({
      id: Number(s.id),
      startedAt: s.started_at.toISOString(),
      endedAt: s.ended_at?.toISOString() ?? null,
      endReason: s.end_reason,
      durationSeconds: Math.round(((s.ended_at ?? new Date()).getTime() - s.started_at.getTime()) / 1000),
      destinations: s.destinations,
      failures: Number(s.failures),
    }));
  }

  async events(q: { limit: number; destinationId?: string; sessionId?: number }): Promise<EventRow[]> {
    const where: string[] = [];
    const args: unknown[] = [];
    if (q.destinationId) { args.push(q.destinationId); where.push(`destination_id = $${args.length}`); }
    if (q.sessionId !== undefined) { args.push(q.sessionId); where.push(`live_session_id = $${args.length}`); }
    args.push(q.limit);
    const r = await this.pool.query<{
      id: string; at: Date; type: string; destination_id: string | null; destination_name: string | null; live_session_id: string | null; message: string | null;
    }>(`SELECT * FROM engine_events ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY at DESC, id DESC LIMIT $${args.length}`, args);
    return r.rows.map((e) => ({
      id: Number(e.id), at: e.at.toISOString(), type: e.type, destinationId: e.destination_id,
      destinationName: e.destination_name, liveSessionId: e.live_session_id === null ? null : Number(e.live_session_id), message: e.message,
    }));
  }
}

/** Histórico em memória (desenvolvimento sem banco e testes). */
export class MemoryHistory implements HistorySink, HistoryReader {
  readonly evts: EventRow[] = [];
  readonly sess: LiveSessionRow[] = [];
  private current: LiveSessionRow | null = null;
  private seq = 0;
  event(e: EngineEvent): void {
    this.evts.unshift({
      id: ++this.seq, at: new Date().toISOString(), type: e.type, destinationId: e.destinationId ?? null,
      destinationName: e.destinationName ?? null, liveSessionId: this.current?.id ?? null, message: e.message ?? null,
    });
  }
  liveStarted(destinations: LiveSessionDestination[]): void {
    this.current = { id: ++this.seq, startedAt: new Date().toISOString(), endedAt: null, endReason: null, durationSeconds: 0, destinations, failures: 0 };
    this.sess.unshift(this.current);
    this.event({ type: "live_started", message: destinations.map((d) => d.name).join(", ") });
  }
  liveEnded(reason: string): void {
    this.event({ type: "live_ended", message: reason });
    if (this.current) Object.assign(this.current, { endedAt: new Date().toISOString(), endReason: reason });
    this.current = null;
  }
  async sessions(limit: number): Promise<LiveSessionRow[]> {
    return this.sess.slice(0, limit).map((s) => ({ ...s, failures: this.evts.filter((e) => e.liveSessionId === s.id && e.type === "dest_exited").length }));
  }
  async events(q: { limit: number; destinationId?: string; sessionId?: number }): Promise<EventRow[]> {
    return this.evts.filter((e) => (!q.destinationId || e.destinationId === q.destinationId) && (q.sessionId === undefined || e.liveSessionId === q.sessionId)).slice(0, q.limit);
  }
}
