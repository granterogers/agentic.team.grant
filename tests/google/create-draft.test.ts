/**
 * R172: the Gmail writer makes a draft and nothing else (#172, ADR-0087).
 *
 * `createDraft` is the one write `src/google/mail.ts` makes. Driven against a stand-in Google that records every
 * request: the reply is threaded, its words are exactly the ones given, a header cannot be smuggled in through the
 * original's subject, and across every path - success and each refusal - no request ever names a send endpoint.
 */
import { describe, expect, it } from 'vitest'
import { createDraft, DRAFT_ENDPOINTS, replyMessage } from '../../src/google/mail.ts'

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
    expect([DRAFT_ENDPOINTS.drafts, DRAFT_ENDPOINTS.message('x')].join(' ')).not.toMatch(NO_SENDING)
  })
})
