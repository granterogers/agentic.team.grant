/**
 * SqlExecutor over the Postgres wire protocol.
 *
 * The other half of ADR-0007. Unusable from a Claude Code session — all
 * non-443 TCP egress is blocked there — but the only option where `pg_dump`
 * lives, which is GitHub Actions. Same interface, so migrations and
 * verification scripts run unchanged in either place.
 */
import pg from 'pg'
import { assertProductionChecksAllowed, isRemotePgTarget } from '../safety/production-gate.ts'
import type { SqlExecutor, SqlResult } from './executor.ts'
import { SqlExecutionError } from './executor.ts'

export class PgExecutor implements SqlExecutor {
  readonly kind = 'postgres-wire'
  private readonly client: pg.Client

  /**
   * @param connectionString Omit to use the standard PG* environment variables
   *   (PGHOST, PGPORT, PGUSER, PGDATABASE, PGPASSWORD), which node-postgres
   *   reads natively. Preferred where possible: it keeps password-bearing
   *   connection strings out of code, config and logs entirely.
   */
  constructor(connectionString?: string) {
    // A Unix socket or localhost is never production; any other Postgres host is, and needs the flag (docs/production-access-guard.md).
    if (isRemotePgTarget(connectionString))
      assertProductionChecksAllowed('a remote Postgres connection', undefined, connectionString)
    this.client =
      connectionString === undefined ? new pg.Client() : new pg.Client({ connectionString })
  }

  async connect(): Promise<void> {
    await this.client.connect()
  }

  async end(): Promise<void> {
    await this.client.end()
  }

  /**
   * Several reads in ONE request (simple query protocol): node-postgres returns one result per statement, in order. Reads only; a
   * failing statement fails the batch, and the rows come back with the same types a single `execute` would give.
   */
  async executeMany(sqls: readonly string[]): Promise<SqlResult[]> {
    if (sqls.length === 0) return []
    if (sqls.length === 1) return [await this.execute(sqls[0] as string)]
    try {
      const results = (await this.client.query(
        sqls.map((s) => s.trim().replace(/;+$/, '')).join(';\n'),
      )) as unknown
      const list = Array.isArray(results) ? results : [results]
      if (list.length !== sqls.length) {
        throw new SqlExecutionError(
          `batch returned ${String(list.length)} results for ${String(sqls.length)} statements`,
          null,
        )
      }
      return list.map((r) => ({ rows: (r as { rows: Record<string, unknown>[] }).rows }))
    } catch (error) {
      if (error instanceof SqlExecutionError) throw error
      const err = error as { message?: string; code?: string }
      const code = err.code === undefined ? '' : `${err.code}: `
      throw new SqlExecutionError(`${code}${err.message ?? String(error)}`, null)
    }
  }

  /**
   * The way the Management API answers (#403), for a verification suite run on a local replica. Measured on 4 December:
   * for `select 1 as a; select 2 as b` the API returns b's rows, and for `begin; select 3 as x; rollback;` it returns
   * x's rows. So it answers with the LAST statement that returned rows (a select, or a write with `returning`), and a
   * trailing rollback does not count. `execute` answers with the last statement whatever it was, so a suite's
   * `...; select ...; rollback;` read nothing. And the API throws a failed session away, where one wire connection
   * would stay aborted (25P02) after a failure inside an explicit `begin`; this ends it the same way.
   */
  async executeAsManagementApi(sql: string): Promise<SqlResult> {
    try {
      const result = (await this.client.query(sql)) as unknown
      const list = (Array.isArray(result) ? result : [result]) as {
        rows: Record<string, unknown>[]
        fields?: unknown[]
      }[]
      const answering = list.filter((r) => (r.fields?.length ?? 0) > 0).at(-1) ?? list.at(-1)
      return { rows: answering?.rows ?? [] }
    } catch (error) {
      await this.client.query('rollback').catch(() => {})
      const err = error as { message?: string; code?: string }
      const code = err.code === undefined ? '' : `${err.code}: `
      throw new SqlExecutionError(`${code}${err.message ?? String(error)}`, null)
    }
  }

  async execute(sql: string): Promise<SqlResult> {
    try {
      // `query` with a multi-statement string uses the simple query protocol,
      // which Postgres wraps in an implicit transaction — matching the
      // Management API's all-or-nothing contract, so a migration behaves
      // identically over either transport.
      const result = await this.client.query(sql)
      const rows = Array.isArray(result) ? (result.at(-1)?.rows ?? []) : result.rows
      return { rows: rows as Record<string, unknown>[] }
    } catch (error) {
      const err = error as { message?: string; code?: string }
      // Prefix the SQLSTATE so error assertions are identical across
      // transports: the Management API embeds it in the message, node-postgres
      // exposes it as `code`.
      const code = err.code === undefined ? '' : `${err.code}: `
      throw new SqlExecutionError(`${code}${err.message ?? String(error)}`, null)
    }
  }
}
