/**
 * R172: the Gmail writer makes a draft and nothing else (#172, ADR-0087).
 *
 * `createDraft` is the one write `src/google/mail.ts` makes. Driven against a stand-in Google that records every
 * request: the reply is threaded, its words are exactly the ones given, a header cannot be smuggled in through the
 * original's subject, and across every path - success and each refusal - no request ever names a send endpoint.
 */
import { describe, expect, it } from 'vitest'
import {
  createDraft,
  DRAFT_ATTACHMENTS_MOST_BYTES,
  DRAFT_ATTACHMENTS_MOST_FILES,
  DRAFT_ENDPOINTS,
  DRAFT_SIMPLE_UPLOAD_MOST_BYTES,
  GMAIL_MESSAGE_MOST_BYTES,
  replyMessage,
  uploadRequest,
} from '../../src/google/mail.ts'

const NO_SENDING = /\/send\b/

const db = (over: { enabled?: boolean } = {}) =>
  ({
    execute: async (q: string) => {
      if (q.includes("key = 'gmail.enabled'")) return { rows: [{ on: over.enabled ?? true }] }
      if (q.includes("key = 'google.client_id'")) {
        return { rows: [{ client_id: 'cid', client_secret: 'secret', refresh_token: 'refresh' }] }
      }
      return { rows: [] }
    },
  }) as never

const google = (opts: { scope?: string; message?: unknown; draft?: unknown } = {}) => {
  const requests: { url: string; method: string; body: string }[] = []
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    requests.push({ url, method: init?.method ?? 'GET', body: String(init?.body ?? '') })
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 })
    if (url === 'https://oauth2.googleapis.com/token') {
      return json({
        access_token: 'token',
        scope:
          opts.scope ??
          'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose',
      })
    }
    if (url.startsWith(DRAFT_ENDPOINTS.message('m-1'))) {
      return json(
        opts.message ?? {
          id: 'm-1',
          threadId: 't-1',
          payload: {
            headers: [
              { name: 'From', value: 'Ben <ben@example.com>' },
              { name: 'Reply-To', value: 'bookings@example.com' },
              { name: 'Subject', value: 'Re: Café booking' },
              { name: 'Message-ID', value: '<id-2@example.com>' },
              { name: 'References', value: '<id-1@example.com>' },
            ],
          },
        },
      )
    }
    if (url === DRAFT_ENDPOINTS.drafts)
      return json(opts.draft ?? { id: 'r-1', message: { threadId: 't-1' } })
    return new Response('{}', { status: 404 })
  }) as typeof fetch
  return { requests, fetchImpl }
}

const decode = (raw: string): string =>
  Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')

describe('R172 createDraft', () => {
  it('R172_c puts a threaded reply with exactly these words in Drafts, to the address replies are asked to go to', async () => {
    const g = google()
    const made = await createDraft(db(), {
      replyTo: 'm-1',
      body: 'Tuesday works — see you then.',
      fetchImpl: g.fetchImpl,
    })
    expect(made).toEqual({ ok: true, draftId: 'r-1', threadId: 't-1', subject: 'Re: Café booking' })
    const post = g.requests.find((r) => r.method === 'POST' && r.url === DRAFT_ENDPOINTS.drafts)
    const message = JSON.parse(post?.body ?? '{}').message as { raw: string; threadId: string }
    expect(message.threadId).toBe('t-1')
    const mime = decode(message.raw)
    expect(mime).toContain('To: bookings@example.com\r\n')
    // not "Re: Re:", and the accented subject travels as an encoded word
    expect(mime).toMatch(/Subject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=\r\n/)
    expect(mime).toContain('In-Reply-To: <id-2@example.com>\r\n')
    expect(mime).toContain('References: <id-1@example.com> <id-2@example.com>\r\n')
    const body = mime.split('\r\n\r\n')[1] ?? ''
    expect(Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8')).toBe(
      'Tuesday works — see you then.',
    )
    expect(g.requests.map((r) => r.method)).toEqual(['POST', 'GET', 'POST'])
    for (const r of g.requests) expect(r.url).not.toMatch(NO_SENDING)
  })

  it('R172_c CONTROL: no compose permission, switched off, or the message gone - each refuses, and nothing is drafted or sent', async () => {
    const readOnly = google({ scope: 'https://www.googleapis.com/auth/gmail.readonly' })
    const a = await createDraft(db(), { replyTo: 'm-1', body: 'x', fetchImpl: readOnly.fetchImpl })
    expect(a).toMatchObject({ ok: false, problem: 'missing_scope' })
    expect(String((a as { note: string }).note)).toContain('gmail.compose')

    const off = google()
    const b = await createDraft(db({ enabled: false }), {
      replyTo: 'm-1',
      body: 'x',
      fetchImpl: off.fetchImpl,
    })
    expect(b).toMatchObject({ ok: false, problem: 'switched_off' })
    expect(off.requests).toEqual([])

    const gone = google({ message: { error: { code: 404, message: 'Not Found' } } })
    const c = await createDraft(db(), { replyTo: 'm-1', body: 'x', fetchImpl: gone.fetchImpl })
    expect(c).toMatchObject({ ok: false, problem: 'not_found' })

    for (const g of [readOnly, off, gone]) {
      expect(g.requests.some((r) => r.url === DRAFT_ENDPOINTS.drafts)).toBe(false)
      for (const r of g.requests) expect(r.url).not.toMatch(NO_SENDING)
    }
  })

  it('R172_c a subject cannot start a header of its own', () => {
    const mime = replyMessage({
      from: 'a@example.com',
      replyTo: '',
      subject: 'Hello\r\nBcc: everyone@example.com',
      messageId: '',
      references: '',
      body: 'hi',
    })
    expect(mime.split('\r\n').filter((l) => l.startsWith('Bcc:'))).toEqual([])
    expect(mime).toContain('To: a@example.com\r\n')
    expect(mime).not.toContain('In-Reply-To')
  })

  it('R172_c no address the writer may call sends', () => {
    expect(
      [DRAFT_ENDPOINTS.drafts, DRAFT_ENDPOINTS.message('x'), DRAFT_ENDPOINTS.upload].join(' '),
    ).not.toMatch(NO_SENDING)
  })
})

/*
  R516: files with a draft (#516). The MIME a draft carries, the caps, and the upload address for a big one.
*/
const ORIGINAL = {
  from: 'Ben <ben@example.com>',
  replyTo: '',
  subject: 'Venue',
  messageId: '<id-2@example.com>',
  references: '',
  body: 'See attached.',
}
const pdf = (n: number, fill = 0x25): Uint8Array => new Uint8Array(n).fill(fill)

/** The message's parts, split on its own boundary, as header block and body. */
const partsOf = (mime: string, boundary: string): { head: string; body: string }[] => {
  const between = mime.split(`\r\n--${boundary}`)
  expect(between.at(-1)?.startsWith('--')).toBe(true) // the closing delimiter
  return between.slice(1, -1).map((p) => {
    const [head, ...rest] = p.replace(/^\r\n/, '').split('\r\n\r\n')
    return { head: head ?? '', body: rest.join('\r\n\r\n') }
  })
}

describe('R516 a draft that carries files', () => {
  it('R516_h is multipart/mixed: the words first, then each file, every base64 line at most 76 characters', () => {
    const bytes = pdf(1000, 0xfe)
    const mime = replyMessage(
      ORIGINAL,
      [{ filename: 'Floor plan.pdf', mime: 'application/pdf', bytes }],
      '=_ga_test',
    )
    const [head] = mime.split('\r\n\r\n')
    expect(head).toContain('Content-Type: multipart/mixed; boundary="=_ga_test"')
    expect(head).toContain('MIME-Version: 1.0')
    const parts = partsOf(mime, '=_ga_test')
    expect(parts.length).toBe(2)
    expect(parts[0]?.head).toBe(
      'Content-Type: text/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64',
    )
    expect(
      Buffer.from((parts[0]?.body ?? '').replace(/\r\n/g, ''), 'base64').toString('utf8'),
    ).toBe('See attached.')
    expect(parts[1]?.head).toContain('Content-Type: application/pdf;\r\n\tname="Floor plan.pdf"')
    expect(parts[1]?.head).toContain(
      'Content-Disposition: attachment;\r\n\tfilename="Floor plan.pdf"',
    )
    expect(parts[1]?.head).toContain('Content-Transfer-Encoding: base64')
    const lines = (parts[1]?.body ?? '').split('\r\n').filter((l) => l !== '')
    expect(lines.every((l) => l.length <= 76 && /^[A-Za-z0-9+/=]+$/.test(l))).toBe(true)
    expect(lines.slice(0, -1).every((l) => l.length === 76)).toBe(true)
    expect(Buffer.from(lines.join(''), 'base64').equals(Buffer.from(bytes))).toBe(true)
    // no line of the whole message runs past 998 characters (RFC 5322 §2.1.1)
    expect(mime.split('\r\n').every((l) => l.length <= 998)).toBe(true)
  })

  it('R516_h a non-ASCII filename travels exactly as RFC 2231 / RFC 5987 filename*, beside an ASCII stand-in', () => {
    const name = 'Été «final».pdf'
    const mime = replyMessage(
      ORIGINAL,
      [{ filename: name, mime: 'application/pdf', bytes: pdf(10) }],
      '=_ga_t',
    )
    const head = partsOf(mime, '=_ga_t')[1]?.head ?? ''
    expect(head).toContain('filename="_t_ _final_.pdf"')
    const star = /filename\*=UTF-8''([^\s;]+)/.exec(head)?.[1] ?? ''
    expect(star).not.toBe('')
    expect(decodeURIComponent(star)).toBe(name)
    // only attr-chars and %XX in the encoded value
    expect(star).toMatch(/^(?:[A-Za-z0-9!#$&+\-.^_`|~]|%[0-9A-F]{2})+$/)

    // a long one is cut into numbered continuations, each line short, and joins back to the exact name
    const long = `${'Überweisungsbestätigung '.repeat(5).trim()}.pdf`
    const folded =
      partsOf(
        replyMessage(
          ORIGINAL,
          [{ filename: long, mime: 'application/pdf', bytes: pdf(10) }],
          '=_ga_t',
        ),
        '=_ga_t',
      )[1]?.head ?? ''
    const pieces = [...folded.matchAll(/filename\*(\d+)\*=(?:UTF-8'')?([^\s;]+)/g)]
    expect(pieces.length).toBeGreaterThan(1)
    expect(pieces.map((m) => Number(m[1]))).toEqual(pieces.map((_, i) => i))
    expect(decodeURIComponent(pieces.map((m) => m[2]).join(''))).toBe(long)
    expect(folded.split('\r\n').every((l) => l.length <= 78)).toBe(true)
  })

  it('R516_h a filename or type cannot start a header of its own, end the quoted name, or escape its part', () => {
    const mime = replyMessage(
      ORIGINAL,
      [
        {
          filename: 'a"b\\c\r\nBcc: everyone@example.com\r\n\r\n--=_ga_x--.pdf',
          mime: 'application/pdf\r\nBcc: everyone@example.com',
          bytes: pdf(10),
        },
      ],
      '=_ga_t',
    )
    const lines = mime.split('\r\n')
    expect(lines.filter((l) => /^bcc:/i.test(l))).toEqual([])
    // the only lines that start a delimiter are the message's own: the filename began no part and closed nothing
    expect(lines.filter((l) => l.startsWith('--'))).toEqual(['--=_ga_t', '--=_ga_t', '--=_ga_t--'])
    expect(mime).toContain('Content-Type: application/octet-stream;')
    const head = partsOf(mime, '=_ga_t')[1]?.head ?? ''
    const quoted = /filename="([^"]*)"/.exec(head)?.[1] ?? ''
    expect(quoted).not.toMatch(/["\\\r\n]/)
    // a part that holds the boundary, and a boundary that is not a plain token, are refused rather than used
    expect(() =>
      replyMessage(
        ORIGINAL,
        [{ filename: 'x --=_ga_t y', mime: 'text/plain', bytes: pdf(1) }],
        '=_ga_t',
      ),
    ).toThrow('occurs in a part')
    expect(() =>
      replyMessage(
        ORIGINAL,
        [{ filename: 'x', mime: 'text/plain', bytes: pdf(1) }],
        'bad"boundary',
      ),
    ).toThrow()
  })

  it('R516_h CONTROL: with no files the message is exactly the single text part it always was', () => {
    expect(replyMessage(ORIGINAL)).toBe(replyMessage(ORIGINAL, []))
    expect(replyMessage(ORIGINAL)).toContain('Content-Type: text/plain; charset="UTF-8"\r\n')
    expect(replyMessage(ORIGINAL)).not.toContain('multipart')
  })

  it('R516_i files above the cap, too many files, or an empty one are refused before Google is asked anything', async () => {
    const g = google()
    const over = await createDraft(db(), {
      replyTo: 'm-1',
      body: 'x',
      attachments: [
        {
          filename: 'big.pdf',
          mime: 'application/pdf',
          bytes: pdf(DRAFT_ATTACHMENTS_MOST_BYTES + 1),
        },
      ],
      fetchImpl: g.fetchImpl,
    })
    expect(over).toMatchObject({ ok: false, problem: 'too_large' })
    expect(String((over as { note: string }).note)).toContain(
      'more than the 18.0 MB a draft can carry',
    )
    const many = await createDraft(db(), {
      replyTo: 'm-1',
      body: 'x',
      attachments: Array.from({ length: DRAFT_ATTACHMENTS_MOST_FILES + 1 }, (_, i) => ({
        filename: `f${String(i)}.txt`,
        mime: 'text/plain',
        bytes: pdf(1),
      })),
      fetchImpl: g.fetchImpl,
    })
    expect(many).toMatchObject({ ok: false, problem: 'too_large' })
    const empty = await createDraft(db(), {
      replyTo: 'm-1',
      body: 'x',
      attachments: [{ filename: 'e.txt', mime: 'text/plain', bytes: new Uint8Array(0) }],
      fetchImpl: g.fetchImpl,
    })
    expect(empty).toMatchObject({ ok: false, problem: 'bad_attachment' })
    expect(g.requests).toEqual([])
    // the caps sit under Gmail's own limit, base64 and line breaks included
    expect(DRAFT_ATTACHMENTS_MOST_BYTES * (4 / 3) * (78 / 76)).toBeLessThan(
      GMAIL_MESSAGE_MOST_BYTES,
    )
  })

  it('R516_j a small draft with a file goes up as JSON; one above about 5 MB goes through the upload address', async () => {
    const small = google()
    const a = await createDraft(db(), {
      replyTo: 'm-1',
      body: 'x',
      attachments: [{ filename: 'a.pdf', mime: 'application/pdf', bytes: pdf(1024) }],
      fetchImpl: small.fetchImpl,
    })
    expect(a.ok).toBe(true)
    expect(small.requests.at(-1)?.url).toBe(DRAFT_ENDPOINTS.drafts)

    const big = google()
    const uploads: { url: string; contentType: string; body: string }[] = []
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === DRAFT_ENDPOINTS.upload) {
        uploads.push({
          url,
          contentType: String(
            (init?.headers as Record<string, string> | undefined)?.['Content-Type'],
          ),
          body: String(init?.body ?? ''),
        })
        return new Response(JSON.stringify({ id: 'r-big', message: { threadId: 't-1' } }), {
          status: 200,
        })
      }
      return big.fetchImpl(input, init)
    }) as typeof fetch
    const bytes = pdf(DRAFT_SIMPLE_UPLOAD_MOST_BYTES, 0x41)
    const b = await createDraft(db(), {
      replyTo: 'm-1',
      body: 'x',
      attachments: [{ filename: 'plans.pdf', mime: 'application/pdf', bytes }],
      fetchImpl,
    })
    expect(b).toMatchObject({ ok: true, draftId: 'r-big' })
    expect(big.requests.some((r) => r.url === DRAFT_ENDPOINTS.drafts)).toBe(false)
    expect(uploads.length).toBe(1)
    const boundary = /boundary="([^"]+)"/.exec(uploads[0]?.contentType ?? '')?.[1] ?? ''
    expect(uploads[0]?.contentType).toMatch(/^multipart\/related; boundary="ga_upload_[0-9a-f]+"$/)
    const body = uploads[0]?.body ?? ''
    expect(
      body.startsWith(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{"message":{"threadId":"t-1"}}\r\n--${boundary}\r\nContent-Type: message/rfc822\r\n\r\nTo: bookings@example.com\r\n`,
      ),
    ).toBe(true)
    expect(body.endsWith(`\r\n--${boundary}--\r\n`)).toBe(true)
    expect(body).toContain('filename="plans.pdf"')
    expect(uploadRequest('raw', 't').body).toContain('Content-Type: message/rfc822')
    for (const r of [...big.requests, ...uploads]) expect(r.url).not.toMatch(NO_SENDING)
  })
})
