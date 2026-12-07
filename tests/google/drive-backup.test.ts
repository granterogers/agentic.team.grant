/*
  #510: the Drive half of the off-project copy, against an in-memory Drive that answers the same calls the real one does.
*/
import { describe, expect, it } from 'vitest'
import {
  canWrite,
  DRIVE_FILE_SCOPE,
  ensureFolder,
  FOLDER_NAME,
  listBackups,
  md5Hex,
  pruneBackups,
  uploadAndReadBack,
} from '../../src/google/drive-backup.ts'

type File = {
  id: string
  name: string
  mimeType: string
  parents: string[]
  appProperties: Record<string, string>
  createdTime: string
  bytes: Uint8Array
}

/** A Drive with just enough behaviour: list by query, create, resumable upload, read metadata, delete. */
const fakeDrive = (opts: { corrupt?: boolean } = {}) => {
  const files = new Map<string, File>()
  const calls: string[] = []
  let n = 0
  let clock = Date.parse('2026-12-01T00:00:00Z')
  const tick = (): string => {
    clock += 1000
    return new Date(clock).toISOString()
  }
  const pending = new Map<string, Omit<File, 'bytes'>>()
  const json = (v: unknown, init: ResponseInit = {}) =>
    new Response(JSON.stringify(v), {
      status: 200,
      ...init,
      headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
    })
  const fetchImpl = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const method = init.method ?? 'GET'
    calls.push(`${method} ${url.pathname}`)
    if (method === 'GET' && url.pathname === '/drive/v3/files') {
      const q = url.searchParams.get('q') ?? ''
      const parent = /'([^']+)' in parents/.exec(q)?.[1]
      const name = /name = '([^']+)'/.exec(q)?.[1]
      const folderOnly = q.includes("mimeType = 'application/vnd.google-apps.folder'")
      const marked = q.includes("appProperties has { key = 'teamhq' and value = 'offsite-backup' }")
      const hits = [...files.values()].filter(
        (f) =>
          (parent === undefined || f.parents.includes(parent)) &&
          (name === undefined || f.name === name) &&
          (!folderOnly || f.mimeType === 'application/vnd.google-apps.folder') &&
          (!marked || f.appProperties.teamhq === 'offsite-backup'),
      )
      return json({
        files: hits.map((f) => ({
          id: f.id,
          name: f.name,
          createdTime: f.createdTime,
          size: String(f.bytes.length),
        })),
      })
    }
    if (method === 'POST' && url.pathname === '/drive/v3/files') {
      const meta = JSON.parse(String(init.body)) as Partial<File>
      const id = `f${String(++n)}`
      files.set(id, {
        id,
        name: String(meta.name),
        mimeType: String(meta.mimeType),
        parents: meta.parents ?? [],
        appProperties: meta.appProperties ?? {},
        createdTime: tick(),
        bytes: new Uint8Array(),
      })
      return json({ id })
    }
    if (method === 'POST' && url.pathname === '/upload/drive/v3/files') {
      const meta = JSON.parse(String(init.body)) as Partial<File>
      const session = `s${String(++n)}`
      pending.set(session, {
        id: `f${String(++n)}`,
        name: String(meta.name),
        mimeType: String(meta.mimeType),
        parents: meta.parents ?? [],
        appProperties: meta.appProperties ?? {},
        createdTime: tick(),
      })
      return new Response(null, {
        status: 200,
        headers: { location: `https://upload.example/session/${session}` },
      })
    }
    if (method === 'PUT' && url.pathname.startsWith('/session/')) {
      const p = pending.get(url.pathname.split('/').pop() ?? '')
      if (p === undefined) return new Response(null, { status: 404 })
      const bytes = new Uint8Array(init.body as Uint8Array)
      if (opts.corrupt === true) bytes[0] = (bytes[0] ?? 0) ^ 0xff
      files.set(p.id, { ...p, bytes })
      return json({ id: p.id })
    }
    const one = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname)?.[1]
    if (one !== undefined && method === 'GET') {
      const f = files.get(one)
      if (f === undefined) return new Response(null, { status: 404 })
      return json({
        id: f.id,
        name: f.name,
        size: String(f.bytes.length),
        md5Checksum: md5Hex(f.bytes),
      })
    }
    if (one !== undefined && method === 'DELETE') {
      return new Response(null, { status: files.delete(one) ? 204 : 404 })
    }
    return new Response(null, { status: 400 })
  }) as typeof fetch
  return { files, calls, fetchImpl }
}

const bytes = (s: string) => new TextEncoder().encode(s)

describe('R510 the Drive backup folder', () => {
  it('needs drive.file; drive.readonly cannot write', () => {
    expect(canWrite(['https://www.googleapis.com/auth/drive.readonly'])).toBe(false)
    expect(canWrite([DRIVE_FILE_SCOPE])).toBe(true)
  })

  it('makes its folder once, and finds it again', async () => {
    const d = fakeDrive()
    const a = await ensureFolder('t', d.fetchImpl)
    const b = await ensureFolder('t', d.fetchImpl)
    expect(a).toBe(b)
    expect([...d.files.values()].filter((f) => f.name === FOLDER_NAME)).toHaveLength(1)
  })

  it('does not adopt a folder of the same name that Team HQ did not make', async () => {
    const d = fakeDrive()
    d.files.set('mine', {
      id: 'mine',
      name: FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [],
      appProperties: {},
      createdTime: '2026-01-01T00:00:00Z',
      bytes: new Uint8Array(),
    })
    expect(await ensureFolder('t', d.fetchImpl)).not.toBe('mine')
  })

  it('uploads, and accepts it only when Drive holds the same bytes', async () => {
    const d = fakeDrive()
    const folder = await ensureFolder('t', d.fetchImpl)
    const up = await uploadAndReadBack('t', folder, 'w1.enc', bytes('sealed copy one'), d.fetchImpl)
    expect(up.size).toBe(15)
    expect(up.md5).toBe(md5Hex(bytes('sealed copy one')))
  })

  it('refuses and deletes a copy Drive did not store faithfully', async () => {
    const d = fakeDrive({ corrupt: true })
    const folder = await ensureFolder('t', d.fetchImpl)
    await expect(
      uploadAndReadBack('t', folder, 'w1.enc', bytes('sealed'), d.fetchImpl),
    ).rejects.toThrow(/not the copy that was sent/)
    expect(await listBackups('t', folder, d.fetchImpl)).toHaveLength(0)
  })

  it('keeps the newest four, deletes only its own older copies, never the one just made', async () => {
    const d = fakeDrive()
    const folder = await ensureFolder('t', d.fetchImpl)
    const ids: string[] = []
    for (let i = 1; i <= 6; i++)
      ids.push(
        (
          await uploadAndReadBack(
            't',
            folder,
            `w${String(i)}.enc`,
            bytes(`c${String(i)}`),
            d.fetchImpl,
          )
        ).id,
      )
    // An owner's own file in the same folder, without the marker: never touched.
    d.files.set('owner', {
      id: 'owner',
      name: 'notes.txt',
      mimeType: 'text/plain',
      parents: [folder],
      appProperties: {},
      createdTime: '2026-01-01T00:00:00Z',
      bytes: bytes('his'),
    })
    const r = await pruneBackups('t', folder, ids[5] as string, 4, d.fetchImpl)
    expect(r.kept.map((f) => f.name)).toEqual(['w6.enc', 'w5.enc', 'w4.enc', 'w3.enc'])
    expect(r.deleted.map((f) => f.name).sort()).toEqual(['w1.enc', 'w2.enc'])
    expect(d.files.has('owner')).toBe(true)
  })

  it('deletes nothing when the listing does not show the copy just made', async () => {
    const d = fakeDrive()
    const folder = await ensureFolder('t', d.fetchImpl)
    for (let i = 1; i <= 6; i++)
      await uploadAndReadBack('t', folder, `w${String(i)}.enc`, bytes(`c${String(i)}`), d.fetchImpl)
    const r = await pruneBackups('t', folder, 'not-listed', 4, d.fetchImpl)
    expect(r.deleted).toHaveLength(0)
    expect(await listBackups('t', folder, d.fetchImpl)).toHaveLength(6)
  })

  it('refuses to keep fewer than one', async () => {
    const d = fakeDrive()
    await expect(pruneBackups('t', 'f', 'x', 0, d.fetchImpl)).rejects.toThrow(/fewer than one/)
  })
})
