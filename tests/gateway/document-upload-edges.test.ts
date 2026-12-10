/**
 * The edges of a document upload, through the REAL gateway handler (capability coverage, Documents gap; ADR-0098).
 *
 * Empty, malformed and very large files, and hostile names, each either accepted and carried all the way to the row the
 * Docs screen reads (and to search, where the file can be read), or refused with a sentence a person can act on. And the
 * property no single test held before: an upload NEVER leaves an object in storage that no row points at. Stubbed Deno and
 * a fake Supabase (the harness of document-upload.test.ts) that records every object written and every object removed,
 * so "orphan" is a set difference, asserted after every case.
 */
import { readFileSync } from 'node:fs'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const OFFICE = '2a2cd4d4-48c9-41ba-8271-a798631997da'
const PROJECT = '6f1c2b8e-0000-4000-8000-0000000000aa'
const MIB = 1024 * 1024
const jwt = `${'a'.repeat(30)}.${'b'.repeat(30)}.${'c'.repeat(30)}`
const b64 = (b: Uint8Array | string): string =>
  Buffer.from(typeof b === 'string' ? new TextEncoder().encode(b) : b).toString('base64')
const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/

type Handler = (r: Request) => Promise<Response>
let handler: Handler
let session = 0
// What the fake storage holds: written minus removed. An orphan is a path in here that no recorded row names.
const written: string[] = []
const removed: string[] = []
const recorded: Record<string, unknown>[] = []
const indexed: Record<string, unknown>[] = []
const mode = { put: 'ok', record: 'ok', remove: 'ok' } as {
  put: 'ok' | 'fail'
  record: 'ok' | 'http500' | 'refuse'
  remove: 'ok' | 'fail'
}

const answer = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const u = String(url)
  if (u.endsWith('/auth/v1/user'))
    return new Response(JSON.stringify({ id: 'auth-1', email: 'sam@example.com' }), { status: 200 })
  if (u.endsWith('/rpc/principal_for_session'))
    return new Response(
      JSON.stringify({
        member: { ok: true, owner_key: 'sam', kind: 'person' },
        office: { ok: true, office_id: OFFICE },
      }),
      { status: 200 },
    )
  if (/\/storage\/v1\/object\/files\//.test(u)) {
    const path = decodeURIComponent(u.split('/storage/v1/object/files/')[1] ?? '')
    if (init?.method === 'DELETE') {
      if (mode.remove === 'fail') return new Response('nope', { status: 500 })
      removed.push(path)
      return new Response('{}', { status: 200 })
    }
    if (mode.put === 'fail') return new Response('full', { status: 500 })
    written.push(path)
    return new Response('{"Key":"files/x"}', { status: 200 })
  }
  if (u.endsWith('/rpc/hq_upload_target'))
    return new Response(JSON.stringify({ ok: true, project_id: PROJECT }), { status: 200 })
  if (u.endsWith('/rpc/record_file_document')) {
    if (mode.record === 'http500') return new Response('{"message":"boom"}', { status: 500 })
    if (mode.record === 'refuse')
      return new Response(JSON.stringify({ error: 'no such dashboard project' }), { status: 200 })
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    recorded.push(body)
    return new Response(
      JSON.stringify({ document_id: `doc-${String(recorded.length)}`, already_there: false }),
      { status: 200 },
    )
  }
  if (u.endsWith('/rpc/index_file_text')) {
    indexed.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
    return new Response(JSON.stringify({ indexed: true }), { status: 200 })
  }
  return new Response('{}', { status: 200 })
}

beforeAll(async () => {
  vi.stubGlobal('Deno', {
    env: {
      get: (k: string): string | undefined =>
        ({
          HQ_API_TOKEN: 'machine-key-for-tests',
          SUPABASE_URL: 'https://db.test',
          SUPABASE_SERVICE_ROLE_KEY: 'service',
          SUPABASE_ANON_KEY: 'anon',
        })[k],
    },
    serve: (h: Handler) => {
      handler = h
    },
  })
  vi.stubGlobal('fetch', vi.fn(answer))
  const gateway = '../../supabase/functions/hq-api/index.ts'
  await import(/* @vite-ignore */ gateway)
})

afterEach(() => {
  // THE PROPERTY, after every case: whatever is still in storage is named by a row.
  const held = written.filter((p) => !removed.includes(p))
  const rows = new Set(recorded.map((r) => String(r.p_storage_path)))
  expect(held.filter((p) => !rows.has(p))).toEqual([])
  written.length = 0
  removed.length = 0
  recorded.length = 0
  indexed.length = 0
  mode.put = 'ok'
  mode.record = 'ok'
  mode.remove = 'ok'
  vi.restoreAllMocks()
})

// The gateway's reply: a refusal carries `error`, a filed upload carries `result`.
type Reply = {
  error?: unknown
  result?: { searchable?: boolean; why?: unknown; [k: string]: unknown }
}

const upload = async (args: Record<string, unknown>): Promise<{ status: number; body: Reply }> => {
  session += 1
  const res = await handler(
    new Request('https://gw.test/', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${jwt}e${String(session)}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ action: 'document_upload', args: { p_project_id: PROJECT, ...args } }),
    }),
  )
  return { status: res.status, body: (await res.json()) as Reply }
}

describe('an empty file is refused in words, and nothing is stored', () => {
  it('from Team HQ, which sends a 0-byte file as an empty payload', async () => {
    const r = await upload({ p_name: 'empty.pdf', p_mime: 'application/pdf', p_base64: '' })
    expect(r).toEqual({ status: 400, body: { error: 'that file is empty' } })
    expect(written).toEqual([])
  })

  it('from the classic page, which sends the bare data URL prefix', async () => {
    const r = await upload({ p_name: 'empty.txt', p_base64: 'data:text/plain;base64,' })
    expect(r).toEqual({ status: 400, body: { error: 'that file is empty' } })
    expect(written).toEqual([])
  })
})

describe('a malformed file', () => {
  it('that is not base64 at all is refused as unreadable, and nothing is stored', async () => {
    const r = await upload({ p_name: 'x.pdf', p_base64: '%%% not base64 %%%' })
    expect(r).toEqual({ status: 400, body: { error: 'that file could not be read' } })
    expect(written).toEqual([])
  })

  it.each([
    ['a .pdf that is not a PDF', 'report.pdf', 'application/pdf', b64('this is not a pdf at all')],
    [
      'a .docx of random bytes',
      'contract.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      b64(Uint8Array.from({ length: 4096 }, (_, i) => (i * 7919) % 251)),
    ],
    [
      'a truncated PDF',
      'cut.pdf',
      'application/pdf',
      b64('%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pa'),
    ],
    ['a picture named as a spreadsheet', 'photo.xlsx', 'image/png', b64('\x89PNG\r\n\x1a\nxxxx')],
  ])(
    '%s is stored and filed as it arrived, and the reply says it is not searchable',
    async (_, name, mime, data) => {
      const r = await upload({ p_name: name, p_mime: mime, p_base64: data })
      expect(r.status).toBe(200)
      expect(written).toHaveLength(1)
      expect(recorded).toHaveLength(1)
      expect(recorded[0]?.p_mime_type).toBe(mime)
      expect(recorded[0]?.p_title).toBe(name)
      expect(r.body.result?.searchable).toBe(false)
      expect(typeof r.body.result?.why).toBe('string')
      expect(indexed).toEqual([])
    },
  )

  it('CONTROL: a readable text file is filed AND indexed, so "not searchable" above is about the file', async () => {
    const r = await upload({
      p_name: 'notes.txt',
      p_mime: 'text/plain',
      p_base64: b64('The budget is 4,000.'),
    })
    expect(r.status).toBe(200)
    expect(r.body.result?.searchable).toBe(true)
    expect(indexed[0]?.p_text).toBe('The budget is 4,000.')
  })
})

describe('a very large file, at and just over the 8 MB the gateway takes', () => {
  it('exactly 8 MiB is stored and filed with its real size', async () => {
    const r = await upload({
      p_name: 'big.bin',
      p_mime: 'application/octet-stream',
      p_base64: b64(new Uint8Array(8 * MIB)),
    })
    expect(r.status).toBe(200)
    expect(recorded[0]?.p_byte_size).toBe(8 * MIB)
  })

  it('one byte more is refused with its size, which never reads as the limit, and nothing is stored', async () => {
    const r = await upload({
      p_name: 'big.bin',
      p_mime: 'application/octet-stream',
      p_base64: b64(new Uint8Array(8 * MIB + 1)),
    })
    expect(r.status).toBe(400)
    expect(r.body.error).toBe(
      'that file is 8.1 MB and the limit here is 8 MB. Attach it to a source the office can read instead (Drive or Notion).',
    )
    expect(written).toEqual([])
  })
})

describe('a hostile name is a title, never a path', () => {
  const pathShape = new RegExp(`^${PROJECT}/upload/[0-9a-f-]{36}(\\.[a-z0-9]{1,8})?$`)

  it.each([
    ['../../x', '../../x', ''],
    ['..\\..\\Windows\\system32\\evil.dll', '..\\..\\Windows\\system32\\evil.dll', '.dll'],
    [
      "x'); drop table public.documents; --.pdf",
      "x'); drop table public.documents; --.pdf",
      '.pdf',
    ],
    ['<img src=x onerror=alert(1)>.html', '<img src=x onerror=alert(1)>.html', '.html'],
    ['تقرير نهائي.pdf', 'تقرير نهائي.pdf', '.pdf'],
  ])(
    '%s is filed under that title, in the project folder, under a fresh id',
    async (name, title, ext) => {
      const r = await upload({ p_name: name, p_mime: 'text/plain', p_base64: b64('hello') })
      expect(r.status).toBe(200)
      expect(written[0]).toMatch(pathShape)
      expect(written[0]?.endsWith(ext)).toBe(true)
      expect(written[0]).not.toContain('..')
      expect(recorded[0]?.p_title).toBe(title)
    },
  )

  it('a NUL in the name is taken out, so the row can be written (it used to fail after the bytes were stored)', async () => {
    const r = await upload({ p_name: `evil${String.fromCharCode(0)}.txt`, p_base64: b64('x') })
    expect(r.status).toBe(200)
    expect(recorded[0]?.p_title).toBe('evil.txt')
  })

  it('a very long name is cut at 200 whole characters; half an emoji never reaches the row', async () => {
    const r = await upload({ p_name: `a${'😀'.repeat(400)}.txt`, p_base64: b64('x') })
    expect(r.status).toBe(200)
    const title = String(recorded[0]?.p_title)
    expect(Array.from(title)).toHaveLength(200)
    expect(loneSurrogate.test(title)).toBe(false)
  })

  it('a name made only of control characters is refused like a blank one, and nothing is stored', async () => {
    const r = await upload({ p_name: String.fromCharCode(0, 1, 2), p_base64: b64('x') })
    expect(r).toEqual({ status: 400, body: { error: 'the file needs a name' } })
    expect(written).toEqual([])
  })
})

describe('no orphan: an object is never left in storage without its row', () => {
  it('when the row fails, the stored object is taken back and the reply says so', async () => {
    mode.record = 'http500'
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const r = await upload({ p_name: 'a.txt', p_base64: b64('x') })
    expect(r).toEqual({
      status: 502,
      body: { error: 'the file could not be filed, so it was not kept. Try again.' },
    })
    expect(written).toHaveLength(1)
    expect(removed).toEqual(written)
  })

  it('when the database refuses the row (a 200 carrying an error), it is a refusal, and the object is taken back', async () => {
    mode.record = 'refuse'
    const r = await upload({ p_name: 'a.txt', p_base64: b64('x') })
    expect(r).toEqual({
      status: 409,
      body: { error: 'no such dashboard project, so the file was not kept' },
    })
    expect(removed).toEqual(written)
  })

  it('when the object cannot be taken back either, the reply says it was stored and the path is logged', async () => {
    mode.record = 'http500'
    mode.remove = 'fail'
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const r = await upload({ p_name: 'a.txt', p_base64: b64('x') })
    expect(r).toEqual({
      status: 502,
      body: { error: 'the file was stored but could not be filed' },
    })
    expect(logged.mock.calls.some((c) => String(c[0]).includes(String(written[0])))).toBe(true)
    // The one case the property cannot hold, and it is named rather than hidden: drop it from the after-each check.
    written.length = 0
  })

  it('when storage refuses the bytes, no row is asked for and nothing is left', async () => {
    mode.put = 'fail'
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const r = await upload({ p_name: 'a.txt', p_base64: b64('x') })
    expect(r).toEqual({ status: 502, body: { error: 'the file could not be stored' } })
    expect(recorded).toEqual([])
  })
})

describe('Team HQ sends the type the browser read, so the Docs screen can preview what was added', () => {
  it('every upload the Docs workspace sends carries p_mime from the file (it sent none, so every file was octet-stream)', () => {
    const wire = readFileSync('web/studio/bc/wire.js', 'utf8')
    // Each call, up to the end of its argument object. The queue (F29) is the one sender today; a second added later is
    // held to the same rule.
    const calls = wire
      .split("act('document_upload'")
      .slice(1)
      .map((rest) => rest.slice(0, rest.indexOf('})')))
    expect(calls.length).toBeGreaterThan(0)
    for (const call of calls)
      expect(call).toMatch(/p_mime: (?:\w+\.)?file\.type \|\| 'application\/octet-stream'/)
  })
})
