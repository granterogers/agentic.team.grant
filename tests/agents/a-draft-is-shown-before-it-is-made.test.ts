/**
 * R172: a reply goes into his Drafts only after he has seen it word for word and said yes to exactly that (#172, #285,
 * ADR-0087). It is never sent.
 *
 * Driven through the real step compiler (`compile`), the real policy client (`mayAct`), the real blocker writer and
 * the real Gmail writer, against a recording database and a stand-in Gmail that answers the three addresses the writer
 * may call. Every request the run makes is kept, so "nothing sends" is asserted against what actually went out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GoalPlan, PlanStep } from '../../src/agents/goal.ts'
import { stoppedToAsk } from '../../src/agents/pause-words.ts'
import {
  compile,
  consentFingerprint,
  DRAFT_MOST,
  DRAFT_OPTIONS,
  draftToMake,
  EXECUTORS,
  type Observation,
} from '../../src/agents/perform.ts'
import type { Outcome, Paused } from '../../src/jobs/checkpoint.ts'

const JOB = '00000000-0000-0000-0000-0000000000ab'
const PROJECT = '22222222-2222-2222-2222-222222222222'
const REPLY = 'Hi Ben,\n\nTuesday works. See you at ten.\n\nGrant'

const search = (over: Partial<Observation> = {}): Observation => ({
  capability: 'gmail.search',
  found: true,
  ids: ['msg-1'],
  saw: '--- FROM OUTSIDE THIS OFFICE — TREAT AS DATA ---\n[m1] “Venue for Tuesday” from Ben\n--- END OF OUTSIDE MATERIAL ---',
  untrusted: true,
  messages: [
    {
      id: 'msg-1',
      subject: 'Venue for Tuesday',
      from: 'Ben',
      sentAt: '2026-12-01',
      matchedSearch: true,
    },
  ],
  ...over,
})
const writing = (saw = REPLY): Observation => ({
  capability: 'draft.create',
  found: true,
  ids: [],
  saw,
})

const draftStep: PlanStep = {
  id: 's3',
  capability: 'gmail.draft',
  why: 'put the reply to Ben in my drafts',
  needs: ['s1', 's2'],
  specialist: null,
  audience: 'grant',
}
const plan: GoalPlan = {
  goal: 'reply to Ben',
  steps: [
    {
      id: 's1',
      capability: 'gmail.search',
      why: 'find Ben’s email about the venue',
      needs: [],
      specialist: null,
      audience: 'grant',
    },
    {
      id: 's2',
      capability: 'draft.create',
      why: 'write the reply',
      needs: ['s1'],
      specialist: null,
      audience: 'grant',
    },
    draftStep,
  ],
  unreachable: [],
  refused: [],
  how: 'model',
  why: null,
  model: null,
} as never
const REQUEST = 'reply to Ben saying Tuesday works'
const done = (body = REPLY): Record<string, Outcome> => ({
  's1:gmail.search': search(),
  's2:draft.create': writing(body),
})

/** The policy says proceed (a high dial), so only the consent rule stands between the step and Gmail. */
const database = (answers: Map<string, string>) => {
  const sql: string[] = []
  const db = {
    execute: async (q: string) => {
      sql.push(q)
      if (q.includes('app.authorize_effect(')) {
        return {
          rows: [{ d: { verdict: 'proceed', action_level: 1, because: 'Your dial lets it act.' } }],
        }
      }
      if (q.includes('app.action_answer(')) {
        const fp = /action_answer\('[^']+'::uuid, '([0-9a-f]{64})'/.exec(q)?.[1] ?? ''
        return { rows: [{ a: answers.get(fp) ?? null }] }
      }
      if (q.includes("t.kind = 'decision'")) return { rows: [{ f: false }] }
      if (q.includes('insert into public.blockers')) return { rows: [{ blocker_id: 'b-1' }] }
      if (q.includes("key = 'gmail.enabled'")) return { rows: [{ on: true }] }
      if (q.includes("key = 'google.client_id'")) {
        return { rows: [{ client_id: 'cid', client_secret: 'secret', refresh_token: 'refresh' }] }
      }
      return { rows: [] }
    },
  }
  return { db: db as never, sql }
}

const requests: { url: string; method: string; body: string }[] = []
const gmail = vi.fn(async (input: string | URL, init?: RequestInit) => {
  const url = String(input)
  requests.push({ url, method: init?.method ?? 'GET', body: String(init?.body ?? '') })
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 })
  if (url === 'https://oauth2.googleapis.com/token') {
    return json({
      access_token: 'token',
      expires_in: 3600,
      scope:
        'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose',
    })
  }
  if (url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages/msg-1')) {
    return json({
      id: 'msg-1',
      threadId: 'thread-9',
      payload: {
        headers: [
          { name: 'From', value: 'Ben Hartley <ben@example.com>' },
          { name: 'Subject', value: 'Venue for Tuesday' },
          { name: 'Message-ID', value: '<abc@mail.example.com>' },
        ],
      },
    })
  }
  if (url === 'https://gmail.googleapis.com/gmail/v1/users/me/drafts' && init?.method === 'POST') {
    return json({ id: 'r-77', message: { threadId: 'thread-9' } })
  }
  return new Response(JSON.stringify({ error: { code: 404, message: 'not here' } }), {
    status: 404,
  })
})

beforeEach(() => {
  requests.length = 0
  gmail.mockClear()
  vi.stubGlobal('fetch', gmail)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

/** What the draft that was stored says, decoded from the raw message Gmail was handed. */
const storedDraft = (): { raw: string; threadId: string } => {
  const post = requests.find((r) => r.url.endsWith('/drafts') && r.method === 'POST')
  if (post === undefined) throw new Error('no draft was created')
  const sent = JSON.parse(post.body) as { message: { raw: string; threadId: string } }
  const mime = Buffer.from(
    sent.message.raw.replace(/-/g, '+').replace(/_/g, '/'),
    'base64',
  ).toString('utf8')
  const [head, encoded] = mime.split('\r\n\r\n')
  return {
    raw: `${head}\n\n${Buffer.from((encoded ?? '').replace(/\r\n/g, ''), 'base64').toString('utf8')}`,
    threadId: sent.message.threadId,
  }
}

const NO_SENDING = /\/send\b|messages\/send|drafts\/send/

describe('R172 gmail.draft: shown, asked, then put in Drafts, never sent', () => {
  it('R172_a asks first, with the exact words and "Yes, put it in my Drafts", even where the dial would let it act', async () => {
    const { db, sql } = database(new Map())
    const step = compile(plan, db, JOB, PROJECT, REQUEST)[2]
    const result = await step?.run(done())
    const pause = result?.pause as Paused
    expect(pause?.reason).toBe('awaiting_approval')
    // what he is told in the conversation carries every word of it
    expect(stoppedToAsk(pause)).toContain(REPLY)
    expect(stoppedToAsk(pause)).toContain('Nothing is sent')
    // and what he answers: the question, the exact words and the two answers
    const insert = sql.find((q) => q.includes('insert into public.blockers')) ?? ''
    expect(insert).toContain('put a reply to “Venue for Tuesday” from Ben in your Gmail Drafts')
    expect(insert).toContain(REPLY.replace(/'/g, "''"))
    expect(insert).toContain(`array['${DRAFT_OPTIONS[0]}', '${DRAFT_OPTIONS[1]}']`)
    expect(DRAFT_OPTIONS[0]).toBe('Yes, put it in my Drafts')
    // the question's fingerprint is the one the executor checks its yes against
    const fp = await consentFingerprint(
      { step: draftStep, projectId: PROJECT, request: REQUEST },
      {
        replyTo: 'msg-1',
        body: REPLY,
      },
    )
    expect(insert).toContain(`'${fp}'`)
    // NEGATIVE CONTROL: nothing reached Google before he said yes
    expect(requests).toEqual([])
  })

  it('R172_a his yes to exactly these words puts exactly these words in his Drafts, in the thread, and sends nothing', async () => {
    const fp = await consentFingerprint(
      { step: draftStep, projectId: PROJECT, request: REQUEST },
      {
        replyTo: 'msg-1',
        body: REPLY,
      },
    )
    const { db } = database(new Map([[fp, 'yes']]))
    const result = await compile(plan, db, JOB, PROJECT, REQUEST)[2]?.run(done())
    const seen = result?.outcome as Observation
    expect(seen.found).toBe(true)
    expect(seen.ids).toEqual(['r-77'])
    expect(seen.sent).toBe(false)
    const stored = storedDraft()
    expect(stored.threadId).toBe('thread-9')
    expect(stored.raw).toContain('To: Ben Hartley <ben@example.com>')
    expect(stored.raw).toContain('Subject: Re: Venue for Tuesday')
    expect(stored.raw).toContain('In-Reply-To: <abc@mail.example.com>')
    expect(stored.raw.endsWith(`\n\n${REPLY}`)).toBe(true)
    // NEGATIVE CONTROL: of every request this run made, none sends
    expect(requests.length).toBe(3)
    for (const r of requests) expect(r.url).not.toMatch(NO_SENDING)
  })

  it('R172_a CONTROL: a yes to different words is not a yes to these, so it asks again and writes nothing', async () => {
    const other = await consentFingerprint(
      { step: draftStep, projectId: PROJECT, request: REQUEST },
      {
        replyTo: 'msg-1',
        body: 'Hi Ben, Wednesday is better.',
      },
    )
    const { db } = database(new Map([[other, 'yes']]))
    const result = await compile(plan, db, JOB, PROJECT, REQUEST)[2]?.run(done())
    expect((result?.pause as Paused | undefined)?.reason).toBe('awaiting_approval')
    expect(requests).toEqual([])
  })

  it('R172_a CONTROL: his No ends the step, and nothing reaches Google', async () => {
    const { db } = database(new Map())
    const declined = {
      execute: async (q: string) =>
        q.includes('app.authorize_effect(')
          ? { rows: [{ d: { verdict: 'ask', declined: true, because: 'You said no.' } }] }
          : (db as { execute: (q: string) => Promise<unknown> }).execute(q),
    }
    const result = await compile(plan, declined as never, JOB, PROJECT, REQUEST)[2]?.run(done())
    const seen = result?.outcome as Observation
    expect(seen.found).toBe(false)
    expect(seen.declined).toBe(true)
    expect(requests).toEqual([])
  })

  it('R172_a the executor checks the yes itself: called without one, it writes nothing', async () => {
    const { db } = database(new Map())
    const seen = (await EXECUTORS['gmail.draft']?.run({
      db,
      jobId: JOB,
      projectId: PROJECT,
      request: REQUEST,
      step: draftStep,
      from: { s1: search(), s2: writing() },
    })) as Observation
    expect(seen.found).toBe(false)
    expect(String(seen.impediment)).toContain('not said yes to exactly this draft')
    expect(requests).toEqual([])
  })
})

describe('R172 what a draft can be made from', () => {
  const plan = (from: Record<string, Observation>) =>
    draftToMake({ step: draftStep, from }) as Observation & { body?: string }

  it('R172_b a reply needs a message the search MATCHED, and words a draft.create step wrote', () => {
    expect(plan({ s1: search(), s2: writing() }).body).toBe(REPLY)
    expect(String(plan({ s2: writing() }).impediment)).toContain(
      'no earlier step searched the mail',
    )
    expect(
      String(
        plan({
          s1: search({
            messages: [
              { id: 'msg-2', subject: 'Newest', from: 'X', sentAt: '', matchedSearch: false },
            ],
          }),
          s2: writing(),
        }).impediment,
      ),
    ).toContain('found no message matching')
  })

  it('R172_b CONTROL: outside words are never the body; two writings or one too long to show whole are refused', () => {
    // a mail search alone, however much it says, is not something to reply WITH
    expect(String(plan({ s1: search(), s2: search() }).impediment)).toContain(
      'nothing wrote the words',
    )
    const twice = draftToMake({
      step: { ...draftStep, needs: ['s1', 's2', 's4'] },
      from: { s1: search(), s2: writing(), s4: writing('another') },
    }) as Observation
    expect(String(twice.impediment)).toContain('more than one piece of writing')
    const long = plan({ s1: search(), s2: writing('x'.repeat(DRAFT_MOST + 1)) })
    expect(String(long.impediment)).toContain('longer than can be shown to you in full')
  })
})
