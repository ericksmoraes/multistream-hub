import type pg from "pg";
import type { LiveTestRepo, TestReport } from "../engine/livetest.js";

/** Relatórios do Live Test no PostgreSQL. Testes que não terminaram (queda do serviço) são fechados na subida. */
export class PgLiveTestRepo implements LiveTestRepo {
  constructor(private readonly pool: pg.Pool) {}

  async startup(): Promise<void> {
    await this.pool.query("UPDATE live_tests SET ended_at = now(), status = 'failed', verdict = 'reprovado' WHERE ended_at IS NULL");
    await this.pool.query("DELETE FROM live_tests WHERE started_at < now() - interval '180 days'");
  }
  async create(startedAt: string): Promise<number> {
    const r = await this.pool.query<{ id: string }>("INSERT INTO live_tests (started_at) VALUES ($1) RETURNING id", [startedAt]);
    return Number(r.rows[0]!.id);
  }
  async finish(rep: TestReport): Promise<void> {
    await this.pool.query("UPDATE live_tests SET ended_at = $2, status = $3, verdict = $4, report = $5 WHERE id = $1",
      [rep.id, rep.endedAt, rep.status, rep.verdict, JSON.stringify(rep)]);
  }
  async list(limit: number): Promise<TestReport[]> {
    const r = await this.pool.query<{ report: TestReport }>("SELECT report FROM live_tests WHERE report IS NOT NULL ORDER BY started_at DESC LIMIT $1", [limit]);
    return r.rows.map((x) => x.report);
  }
  async get(id: number): Promise<TestReport | null> {
    const r = await this.pool.query<{ report: TestReport }>("SELECT report FROM live_tests WHERE id = $1 AND report IS NOT NULL", [id]);
    return r.rows[0]?.report ?? null;
  }
}
