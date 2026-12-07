/**
 * The off-project copy's Drive half (#510): a folder Team HQ made, one file per week, read back, the newest four kept.
 *
 * It works under Google's `drive.file` scope, which lets Team HQ see and change ONLY the files it created itself. That is
 * the point of the scope and also what makes the pruning safe: a listing under `drive.file` cannot return a file the
 * owner made, so "delete all but the newest four" can only ever reach Team HQ's own backups. The code still narrows the
 * listing to the folder it made and to files carrying its own marker, so a wider scope granted later would not widen it.
 *
 * Read back by checksum: Drive computes `md5Checksum` from the bytes it stored, and the upload is accepted only when that
 * equals the MD5 of the bytes sent and the size matches. Nothing here sees a credential except the access token passed
 * in, and nothing here logs.
 */
import { createHash } from 'node:crypto'

export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file'
export const FOLDER_NAME = 'Team HQ backups'
/** Stamped on every file this module makes, and required of every file it will delete. */
export const MARK = { teamhq: 'offsite-backup' } as const
export const KEEP = 4

const API = 'https://www.googleapis.com/drive/v3'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3'

type Fetch = typeof fetch

export interface DriveBackupFile {
  readonly id: string
  readonly name: string
  readonly createdTime: string
  readonly size: number
}

export interface Uploaded {
  readonly id: string
  readonly name: string
  readonly size: number
  readonly md5: string
}

export const md5Hex = (bytes: Uint8Array): string => createHash('md5').update(bytes).digest('hex')

/** Whether the granted scopes include the one this needs. `drive.readonly` is not enough: it cannot write. */
export const canWrite = (scopes: readonly string[]): boolean =>
  scopes.some((s) => s === DRIVE_FILE_SCOPE || s === 'https://www.googleapis.com/auth/drive')

const q = (s: string): string => s.replaceAll('\\', '\\\\').replaceAll("'", "\\'")

async function ok<T>(r: Response, what: string): Promise<T> {
  if (!r.ok) {
    // The status only: Google's error body can echo request detail, and this sentence is stored and shown.
    throw new Error(`Drive refused to ${what} (http ${String(r.status)})`)
  }
  return (await r.json()) as T
}

/** The folder Team HQ made for its backups, created the first time. Never a folder the owner made. */
export async function ensureFolder(token: string, fetchImpl: Fetch = fetch): Promise<string> {
  const auth = { Authorization: `Bearer ${token}` }
  const query =
    `mimeType = 'application/vnd.google-apps.folder' and name = '${q(FOLDER_NAME)}' and trashed = false` +
    ` and appProperties has { key = 'teamhq' and value = '${MARK.teamhq}' }`
  const found = await ok<{ files?: { id: string }[] }>(
    await fetchImpl(
      `${API}/files?q=${encodeURIComponent(query)}&fields=files(id)&pageSize=10&spaces=drive`,
      { headers: auth },
    ),
    'list the backup folder',
  )
  const existing = found.files?.[0]?.id
  if (typeof existing === 'string' && existing !== '') return existing
  const made = await ok<{ id: string }>(
    await fetchImpl(`${API}/files?fields=id`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder',
        appProperties: MARK,
      }),
    }),
    'make the backup folder',
  )
  return made.id
}

/**
 * Upload one file into the folder, resumably (a weekly copy is tens of megabytes; a simple upload stops at five), then
 * read it back: the file Drive holds must have the size and the MD5 of the bytes sent, or the upload is refused and the
 * half-written file is deleted.
 */
export async function uploadAndReadBack(
  token: string,
  folderId: string,
  name: string,
  bytes: Uint8Array,
  fetchImpl: Fetch = fetch,
): Promise<Uploaded> {
  const auth = { Authorization: `Bearer ${token}` }
  const start = await fetchImpl(`${UPLOAD}/files?uploadType=resumable&fields=id`, {
    method: 'POST',
    headers: {
      ...auth,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': 'application/octet-stream',
      'X-Upload-Content-Length': String(bytes.length),
    },
    body: JSON.stringify({
      name,
      parents: [folderId],
      mimeType: 'application/octet-stream',
      appProperties: MARK,
    }),
  })
  if (!start.ok) throw new Error(`Drive refused to start the upload (http ${String(start.status)})`)
  const session = start.headers.get('location') ?? start.headers.get('Location') ?? ''
  if (session === '') throw new Error('Drive started an upload but gave no address to send it to')
  const put = await ok<{ id: string }>(
    await fetchImpl(session, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(bytes.length),
      },
      body: bytes as Uint8Array<ArrayBuffer>,
    }),
    'take the upload',
  )
  const held = await ok<{ id: string; name: string; size?: string; md5Checksum?: string }>(
    await fetchImpl(`${API}/files/${encodeURIComponent(put.id)}?fields=id,name,size,md5Checksum`, {
      headers: auth,
    }),
    'read the upload back',
  )
  const want = md5Hex(bytes)
  const size = Number(held.size ?? -1)
  if (size !== bytes.length || held.md5Checksum !== want) {
    await fetchImpl(`${API}/files/${encodeURIComponent(put.id)}`, {
      method: 'DELETE',
      headers: auth,
    })
    throw new Error(
      `the copy Drive holds is not the copy that was sent (size ${String(size)} of ${String(bytes.length)}, ` +
        `checksum ${held.md5Checksum === want ? 'matching' : 'different'}); it was deleted`,
    )
  }
  return { id: held.id, name: held.name, size, md5: want }
}

/** Team HQ's backups in its folder, newest first. Only files carrying its marker. */
export async function listBackups(
  token: string,
  folderId: string,
  fetchImpl: Fetch = fetch,
): Promise<DriveBackupFile[]> {
  const query =
    `'${q(folderId)}' in parents and trashed = false` +
    ` and appProperties has { key = 'teamhq' and value = '${MARK.teamhq}' }`
  const listed = await ok<{
    files?: { id: string; name: string; createdTime: string; size?: string }[]
  }>(
    await fetchImpl(
      `${API}/files?q=${encodeURIComponent(query)}&orderBy=createdTime desc` +
        `&fields=files(id,name,createdTime,size)&pageSize=100&spaces=drive`,
      { headers: { Authorization: `Bearer ${token}` } },
    ),
    'list the backups',
  )
  return (listed.files ?? [])
    .map((f) => ({ id: f.id, name: f.name, createdTime: f.createdTime, size: Number(f.size ?? 0) }))
    .sort((a, b) => (a.createdTime < b.createdTime ? 1 : -1))
}

/**
 * Delete all but the newest `keep`. Never the file just uploaded (it is passed in and always kept), and never fewer than
 * one left: a listing that comes back empty or short deletes nothing.
 */
export async function pruneBackups(
  token: string,
  folderId: string,
  justUploaded: string,
  keep = KEEP,
  fetchImpl: Fetch = fetch,
): Promise<{ kept: DriveBackupFile[]; deleted: DriveBackupFile[] }> {
  if (keep < 1) throw new Error('refusing to keep fewer than one backup')
  const all = await listBackups(token, folderId, fetchImpl)
  if (!all.some((f) => f.id === justUploaded)) {
    // The listing does not show the copy just made: something is off, so nothing is deleted.
    return { kept: all, deleted: [] }
  }
  const ordered = [
    all.find((f) => f.id === justUploaded) as DriveBackupFile,
    ...all.filter((f) => f.id !== justUploaded),
  ]
  const kept = ordered.slice(0, keep)
  const doomed = ordered.slice(keep)
  const deleted: DriveBackupFile[] = []
  for (const f of doomed) {
    const r = await fetchImpl(`${API}/files/${encodeURIComponent(f.id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    })
    if (r.ok || r.status === 404) deleted.push(f)
  }
  return { kept, deleted }
}
