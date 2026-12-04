/**
 * The database a verification suite runs against (#403).
 *
 * By default, production through the Management API, exactly as every suite did before. `ManagementApiExecutor` carries
 * the production-access gate itself, so nothing about that path changes.
 *
 * With `SUITE_REPLICA=<database>`, a MARKED LOCAL replica clone instead, through the same refusal every isolated proof
 * uses (`scripts/isolated/guard.ts`: a Unix socket, no TCP peer, the replica's marker table, or it refuses to start).
 * This is what lets a suite's inserts be proven without touching production, so converting the ~300 inserts that omit
 * `office_id` no longer has to be done blind. Make a clone with:
 *
 *   psql -h /tmp/pgs -p 55432 -U postgres -c 'create database suite_x template gate_cand'
 *   SUITE_REPLICA=suite_x npx tsx scripts/verify/<suite>.ts
 *
 * A suite that also needs the deployed worker, an edge function or a model reaches only as far as its SQL on the replica.
 */
import pg from 'pg'
import { ManagementApiExecutor, SqlExecutionError, type SqlExecutor } from '../../src/db/executor.ts'
import { isolated } from '../isolated/guard.ts'

/*
  The replica answers the way the Management API does. Measured on 4 December: for `select 1 as a; select 2 as b` the API
  returns b's rows, and for `begin; select 3 as x; rollback;` it returns x's rows. So it answers with the LAST statement
  that returns rows (a select, or a write with `returning`), and a trailing rollback does not count. PgExecutor answers
  with the last statement whatever it was, so a suite's `...; select ...; rollback;` came back empty on the replica and
  every check read nothing. (The October note in the archive that this executor "returns the FIRST statement's result" no
  longer holds.)
*/
const likeTheManagementApi = async (database: string): Promise<SqlExecutor> => {
  const socket = process.env.ISOLATED_PG_SOCKET ?? '/tmp/pgs'
  const port = process.env.ISOLATED_PG_PORT ?? '55432'
  const client = new pg.Client({
    connectionString: `postgresql://postgres@/${database}?host=${socket}&port=${port}`,
  })
  await client.connect()
  return {
    kind: 'postgres-wire',
    execute: async (sql: string) => {
      try {
        const result = (await client.query(sql)) as unknown
        const list = (Array.isArray(result) ? result : [result]) as {
          rows: Record<string, unknown>[]
          fields?: unknown[]
        }[]
        const answering = list.filter((r) => (r.fields?.length ?? 0) > 0).at(-1) ?? list.at(-1)
        return { rows: answering?.rows ?? [] }
      } catch (error) {
        const err = error as { message?: string; code?: string }
        const code = err.code === undefined ? '' : `${err.code}: `
        throw new SqlExecutionError(`${code}${err.message ?? String(error)}`, null)
      }
    },
  } as SqlExecutor
}

export async function suiteDb(): Promise<SqlExecutor> {
  const replica = process.env.SUITE_REPLICA ?? ''
  if (replica !== '') {
    // The guard decides whether this is a marked local replica, and refuses anything else; only then is it used.
    await (await isolated(replica)).end()
    console.log(`  (on the local replica ${replica}, not production)`)
    return likeTheManagementApi(replica)
  }
  const token = process.env.SUPABASE_ACCESS_TOKEN
  if (token === undefined || token === '') {
    console.error(
      'SUPABASE_ACCESS_TOKEN is not set (or set SUITE_REPLICA to run on a local replica clone)',
    )
    process.exit(2)
  }
  return new ManagementApiExecutor(
    process.env.SUPABASE_PROJECT_REF ?? 'baujwlzcziasnfhhkchg',
    token,
  )
}
