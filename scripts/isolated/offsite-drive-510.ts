/**
 * #510 (migration 1143): the weekly off-project copy is wired, asks for the right permission, and keeps its passphrase.
 *
 *   npx tsx scripts/isolated/offsite-drive-510.ts <replica-db>
 *
 * Asserts, on a clone built from every migration:
 *   - the Connect Google consent now asks for drive.file and still asks for drive.readonly, and nothing else changed in it;
 *   - a sealing passphrase is in the vault, at least 24 characters (its length is read, never its value);
 *   - applying 1143 AGAIN leaves that passphrase exactly as it was (a changed passphrase would orphan every copy already
 *     in Drive), compared by digest inside the database;
 *   - the weekly responsibility exists, is enabled, runs office.offsite_backup every 10,080 minutes;
 *   - CONTROL: with the passphrase removed, re-applying 1143 makes a new one, so the "only if absent" guard is what kept it.
 *
 * Run on a disposable clone (`create database x template gate_cand`).
 */
import { readFileSync } from 'node:fs'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'x510')
const one = async (sql: string) => (await db.execute(sql)).rows[0] as Record<string, unknown>
const results: { ok: boolean }[] = []
const check = (what: string, ok: boolean, detail: string) => {
  results.push({ ok })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} - ${detail}`)
}
const MIGRATION = readFileSync(
  new URL('../../migrations/1143_a_weekly_copy_leaves_the_project.sql', import.meta.url),
  'utf8',
)
const digest = async (): Promise<string> =>
  String(
    (
      await one(`select coalesce(encode(extensions.digest(decrypted_secret, 'sha256'), 'hex'), '') as d
                   from vault.decrypted_secrets where name = 'backup.offsite_passphrase'`)
    )?.d ?? '',
  )

const scopes = String((await one('select app.google_scopes_in_use() as s')).s)
check(
  'the consent asks for drive.file, and still for drive.readonly',
  scopes.includes('auth/drive.file') && scopes.includes('auth/drive.readonly'),
  scopes
    .split(' ')
    .filter((s) => s.includes('drive'))
    .join(' '),
)
check(
  'and for nothing it did not ask for before, besides drive.file',
  scopes
    .split(' ')
    .every((s) =>
      /auth\/(calendar\.(events|readonly)|gmail\.(readonly|compose)|drive\.(readonly|file))$/.test(
        s,
      ),
    ),
  `${String(scopes.split(' ').length)} scope(s)`,
)

const len = Number(
  (
    await one(
      `select length(decrypted_secret) as n from vault.decrypted_secrets where name = 'backup.offsite_passphrase'`,
    )
  )?.n ?? 0,
)
check(
  'a sealing passphrase is in the vault, 24 characters or more',
  len >= 24,
  `${String(len)} characters`,
)

const before = await digest()
await db.execute(MIGRATION)
const after = await digest()
check(
  'applying 1143 again leaves the passphrase exactly as it was',
  before !== '' && before === after,
  before === after ? 'same digest' : 'CHANGED',
)

const duty = await one(
  `select job_kind, period_minutes, enabled from public.responsibilities where slug = 'weekly-offsite-backup'`,
)
check(
  'the weekly responsibility runs office.offsite_backup every 10,080 minutes, enabled',
  duty?.job_kind === 'office.offsite_backup' &&
    Number(duty?.period_minutes) === 10080 &&
    duty?.enabled === true,
  JSON.stringify(duty),
)

// CONTROL: without the secret, the same migration makes one, so the guard is what kept the first.
await db.execute(`delete from vault.secrets where name = 'backup.offsite_passphrase'`)
await db.execute(MIGRATION)
const fresh = await digest()
check(
  'CONTROL: with no passphrase, re-applying makes a new one (the guard, not chance, kept it)',
  fresh !== '' && fresh !== before,
  fresh === '' ? 'none made' : 'a new digest',
)

const failed = results.filter((r) => !r.ok).length
console.log(`${String(results.length - failed)}/${String(results.length)} passed`)
process.exit(failed === 0 ? 0 : 1)
