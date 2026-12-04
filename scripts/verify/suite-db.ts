/**
 * The database a verification suite runs against (#403).
 *
 * By default, production through the Management API, exactly as every suite did before. `ManagementApiExecutor` carries
 * the production-access gate itself, so nothing about that path changes.
 *
 * With `SUITE_REPLICA=<database>`, a MARKED LOCAL replica clone instead, through the same refusal every isolated proof
 * uses (`scripts/isolated/guard.ts`: a Unix socket, no TCP peer, the replica's marker table, or it refuses to start).
 * This is what lets a suite's inserts be proven without touching production, so converting the ~300 inserts that omit
 * `office_id` no longer has to be done blind. Make a seeded clone with:
 *
 *   scripts/isolated/suite-clone.sh suite_x
 *   SUITE_REPLICA=suite_x npx tsx scripts/verify/<suite>.ts
 *
 * A suite that also needs the deployed worker, an edge function or a model reaches only as far as its SQL on the replica.
 */
import { ManagementApiExecutor, type SqlExecutor } from '../../src/db/executor.ts'
import { isolated } from '../isolated/guard.ts'

export async function suiteDb(): Promise<SqlExecutor> {
  const replica = process.env.SUITE_REPLICA ?? ''
  if (replica !== '') {
    // The guard decides whether this is a marked local replica, and refuses anything else; only then is it used. It
    // answers the way the Management API does (PgExecutor.executeAsManagementApi), so a suite reads the same rows here.
    const db = await isolated(replica)
    console.log(`  (on the local replica ${replica}, not production)`)
    return {
      kind: 'postgres-wire',
      execute: (sql: string) => db.executeAsManagementApi(sql),
    } as SqlExecutor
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
