/**
 * What `npm run migrate` would refuse on, read from the database's own ledger. Read only (#326).
 *
 *   ALLOW_PRODUCTION_CHECKS=1 npm run check:migrations-live
 *
 * `check:migrations` compares the checkout with `migrations/applied.json`, so it exited 0 while six migrations another
 * branch had applied to the shared database were missing here, and the next `migrate` refused with six integrity
 * findings. This asks the question where that failure lives. It uses the runner's own `integrityFindings`, so the check
 * and the runner cannot disagree. It applies nothing and writes no file. Exits 1 on any finding `migrate` would refuse
 * on; a `note` (a recorded collision both branches applied) is printed and does not fail.
 */
import '../src/safety/require-production-checks.ts'
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ManagementApiExecutor } from '../src/db/executor.ts'
import { integrityFindings } from '../src/migrations/runner.ts'

const DIR = 'migrations'
const sha256 = (content: string): string =>
  createHash('sha256').update(content, 'utf8').digest('hex')

const names = (await readdir(DIR)).filter((n) => n.toLowerCase().endsWith('.sql'))
const files = await Promise.all(
  names.map(async (name) => ({ name, sql: await readFile(join(DIR, name), 'utf8') })),
)
const db = new ManagementApiExecutor(
  process.env.SUPABASE_PROJECT_REF ?? 'baujwlzcziasnfhhkchg',
  process.env.SUPABASE_ACCESS_TOKEN ?? '',
)
const { applied, findings } = await integrityFindings(files, db, sha256)
const blocking = findings.filter((f) => f.severity !== 'note')
for (const f of findings) {
  console.log(
    `  ${f.severity === 'note' ? 'NOTE ' : 'ERROR'} ${f.file ?? '(migrations/)'} [${f.rule}] ${f.message}`,
  )
}
console.log(
  blocking.length === 0
    ? `Live migration check passed: ${String(files.length)} file(s) here, ${String(applied.length)} applied in the database, nothing migrate would refuse.`
    : `Live migration check FAILED: ${String(blocking.length)} finding(s) migrate would refuse on.`,
)
process.exit(blocking.length === 0 ? 0 : 1)
