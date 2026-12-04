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
import { ManagementApiExecutor, type SqlExecutor } from '../../src/db/executor.ts'
import { isolated } from '../isolated/guard.ts'

export async function suiteDb(): Promise<SqlExecutor> {
  const replica = process.env.SUITE_REPLICA ?? ''
  if (replica !== '') {
    const db = await isolated(replica)
    console.log(`  (on the local replica ${replica}, not production)`)
    return db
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
