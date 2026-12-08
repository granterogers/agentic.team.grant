/*
  The chat dock's merge of this device's rows with the office's record (QA session of 7 December 2026).

  F32  an answer stored by the office never appeared live: a background read removed the waiting row while the send was still
       running, and a finished turn's line was removed before the answer was on screen.
  F36  after a reload, old answers were drawn again at the bottom: a direct answer stayed in this browser's store for ever,
       and one row with no readable time switched sorting off for the whole thread.
  F37  a sent message vanished: it was hidden whenever the office held the same words, even words said earlier.
  F62  one send drawn twice.
  F30  a late answer sat under the next question and read as the answer to it.
  F40  a reload showed an older, shorter conversation: the store held a stale snapshot of the record.
  F14  the status line stepped back from "working" to "nobody has picked it up", and its clock went back to nought.

  Driven through the module's real exports with a stub fetch and a stub localStorage, as chat-said-once.test.ts is.
*/
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../web/studio/backend.js', async (real) => ({
  ...(await real<Record<string, unknown>>()),
  HQ_API: 'https://office.test/functions/v1/hq-api',
  VOICE: 'https://office.test/functions/v1/voice',
  UNCONFIGURED: 'no office configured',
}))
vi.mock('../../web/studio/session.js', () => ({
  forget: () => undefined,
  signedIn: () => true,
  isSample: () => false,
  visitorId: () => '',
  epoch: () => 0,
}))

type Row = Record<string, unknown>
type Chat = {
  send: (slug: string, text: string, context: unknown) => Row[]
  ask: (slug: string, text: string, context: unknown, token: string) => Promise<Row[]>
  thread: (slug: string) => Row[]
  clear: (slug: string) => void
  load: (slug: string, projectId: string, token: string) => Promise<Row[] | null>
  freshness: (slug: string) => string
}

let n = 0
let SLUG = 'qa-chat-0'
const store = new Map<string, string>()
let conversation: Row[] = []
let conversationFails = false
let statuses: Row[] = []
let turnReply: Row = {}
/** Resolves the /turn POST when called; until then the send is in flight. */
let releaseTurn: (() => void) | null = null
let holdTurn = false

beforeEach(() => {
  vi.useFakeTimers()
  store.clear()
  n += 1
  SLUG = `qa-chat-${n}`
  conversation = []
  conversationFails = false
  statuses = []
  holdTurn = false
  releaseTurn = null
  turnReply = { speak: 'Done.', did: 'answered', command_id: `cmd-${n}` }
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  })
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string }) => {
    if (init?.method === 'POST') {
      if (holdTurn) await new Promise<void>((ok) => (releaseTurn = ok))
      return new Response(JSON.stringify(turnReply), { status: 200 })
    }
    if (String(url).includes('section=turn_status')) {
      const st = statuses.length > 1 ? statuses.shift() : statuses[0]
      return new Response(JSON.stringify({ data: st ?? null }), { status: 200 })
    }
    if (String(url).includes('section=conversation')) {
      if (conversationFails) return new Response('{}', { status: 502 })
      return new Response(JSON.stringify({ data: conversation }), { status: 200 })
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200 })
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const WHERE = '../../web/studio/chat.js'
const chat = (await import(WHERE)) as Chat
const iso = (ms: number) => new Date(ms).toISOString()

describe('F32: an answer always has a row to land in', () => {
  it('a read that runs while the send is in flight keeps the waiting row, and the reply lands in it', async () => {
    holdTurn = true
    turnReply = { speak: 'ack', did: 'delegated', job_id: `job-${n}`, command_id: `cmd-${n}` }
    chat.send(SLUG, 'Sort out the thing with the venue.', null)
    const asked = chat.ask(SLUG, 'Sort out the thing with the venue.', null, 'tok')
    await vi.advanceTimersByTimeAsync(10)
    // The office has already filed the message (the voice door stores it first), and a background read sees it.
    conversation = [
      {
        message_id: `cmd-${n}`,
        kind: 'said',
        body: 'Sort out the thing with the venue.',
        at: iso(Date.now()),
      },
    ]
    await chat.load(SLUG, 'p1', 'tok')
    expect(chat.thread(SLUG).some((m) => m.pending === true)).toBe(true)
    releaseTurn?.()
    await vi.advanceTimersByTimeAsync(10)
    await asked
    expect(chat.thread(SLUG).some((m) => m.id === `turn-job-${n}`)).toBe(true)
  })

  it('a finished turn whose answer only the status holds draws it, once, and the record’s copy replaces it', async () => {
    turnReply = { speak: 'ack', did: 'delegated', job_id: `job-${n}`, command_id: `cmd-${n}` }
    statuses = [
      {
        state: 'done',
        outputs: [
          { id: `out-${n}`, who: 'chief-of-staff', at: iso(Date.now()), body: 'Total: £8,400' },
        ],
      },
    ]
    chat.send(SLUG, 'What is the total in Budget v1?', null)
    await chat.ask(SLUG, 'What is the total in Budget v1?', null, 'tok')
    // The record lags: it holds the question, not yet the answer.
    conversation = [
      {
        message_id: `cmd-${n}`,
        kind: 'said',
        body: 'What is the total in Budget v1?',
        at: iso(Date.now()),
        job: `job-${n}`,
      },
    ]
    await vi.advanceTimersByTimeAsync(3_100 + 4 * 3_100)
    const shown = chat.thread(SLUG)
    expect(shown.some((m) => m.id === `turn-job-${n}`)).toBe(false)
    expect(shown.filter((m) => m.text === 'Total: £8,400')).toHaveLength(1)
    // Now the record has caught up: still one copy, the office's.
    conversation = [
      ...conversation,
      {
        message_id: `out-${n}`,
        kind: 'answered',
        from: 'chief-of-staff',
        body: 'Total: £8,400',
        at: iso(Date.now()),
        job: `job-${n}`,
      },
    ]
    await chat.load(SLUG, 'p1', 'tok')
    const again = chat.thread(SLUG).filter((m) => m.text === 'Total: £8,400')
    expect(again).toHaveLength(1)
    expect(again[0]?.office).toBe(true)
  })
})

describe('F36: a reload never draws an answer twice or out of order', () => {
  it('a direct answer is drawn once when the record holds it, and leaves this browser’s store', async () => {
    const t = Date.now()
    turnReply = { speak: 'Here is the draft.', did: 'answered', command_id: `cmd-${n}` }
    chat.send(SLUG, 'Draft the decline email', null)
    await chat.ask(SLUG, 'Draft the decline email', null, 'tok')
    conversation = [
      {
        message_id: `cmd-${n}`,
        kind: 'said',
        body: 'Draft the decline email',
        at: iso(t + 500),
        job: `j-${n}`,
      },
      // The office's copy may be worded with different spacing: matched by the job, not by the words.
      {
        message_id: `a-${n}`,
        kind: 'answered',
        from: 'chief-of-staff',
        body: 'Here is  the draft.',
        at: iso(t + 900),
        job: `j-${n}`,
      },
    ]
    await chat.load(SLUG, 'p1', 'tok')
    const rows = chat.thread(SLUG)
    expect(rows.filter((m) => m.from === 'grant')).toHaveLength(1)
    expect(rows.filter((m) => m.from !== 'grant')).toHaveLength(1)
    const local = JSON.parse(store.get('studio.chat') ?? '{}')[SLUG] as Row[]
    expect(local.filter((m) => m.inflight === true)).toHaveLength(0)
  })

  it('one row with no readable time does not switch sorting off', async () => {
    const t = Date.now()
    conversation = [
      { message_id: 'q2', kind: 'said', body: 'second', at: iso(t + 2_000) },
      { message_id: 'q1', kind: 'said', body: 'first', at: iso(t) },
      { message_id: 'a0', kind: 'answered', from: 'chief-of-staff', body: 'no time', at: '' },
      {
        message_id: 'a2',
        kind: 'answered',
        from: 'chief-of-staff',
        body: 'to second',
        at: iso(t + 3_000),
      },
    ]
    await chat.load(SLUG, 'p1', 'tok')
    const ids = chat.thread(SLUG).map((m) => m.id)
    expect(ids.indexOf('q1')).toBeLessThan(ids.indexOf('q2'))
    expect(ids.indexOf('q2')).toBeLessThan(ids.indexOf('a2'))
  })
})

describe('F37: a sent message stays until the office holds it', () => {
  it('is not hidden by an older message with the same words', async () => {
    const t = Date.now()
    conversation = [{ message_id: 'old', kind: 'said', body: 'Stop.', at: iso(t - 10 * 60_000) }]
    await chat.load(SLUG, 'p1', 'tok')
    chat.send(SLUG, 'Stop.', null)
    const mine = chat.thread(SLUG).filter((m) => m.from === 'grant' && m.text === 'Stop.')
    expect(mine).toHaveLength(2)
  })

  it('is replaced by the office’s copy, never shown as nothing in between', async () => {
    turnReply = { speak: 'ack', did: 'delegated', job_id: `job-${n}`, command_id: `cmd-${n}` }
    chat.send(SLUG, 'Phone the venue right now.', null)
    await chat.ask(SLUG, 'Phone the venue right now.', null, 'tok')
    // A read that does not hold it yet keeps the local copy.
    await chat.load(SLUG, 'p1', 'tok')
    expect(chat.thread(SLUG).filter((m) => m.text === 'Phone the venue right now.')).toHaveLength(1)
    conversation = [
      {
        message_id: `cmd-${n}`,
        kind: 'said',
        body: 'Phone the venue right now.',
        at: iso(Date.now() + 1_000),
      },
    ]
    await chat.load(SLUG, 'p1', 'tok')
    const rows = chat.thread(SLUG).filter((m) => m.text === 'Phone the venue right now.')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.id).toBe(`cmd-${n}`)
  })
})

describe('F62: one send is one row', () => {
  it('two local rows for one office command are drawn once', async () => {
    store.set(
      'studio.chat',
      JSON.stringify({
        [SLUG]: [
          {
            id: 'm1',
            from: 'grant',
            text: 'What have you learned?',
            at: iso(Date.now()),
            inflight: true,
            command: 'c-dup',
          },
          {
            id: 'm2',
            from: 'grant',
            text: 'What have you learned?',
            at: iso(Date.now()),
            inflight: true,
            command: 'c-dup',
          },
          {
            id: 'turn-j-dup',
            from: 'the-office',
            at: iso(Date.now()),
            inflight: true,
            pending: true,
            waiting: 'queued',
          },
          {
            id: 'turn-j-dup',
            from: 'the-office',
            at: iso(Date.now()),
            inflight: true,
            pending: true,
            waiting: 'queued',
          },
        ],
      }),
    )
    conversation = []
    await chat.load(SLUG, 'p1', 'tok')
    const rows = chat.thread(SLUG)
    expect(rows.filter((m) => m.from === 'grant')).toHaveLength(1)
    expect(rows.filter((m) => m.id === 'turn-j-dup')).toHaveLength(1)
  })
})

describe('F30: a late answer says which question it answers', () => {
  it('is marked with the words it answers when another question sits above it', async () => {
    const t = Date.now()
    conversation = [
      {
        message_id: 'r10',
        kind: 'said',
        body: 'What is the total in Budget v1?',
        at: iso(t),
        job: 'j10',
      },
      {
        message_id: 'r5',
        kind: 'said',
        body: 'Summarise the Launch Brief.',
        at: iso(t + 60_000),
        job: 'j5',
      },
      {
        message_id: 'a10',
        kind: 'answered',
        from: 'chief-of-staff',
        body: 'Total: £8,400',
        at: iso(t + 150_000),
        job: 'j10',
      },
      {
        message_id: 'a5',
        kind: 'answered',
        from: 'chief-of-staff',
        body: 'Three bullets',
        at: iso(t + 160_000),
        job: 'j5',
      },
    ]
    await chat.load(SLUG, 'p1', 'tok')
    const rows = chat.thread(SLUG)
    expect(rows.find((m) => m.id === 'a10')?.about).toBe('What is the total in Budget v1?')
    expect(rows.find((m) => m.id === 'a5')?.about).toBeUndefined()
  })
})

describe('F40: a failed read never shows an old snapshot as the conversation', () => {
  it('says the record is stale and draws the copy kept from the last good read', async () => {
    conversation = [
      { message_id: 'x1', kind: 'said', body: 'one', at: iso(Date.now()) },
      {
        message_id: 'x2',
        kind: 'answered',
        from: 'chief-of-staff',
        body: 'two',
        at: iso(Date.now() + 1),
      },
    ]
    await chat.load(SLUG, 'p1', 'tok')
    expect(chat.freshness(SLUG)).toBe('fresh')
    conversationFails = true
    await chat.load(SLUG, 'p1', 'tok')
    expect(chat.freshness(SLUG)).toBe('stale')
    expect(chat.thread(SLUG).map((m) => m.id)).toEqual(['x1', 'x2'])
  })
})

describe('F14: the status line only moves forward and its clock keeps counting', () => {
  it('does not step back from working to queued, and keeps the time the message was sent', async () => {
    turnReply = { speak: 'ack', did: 'delegated', job_id: `job-${n}`, command_id: `cmd-${n}` }
    statuses = [{ state: 'working', working: ['Claire'] }, { state: 'queued' }, { state: 'queued' }]
    chat.send(SLUG, 'Add these as three to-dos', null)
    const before = chat.thread(SLUG).find((m) => m.pending === true)?.since
    await chat.ask(SLUG, 'Add these as three to-dos', null, 'tok')
    await vi.advanceTimersByTimeAsync(3_100)
    const row = () => chat.thread(SLUG).find((m) => m.id === `turn-job-${n}`)
    expect(String(row()?.say)).toMatch(/Claire is working on it/)
    await vi.advanceTimersByTimeAsync(6_200)
    expect(String(row()?.say)).toMatch(/Claire is working on it/)
    expect(row()?.since).toBe(before)
  })
})
