import type pg from "pg";
import type { HealthPoint, HealthRepo } from "../engine/health.js";
import type { CheckResult, HealthStatus } from "../engine/linkcheck.js";

/** Verificações de link no PostgreSQL (retenção padrão: 30 dias). */
export class PgHealthRepo implements HealthRepo {
  constructor(private readonly pool: pg.Pool) {}

  async prune(days = 30): Promise<void> {
    await this.pool.query("DELETE FROM link_checks WHERE at < now() - make_interval(days => $1)", [days]);
  }

  async save(id: string, r: CheckResult): Promise<void> {
    await this.pool.query(
      "INSERT INTO link_checks (destination_id, at, status, tcp_ms, total_ms, result) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
      [id, r.checkedAt, r.status, r.tcp?.ms ?? null, r.totalMs, JSON.stringify(r)],
    ).catch((e: { code?: string }) => {
      if (e.code !== "23503") throw e; // destino removido durante a verificação
    });
  }

  async latest(): Promise<Map<string, CheckResult>> {
    const r = await this.pool.query<{ destination_id: string; result: CheckResult }>(
      "SELECT DISTINCT ON (destination_id) destination_id, result FROM link_checks ORDER BY destination_id, at DESC",
    );
    return new Map(r.rows.map((x) => [x.destination_id, x.result]));
  }

  async history(id: string, hours: number): Promise<HealthPoint[]> {
    const r = await this.pool.query<{ at: Date; status: HealthStatus; tcp_ms: number | null; total_ms: number }>(
      "SELECT at, status, tcp_ms, total_ms FROM link_checks WHERE destination_id = $1 AND at >= now() - make_interval(hours => $2) ORDER BY at",
      [id, hours],
    );
    return r.rows.map((x) => ({ at: x.at.toISOString(), status: x.status, tcpMs: x.tcp_ms, totalMs: x.total_ms }));
  }
}
