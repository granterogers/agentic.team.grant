/**
 * The weekly OFF-PROJECT copy (#510, ADR-0084): the newest verified backup, sealed, in the owner's own Google Drive.
 *
 * Every nightly backup lives in the `backups` bucket of the same Supabase project it protects, so losing the project
 * loses every copy. Once a week this takes the newest run that carries its verified marker (ADR-0077), packs it into one
 * bundle that vouches for every byte (`packBundle`), seals it with the passphrase held in the vault (openssl's own
 * container, so the owner can open it anywhere), proves the sealed file opens and verifies against its own manifest,
 * uploads it to a "Team HQ backups" folder Team HQ made in his Drive, reads it back by checksum, and keeps the newest
 * four.
 *
 * It needs Google's `drive.file` scope, which lets Team HQ see only the files it made. Until the owner reconnects Google
 * with it, the handler says so, in words, and does nothing else: a copy that silently does not happen is the failure
 * this whole thing is about, and a copy that pretends to happen is worse.
 *
 * Never printed: the passphrase, the access token, any byte of the backup. The body names sizes, dates and counts.
 */
import {
  type BundleEntry,
  sealForOffsiteReleasing,
  verifySealedOffsite,
} from '../backup/offsite.ts'
import { downloadArchive, listUnder } from '../backup/portable.ts'
import { listRuns } from '../backup/runs.ts'
import type { SqlExecutor } from '../db/executor.ts'
import { googleAccess } from '../google/auth.ts'
import {
  canWrite,
  ensureFolder,
  KEEP,
  pruneBackups,
  uploadAndReadBack,
} from '../google/drive-backup.ts'
import type { Handler, HandlerOutput, Job } from '../jobs/worker.ts'

export const OFFSITE_KIND = 'office.offsite_backup'
export const PASSPHRASE_SECRET = 'backup.offsite_passphrase'

export interface OffsiteDeps {
  readonly db: SqlExecutor
  readonly projectRef: string
  readonly serviceKey: string
  readonly fetchImpl?: typeof fetch
  /** Injected for tests; the real ones read the backups bucket. */
  readonly runs?: typeof listRuns
  readonly list?: typeof listUnder
  readonly download?: typeof downloadArchive
}

const mb = (n: number): string => `${(n / 1_000_000).toFixed(1)} MB`

export const RECONNECT_STEPS =
  'To switch it on: open https://ai-team-hq.vercel.app, sign in, press the menu button at the top left, then ' +
  'Settings; on the Google card press Allow in Google (Reconnect Google if the sign-in has expired), and on ' +
  'Google\'s screen allow "See, edit, create and delete only the specific Google Drive files you use with this app".'

export function offsiteBackupHandler(deps: OffsiteDeps): Handler {
  const fetchImpl = deps.fetchImpl ?? fetch
  const runsOf = deps.runs ?? listRuns
  const list = deps.list ?? listUnder
  const download = deps.download ?? downloadArchive
  return {
    kind: 'office.offsite_backup',
    handle: async (job: Job): Promise<HandlerOutput> => {
      const base = {
        confidence: 'high' as const,
        evidence: 'verified' as const,
        sources: [`job:${job.jobId}`],
        contradictions: null,
        path: 'deterministic_retrieval' as const,
        model: null,
      }
      const say = (body: string): HandlerOutput => ({ ...base, body }) satisfies HandlerOutput

      if (deps.serviceKey === '' || deps.projectRef === '') {
        return say(
          'The off-project copy was not made: this worker holds no key for the backups bucket.',
        )
      }
      const access = await googleAccess(deps.db, fetchImpl)
      if (!access.ok) {
        return say(`The off-project copy was not made: Google is not connected (${access.reason}).`)
      }
      if (!canWrite(access.scopes)) {
        return say(
          'The off-project copy was not made: Google is connected but Team HQ may not yet create its own files in ' +
            `Drive (the drive.file permission). ${RECONNECT_STEPS}`,
        )
      }

      const passphrase = String(
        (
          (
            await deps.db.execute(
              `select (select decrypted_secret from vault.decrypted_secrets where name = 'backup.offsite_passphrase') as p`,
            )
          ).rows[0] as { p: string | null } | undefined
        )?.p ?? '',
      )
      if (passphrase.length < 24) {
        return say(
          'The off-project copy was not made: there is no sealing passphrase in the vault.',
        )
      }

      // The newest run that finished and was verified (its marker is written only after every object read back).
      const newest = (await runsOf(deps.projectRef, deps.serviceKey))
        .filter((r) => r.name.startsWith('run-') && r.complete && r.marked === true)
        .sort((a, b) => (a.at < b.at ? 1 : -1))[0]
      if (newest === undefined) {
        return say('The off-project copy was not made: there is no verified backup to copy yet.')
      }

      const names = (await list(deps.projectRef, deps.serviceKey, newest.name)).map((o) => o.name)
      // Held once while downloading; `sealForOffsiteReleasing` empties this array and lets each file go as soon as it
      // is sealed, so the weekly copy peaks at about twice the backup rather than four or five times (#510).
      const entries: BundleEntry[] = []
      for (const name of names) {
        entries.push({ name, bytes: await download(deps.projectRef, deps.serviceKey, name) })
      }
      const sealed = await sealForOffsiteReleasing(
        entries,
        {
          created_at: new Date().toISOString(),
          source: 'Team HQ office database',
          prefix: newest.name,
        },
        passphrase,
      )
      // Prove it opens and verifies BEFORE it goes anywhere: a copy nobody can restore is not a copy. The very bytes
      // that will be uploaded are decrypted, every entry is checked against the header and the manifest, and the whole
      // plaintext must hash to what was packed.
      const opened = await verifySealedOffsite(sealed.bytes, passphrase)
      if (
        !opened.verdict.ok ||
        opened.plaintextSha256 !== sealed.plaintextSha256 ||
        opened.plaintextBytes !== sealed.plaintextBytes
      ) {
        return say(
          `The off-project copy was not made: the sealed bundle of ${newest.name} did not open to what was packed ` +
            'or did not verify against its own manifest, so it was not uploaded.',
        )
      }

      const day = newest.at.slice(0, 10)
      const fileName = `team-hq-backup-${day}-${newest.name.slice(4, 12)}.bundle.enc`
      const folder = await ensureFolder(access.accessToken, fetchImpl)
      const up = await uploadAndReadBack(
        access.accessToken,
        folder,
        fileName,
        sealed.bytes,
        fetchImpl,
      )
      const pruned = await pruneBackups(access.accessToken, folder, up.id, KEEP, fetchImpl)

      return say(
        `Copied the backup taken on ${day} (${String(sealed.files)} files) to the owner's Google Drive, folder ` +
          `"Team HQ backups", as ${fileName}: ${mb(sealed.bytes.length)} sealed, verified against its own manifest ` +
          'before upload and read back from Drive by checksum. ' +
          `${String(pruned.kept.length)} weekly copies are kept` +
          (pruned.deleted.length === 0
            ? '.'
            : `; ${String(pruned.deleted.length)} older removed.`) +
          ' To open one without Team HQ: openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -in <file> ' +
          '-out bundle, with the passphrase from the vault export.',
      )
    },
  }
}
