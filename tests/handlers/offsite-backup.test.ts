/*
  #510: the weekly off-project copy, end to end against an in-memory bucket and a recording Drive. Google's token
  exchange is replaced; everything after it is the real code.
*/
import { describe, expect, it, vi } from 'vitest'

let scopes: string[] = []
vi.mock('../../src/google/auth.ts', () => ({
  googleAccess: async () => ({ ok: true, accessToken: 'tok', scopes, expiresInSeconds: 3600 }),
}))

const { offsiteBackupHandler, RECONNECT_STEPS } = await import(
  '../../src/handlers/offsite-backup.ts'
)
const { checksum } = await import('../../src/backup/portable.ts')
const { md5Hex } = await import('../../src/google/drive-backup.ts')

const RUN = 'run-cccccccc-0000-4000-8000-000000000000'
const PASS = 'a-long-test-passphrase-0123456789'
const gz = async (text: string): Promise<Uint8Array> =>
  new Uint8Array(
    await new Response(
      new Blob([text]).stream().pipeThrough(new CompressionStream('gzip')),
    ).arrayBuffer(),
  )
const bucket = async (): Promise<Map<string, Uint8Array>> => {
  const table = await gz('{"table":"public.t","rows":[{"id":1}]}')
  const manifest = {
    row_counts: { 'public.t': 1 },
    tables: 1,
    rows: 1,
    objects: {
      [`${RUN}/public.t.json.gz`]: { sha256: await checksum(table), bytes: table.length },
    },
  }
  return new Map([
    [`${RUN}/public.t.json.gz`, table],
    [`${RUN}/manifest.json.gz`, await gz(JSON.stringify(manifest))],
  ])
}

const db = (passphrase: string | null) =>
  ({
    kind: 'stub',
    execute: async (sql: string) => {
      if (sql.includes('backup.offsite_passphrase')) return { rows: [{ p: passphrase }] }
      return { rows: [] }
    },
  }) as never

/** Drive, recorded: every call, and the bytes it stored. */
const drive = () => {
  const calls: string[] = []
  const stored = new Map<string, Uint8Array>()
  let n = 0
  const fetchImpl = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const method = init.method ?? 'GET'
    calls.push(`${method} ${url.host}${url.pathname}`)
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 })
    if (url.pathname === '/drive/v3/files' && method === 'GET') {
      const q = url.searchParams.get('q') ?? ''
      if (q.includes('in parents'))
        return json({
          files: [...stored.keys()].map((id) => ({
            id,
            name: id,
            createdTime: '2026-12-07T00:00:00Z',
            size: String(stored.get(id)?.length),
          })),
        })
      return json({ files: [] })
    }
    if (url.pathname === '/drive/v3/files' && method === 'POST') return json({ id: 'folder' })
    if (url.pathname === '/upload/drive/v3/files')
      return new Response(null, { status: 200, headers: { location: 'https://up.example/s1' } })
    if (url.host === 'up.example') {
      const id = `file${String(++n)}`
      stored.set(id, new Uint8Array(init.body as Uint8Array))
      return json({ id })
    }
    const id = url.pathname.split('/').pop() ?? ''
    if (method === 'GET')
      return json({
        id,
        name: id,
        size: String(stored.get(id)?.length),
        md5Checksum: md5Hex(stored.get(id) ?? new Uint8Array()),
      })
    return new Response(null, { status: 204 })
  }) as typeof fetch
  return { calls, stored, fetchImpl }
}

const job = {
  jobId: 'j1',
  kind: 'office.offsite_backup',
  correlationId: 'c',
  projectId: null,
  idempotencyKey: 'k',
  attempt: 1,
}

const handler = async (
  opts: { passphrase?: string | null; marked?: boolean; corrupt?: boolean } = {},
) => {
  const b = await bucket()
  if (opts.corrupt === true) {
    // the bucket hands back a table that is not the one its manifest vouches for
    const t = (b.get(`${RUN}/public.t.json.gz`) as Uint8Array).slice()
    t[t.length - 1] = (t[t.length - 1] as number) ^ 1
    b.set(`${RUN}/public.t.json.gz`, t)
  }
  const d = drive()
  const h = offsiteBackupHandler({
    db: db(opts.passphrase === undefined ? PASS : opts.passphrase),
    projectRef: 'ref',
    serviceKey: 'key',
    fetchImpl: d.fetchImpl,
    runs: async () => [
      {
        name: RUN,
        at: '2026-12-06T02:00:00Z',
        bytes: 1,
        complete: true,
        verified: false,
        marked: opts.marked ?? true,
      },
    ],
    list: async () => [...b.keys()].map((name) => ({ name })),
    download: async (_r: string, _k: string, name: string) => b.get(name) as Uint8Array,
  })
  return { out: await h.handle(job as never, {} as never), d }
}

describe('R510 the weekly off-project copy', () => {
  it('without drive.file, says what is missing and how to give it, and touches Drive not at all', async () => {
    scopes = ['https://www.googleapis.com/auth/drive.readonly']
    const { out, d } = await handler()
    expect(out.body).toContain('drive.file')
    expect(out.body).toContain(RECONNECT_STEPS)
    expect(d.calls).toHaveLength(0)
  })

  it('with it, uploads one sealed copy that is not the plaintext, read back, and says so without the passphrase', async () => {
    scopes = ['https://www.googleapis.com/auth/drive.file']
    const { out, d } = await handler()
    expect(d.stored.size).toBe(1)
    const sealed = [...d.stored.values()][0] as Uint8Array
    expect(new TextDecoder().decode(sealed.slice(0, 8))).toBe('Salted__')
    expect(out.body).toMatch(/Copied the backup taken on 2026-12-06/)
    expect(out.body).toMatch(/read back from Drive by checksum/)
    expect(out.body).not.toContain(PASS)
    expect(out.body).not.toContain('tok')
  })

  it('the uploaded copy decrypts, with the passphrase, to a bundle that verifies against its own manifest', async () => {
    scopes = ['https://www.googleapis.com/auth/drive.file']
    const { d } = await handler()
    const { verifySealedOffsite } = await import('../../src/backup/offsite.ts')
    const check = await verifySealedOffsite([...d.stored.values()][0] as Uint8Array, PASS)
    expect(check.verdict.ok).toBe(true)
    expect(check.header.prefix).toBe(RUN)
  })

  it('uploads nothing when what was downloaded does not verify against the manifest', async () => {
    scopes = ['https://www.googleapis.com/auth/drive.file']
    const { out, d } = await handler({ corrupt: true })
    expect(out.body).toMatch(/was not made: the sealed bundle .* so it was not uploaded/)
    expect(d.stored.size).toBe(0)
    expect(d.calls.some((c) => c.includes('upload'))).toBe(false)
  })

  it('makes no copy when there is no passphrase in the vault', async () => {
    scopes = ['https://www.googleapis.com/auth/drive.file']
    const { out, d } = await handler({ passphrase: null })
    expect(out.body).toMatch(/no sealing passphrase/)
    expect(d.stored.size).toBe(0)
  })

  it('copies only a VERIFIED run', async () => {
    scopes = ['https://www.googleapis.com/auth/drive.file']
    const { out, d } = await handler({ marked: false })
    expect(out.body).toMatch(/no verified backup/)
    expect(d.stored.size).toBe(0)
  })
})
