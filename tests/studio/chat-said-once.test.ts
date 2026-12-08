/*
  A request the team takes is acknowledged ONCE, below what was asked, and finishing it re-reads the office
  (cowork session, 7 December 2026, F06 and F07).

  F06: the voice door's sentence ("Right — I have put that to the team. It takes a few minutes…") was drawn as the office's
  message, ABOVE the person's own words (its time came from the server, the person's from the browser), and the status line
  that follows the job repeated it underneath. It promised minutes when the answer came in ten seconds.

  F07: a task the team filed from the chat did not appear in To-dos or the Card Table until a reload, because finishing the
  job re-read the conversation and nothing else. `whenWorkSettles` is how the page asks to re-read the office.

  Driven through the module's real exports with a stub `fetch` and a stub `localStorage`, as chat-retry.test.ts is.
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
  send: (slug: string, text: string, context: unknown, to?: string, also?: string[]) => Row[]
  ask: (slug: string, text: string, context: unknown, token: string) => Promise<Row[]>
  thread: (slug: string) => Row[]
  clear: (slug: string) => void
  load: (slug: string, projectId: string, token: string) => Promise<Row[] | null>
  whenWorkSettles: (fn: (slug: string, state: string) => unknown) => void
}

const SLUG = 'ai-learning'
let JOB = 'job-said-once-0'
let jobs = 0
const store = new Map<string, string>()
let statuses: string[] = []
/** What the office's record of the conversation holds (the `conversation` read). */
let conversation: Row[] = []

beforeEach(() => {
  vi.useFakeTimers()
  store.clear()
  statuses = ['queued', 'working', 'done']
  conversation = []
  // A job id of its own per test: a job still followed from an earlier test is never followed twice.
  jobs += 1
  JOB = `job-said-once-${jobs}`
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  })
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string }) => {
    if (init?.method === 'POST') {
      return new Response(
        JSON.stringify({
          speak:
            'Right — I have put that to the team. It takes a few minutes. The answer will appear in your chat.',
          did: 'delegated',
          job_id: JOB,
        }),
        { status: 200 },
      )
    }
    if (String(url).includes('section=turn_status')) {
      const state = statuses.length > 1 ? (statuses.shift() as string) : (statuses[0] as string)
      return new Response(
        JSON.stringify({ data: { job_id: JOB, state, working: [], outputs: [] } }),
        {
          status: 200,
        },
      )
    }
    if (String(url).includes('section=conversation')) {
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

async function askTheTeam(): Promise<void> {
  chat.clear(SLUG)
  chat.send(SLUG, 'Add a task to call the caterers, assigned to Emma', null)
  const asked = chat.ask(SLUG, 'Add a task to call the caterers, assigned to Emma', null, 'tok')
  await vi.advanceTimersByTimeAsync(100)
  await asked
}

describe('F06: a request the team takes is acknowledged once, below what was asked', () => {
  it('draws one status line in the office’s words, not the voice door’s sentence and a status line', async () => {
    await askTheTeam()
    const office = chat.thread(SLUG).filter((m) => m.from !== 'grant')
    expect(office).toHaveLength(1)
    expect(office[0]?.id).toBe(`turn-${JOB}`)
    expect(String(office[0]?.say ?? '')).toMatch(/put that to the team/)
    const words = chat
      .thread(SLUG)
      .map((m) => `${String(m.text ?? '')} ${String(m.say ?? '')}`)
      .join(' ')
    expect(words).not.toMatch(/few minutes/)
  })

  it('draws the acknowledgement below the person’s words when the office’s clock is ahead of this page’s', async () => {
    await askTheTeam()
    // The office's copy of what was said, stamped thirty seconds after the waiting line, as a server clock ahead of the
    // browser's gives. Sorted by time alone, the waiting line was drawn above it.
    conversation = [
      {
        message_id: 'said-1',
        kind: 'said',
        body: 'Add a task to call the caterers, assigned to Emma',
        at: new Date(Date.now() + 30_000).toISOString(),
      },
    ]
    await chat.load(SLUG, 'project-1', 'tok')
    const ids = chat.thread(SLUG).map((m) => m.id)
    expect(ids.indexOf('said-1')).toBeGreaterThanOrEqual(0)
    expect(ids.indexOf('said-1')).toBeLessThan(ids.indexOf(`turn-${JOB}`))
  })

  it('keeps an answered message where its time puts it: only a waiting line is held below', async () => {
    chat.clear(SLUG)
    const t0 = Date.now()
    conversation = [
      {
        message_id: 'later-q',
        kind: 'said',
        body: 'A later question',
        at: new Date(t0 + 60_000).toISOString(),
      },
      {
        message_id: 'early-a',
        kind: 'answered',
        from: 'emma',
        body: 'An earlier answer',
        at: new Date(t0).toISOString(),
      },
    ]
    await chat.load(SLUG, 'project-1', 'tok')
    expect(chat.thread(SLUG).map((m) => m.id)).toEqual(['early-a', 'later-q'])
  })
})

describe('F07: finishing the work tells the page to re-read the office', () => {
  it('calls what the page registered once, when the job is done, and removes the status line', async () => {
    const settled = vi.fn()
    chat.whenWorkSettles(settled)
    await askTheTeam()
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(3_100)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(6_200)
    expect(settled).toHaveBeenCalledTimes(1)
    expect(settled).toHaveBeenCalledWith(SLUG, 'done')
    // The record held no answer and the status none either: one more read a few seconds later, then the line gives way to
    // an honest last word (QA F16, F32), never to nothing.
    await vi.advanceTimersByTimeAsync(3_100)
    expect(chat.thread(SLUG).some((m) => m.id === `turn-${JOB}`)).toBe(false)
    expect(chat.thread(SLUG).some((m) => m.id === `turn-silent-${JOB}`)).toBe(true)
  })

  it('a hook that throws does not stop the next one', async () => {
    const after = vi.fn()
    chat.whenWorkSettles(() => {
      throw new Error('boom')
    })
    chat.whenWorkSettles(async () => {
      throw new Error('later boom')
    })
    chat.whenWorkSettles(after)
    statuses = ['done']
    await askTheTeam()
    await vi.advanceTimersByTimeAsync(3_100)
    expect(after).toHaveBeenCalled()
  })
})
