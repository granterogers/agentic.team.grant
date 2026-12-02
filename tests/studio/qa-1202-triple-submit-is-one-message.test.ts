/*
  QA round of 2 December 2026, B4-28: "Add a to-do: call the caterers by Friday, assigned to Emma." was filed three times
  in 0.7 s from one visit, each with its own message id, and the office answered three times. The office must keep treating
  the same words under two message ids as two commands (a proven rule), so the repeat is stopped in the browser: the same
  words sent again to the same project within three seconds, while the first is still going out, are one message.

  Driven through chat.js's real exports with a stub fetch and a stub localStorage, as chat-retry.test.ts is.
*/
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../web/studio/backend.js', async (real) => ({
  ...(await real<Record<string, unknown>>()),
  HQ_API: 'https://office.test/functions/v1/hq-api',
  VOICE: 'https://office.test/functions/v1/voice',
  UNCONFIGURED: 'no office configured',
}))
// chat.js asks whether a person is signed in (the prototype's conversations are only for somebody who is not) and whether
// they are a public Sample visitor (who asks through a different door). A retry is an ordinary signed-in person's act.
vi.mock('../../web/studio/session.js', () => ({
  forget: () => undefined,
  signedIn: () => true,
  isSample: () => false,
  visitorId: () => '',
}))

type Row = Record<string, unknown>
type Chat = {
  send: (slug: string, text: string, context: unknown, to?: string, also?: string[]) => Row[]
  ask: (
    slug: string,
    text: string,
    context: unknown,
    token: string,
    to?: string,
    also?: string[],
    onState?: () => void,
  ) => Promise<Row[]>
  retry: (slug: string, id: string, token: string, onState?: () => void) => Promise<Row[]>
  thread: (slug: string) => Row[]
  clear: (slug: string) => void
}

const SLUG = 'ai-learning'
const store = new Map<string, string>()
let bodies: Record<string, unknown>[] = []
let respond: () => Promise<Response>

beforeEach(() => {
  vi.useFakeTimers()
  store.clear()
  bodies = []
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  })
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    bodies.push(JSON.parse(init.body) as Record<string, unknown>)
    return respond()
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// Through a variable, as tests/bc does: the studio is plain JavaScript with no types.
const WHERE = '../../web/studio/chat.js'
const chat = (await import(WHERE)) as Chat
const ok = (speak: string) => async () =>
  new Response(JSON.stringify({ speak, did: 'answered' }), { status: 200 })
/** A reply that arrives only when the test releases it, so the waiting states can be seen. */
const held = () => {
  let release: () => void = () => undefined
  const gate = new Promise<void>((r) => {
    release = r
  })
  respond = async () => {
    await gate
    return ok('Here is the answer.')()
  }
  return () => release()
}

const WORDS = 'Add a to-do: call the caterers by Friday, assigned to Emma.'
const sendAndAsk = (text: string) => {
  chat.send(SLUG, text, null)
  return chat.ask(SLUG, text, null, 'tok')
}

describe('the same words sent three times while the first is in flight are one message (B4-28)', () => {
  it('files one request and shows one message', async () => {
    chat.clear(SLUG)
    const release = held()
    const asks = [sendAndAsk(WORDS), sendAndAsk(WORDS), sendAndAsk(WORDS)]
    await vi.advanceTimersByTimeAsync(10)
    release()
    await vi.runAllTimersAsync()
    await Promise.all(asks)
    expect(bodies).toHaveLength(1)
    expect(chat.thread(SLUG).filter((m) => m.from === 'grant')).toHaveLength(1)
  })

  it('control: different words are two messages', async () => {
    chat.clear(SLUG)
    const release = held()
    const a = sendAndAsk(WORDS)
    await vi.advanceTimersByTimeAsync(5)
    const b = sendAndAsk('And book the van.')
    release()
    await vi.runAllTimersAsync()
    await Promise.all([a, b])
    expect(bodies).toHaveLength(2)
  })

  it('control: the same words after the first has been answered are a new message', async () => {
    chat.clear(SLUG)
    respond = ok('Done.')
    await sendAndAsk(WORDS)
    await vi.runAllTimersAsync()
    await vi.advanceTimersByTimeAsync(5)
    const again = sendAndAsk(WORDS)
    await vi.runAllTimersAsync()
    await again
    expect(bodies).toHaveLength(2)
    expect(bodies[0]?.message).not.toBe(bodies[1]?.message)
  })

  it('control: the same words more than three seconds later are a new message, even while the first is still out', async () => {
    chat.clear(SLUG)
    const release = held()
    const a = sendAndAsk(WORDS)
    await vi.advanceTimersByTimeAsync(3_100)
    const b = sendAndAsk(WORDS)
    release()
    await vi.runAllTimersAsync()
    await Promise.all([a, b])
    expect(bodies).toHaveLength(2)
  })
})
