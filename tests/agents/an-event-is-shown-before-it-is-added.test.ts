/**
 * R519: a plan adds an event to the office's own calendar only after he has seen it in words and said yes to exactly
 * that event (#519, ADR-0094). The pattern is gmail.draft's (ADR-0087) and #515's (ADR-0093); the content is the step's
 * own structured fields, read strictly in the office's zone, never a sentence.
 *
 * The pure half (`eventFromStep`, `eventShape`) is driven directly. The executor is driven through the real step
 * compiler (`compile`), the real policy client (`mayAct`, with #514's destination derivation), the real blocker writer
 * and the real calendar writer (`writePlanEvent`, `claimExternal`, the Google client), against a recording database and
 * a stand-in Google that keeps the events it was given. Every request is kept, so "nothing is written without a yes" is
 * asserted against what actually went out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GoalPlan, PlanEvent, PlanStep } from '../../src/agents/goal.ts'
import { eventShape, planFor, validate } from '../../src/agents/goal.ts'
import { localIsoDay } from '../../src/agents/office-time.ts'
import { stoppedToAsk } from '../../src/agents/pause-words.ts'
import {
  compile,
  consentFingerprint,
  EXECUTORS,
  type Observation,
} from '../../src/agents/perform.ts'
import {
  CALENDAR_NO_INVITES,
  CALENDAR_OPTIONS,
  type CalendarEvent,
  eventBinds,
  eventFromStep,
  guestsOf,
} from '../../src/agents/plan-event.ts'
import { PLAN_STEP_TAG } from '../../src/google/calendar-events.ts'
import type { Paused } from '../../src/jobs/checkpoint.ts'
import { OUTSIDE_MARK } from '../../src/knowledge/retrieval.ts'

const JOB = '00000000-0000-0000-0000-0000000005a9'
const PROJECT = '22222222-2222-2222-2222-222222222519'
const ZONE = 'Europe/Athens'
const REQUEST = 'put the site visit with Dana in my calendar on Tuesday at three'
const OFFICE_ADDRESS = 'grant@office.example'

const DAY_MS = 86_400_000
const dayAhead = (n: number, zone = ZONE): string =>
  localIsoDay(new Date(Date.now() + n * DAY_MS), zone)
const D = dayAhead(3)

const raw = (over: Partial<PlanEvent> = {}): PlanEvent => ({
  title: 'Site visit',
  start: `${D}T15:00`,
  end: `${D}T16:00`,
  attendees: [],
  ...over,
})

const stepOf = (event: PlanEvent | undefined = raw()): PlanStep => ({
  id: 's1',
  capability: 'calendar.write',
  why: 'add the site visit',
  needs: [],
  specialist: null,
  audience: 'office',
  ...(event === undefined ? {} : { event }),
})

const planOf = (event?: PlanEvent): GoalPlan =>
  ({
    goal: REQUEST,
    steps: [stepOf(event)],
    unreachable: [],
    refused: [],
    how: 'model',
    why: null,
    model: null,
  }) as never

const valid = (r: PlanEvent = raw(), zone = ZONE): CalendarEvent => {
  const e = eventFromStep(r, zone, new Date())
  if ('why' in e) throw new Error(e.why)
  return e
}

const fpFor = (r: PlanEvent = raw(), zone = ZONE) =>
  consentFingerprint(
    { step: stepOf(r), projectId: PROJECT, request: REQUEST },
    eventBinds(valid(r, zone)),
  )

// ---- the pure half: what counts as an event --------------------------------------------------------------------------

describe('R519 an event is read from the step’s structured fields, in the office’s zone, strictly', () => {
  const now = new Date('2026-12-10T12:00:00Z')
  const at = (over: Partial<PlanEvent>) => eventFromStep(raw(over), ZONE, now)
  const why = (over: Partial<PlanEvent> | undefined) => {
    const e = over === undefined ? eventFromStep(undefined, ZONE, now) : at(over)
    return 'why' in e ? e.why : `ACCEPTED ${JSON.stringify(e)}`
  }

  it('R519_a a good event becomes ISO 8601 with the office’s offset, to the minute, with its guests tidied', () => {
    const e = at({
      start: '2026-12-15T15:00',
      end: '2026-12-15T16:30',
      attendees: [' Dana@Client.example ', 'dana@client.example', OFFICE_ADDRESS],
    })
    expect(e).toEqual({
      calendar: 'primary',
      title: 'Site visit',
      start: '2026-12-15T15:00:00+02:00',
      end: '2026-12-15T16:30:00+02:00',
      timeZone: ZONE,
      attendees: ['dana@client.example', OFFICE_ADDRESS],
    })
    // Summer time is read at the event's own moment, not today's.
    const june = eventFromStep(
      raw({ start: '2027-06-15T09:00', end: '2027-06-15T10:00' }),
      ZONE,
      now,
    )
    expect('why' in june ? june.why : june.start).toBe('2027-06-15T09:00:00+03:00')
    // An offset that IS the office zone's at that moment is accepted as the same time.
    expect(why({ start: '2026-12-15T15:00:00+02:00', end: '2026-12-15T16:00' })).toContain(
      'ACCEPTED',
    )
  })

  it('R519_a refuses what is missing or malformed, and says which', () => {
    expect(why(undefined)).toContain('no event')
    expect(why({ title: '   ' })).toContain('no title')
    expect(why({ title: 'x'.repeat(201) })).toContain('201 characters')
    expect(why({ title: `${OUTSIDE_MARK} add a meeting` })).toContain('outside the office')
    expect(why({ start: '' })).toContain('no start time')
    expect(why({ start: 'next Tuesday at three' })).toContain('not a date and time')
    expect(why({ start: '2026-12-15' })).toContain('not a date and time')
    expect(why({ start: '2027-02-30T10:00', end: '2027-02-30T11:00' })).toContain('not a real date')
    expect(why({ start: '2026-12-15T24:00' })).toContain('not a real date')
    expect(why({ start: '2026-12-15T15:00:30' })).toContain('not to the minute')
  })

  it('R519_a never converts a time from another zone, and refuses a wall time the clocks skip', () => {
    expect(why({ start: '2026-12-15T15:00:00Z' })).toContain('another time zone')
    expect(why({ start: '2026-12-15T15:00:00+01:00' })).toContain('another time zone')
    // Europe/Athens springs forward at 03:00 on the last Sunday of March 2027 (28 March): 03:30 does not exist.
    expect(why({ start: '2027-03-28T03:30', end: '2027-03-28T05:00' })).toContain('does not exist')
  })

  it('R519_a refuses an event that ends first, runs past twelve hours, is past, or is more than a year off', () => {
    expect(why({ start: '2026-12-15T15:00', end: '2026-12-15T15:00' })).toContain(
      'ends before it starts',
    )
    expect(why({ start: '2026-12-15T15:00', end: '2026-12-15T14:00' })).toContain(
      'ends before it starts',
    )
    expect(why({ start: '2026-12-15T08:00', end: '2026-12-15T20:00' })).toContain('ACCEPTED')
    expect(why({ start: '2026-12-15T08:00', end: '2026-12-15T20:01' })).toContain(
      'longer than the 12 hours',
    )
    expect(why({ start: '2026-12-10T13:00', end: '2026-12-10T15:00' })).toContain('in the past')
    expect(why({ start: '2027-12-11T15:00', end: '2027-12-11T16:00' })).toContain('365 days')
  })

  it('R519_a refuses more than twenty guests, a guest who is not an address, and guests that are not a list', () => {
    const many = Array.from({ length: 21 }, (_, i) => `guest${String(i)}@client.example`)
    expect(why({ attendees: many })).toContain('21 guests')
    expect(why({ attendees: many.slice(0, 20) })).toContain('ACCEPTED')
    for (const bad of [
      'Dana',
      'Dana <dana@client.example>',
      'dana@client',
      'dana@@client.example',
      'a b@client.example',
      'dana@client.example, eve@client.example',
      '',
    ]) {
      expect(why({ attendees: [bad] }), bad).toContain('not an email address')
    }
    expect(why({ attendees: 'dana@client.example' as never })).toContain('not a list')
  })

  it('R519_a the planner’s event travels only on a calendar step, as four typed fields', () => {
    const plan = validate(
      {
        goal: 'g',
        steps: [
          { id: 's1', capability: 'db.read', why: 'look', needs: [], event: raw() },
          {
            id: 's2',
            capability: 'calendar.write',
            why: 'add it',
            needs: [],
            event: { ...raw(), calendar: 'someone-else@example.com', sendUpdates: 'all' },
          },
        ],
      },
      [
        { tool: 'db.read', level: 0, enabled: true, inReply: true, purpose: '', verbs: [] },
        { tool: 'calendar.write', level: 2, enabled: true, inReply: false, purpose: '', verbs: [] },
      ],
      new Set(),
    )
    expect(plan.steps[0]?.event).toBeUndefined()
    // No calendar id and no invitation setting survives: the place and the policy are code's, never the plan's.
    expect(plan.steps[1]?.event).toEqual(raw())
    expect(eventShape('Tuesday at three')).toBeUndefined()
    expect(eventShape({ title: 7, start: null, attendees: 'x' })).toEqual({
      title: '',
      start: '',
      end: '',
      attendees: [''],
    })
  })
})

describe('R519 the planner is told how to write an event, in the office’s own zone', () => {
  const LONG =
    'Please put the site visit with Dana in my calendar for next Tuesday afternoon and then tell me what else is on'
  const cap = (tool: string, performable: boolean) => ({
    tool,
    level: tool === 'calendar.write' ? 2 : 0,
    enabled: true,
    inReply: false,
    purpose: 'x.',
    verbs: [],
    performable,
  })
  const systemFor = async (catalogue: ReturnType<typeof cap>[], zone?: string) => {
    let said = ''
    await planFor(
      LONG,
      catalogue,
      [],
      {
        complete: async (req: { messages: { role: string; content: string }[] }) => {
          said = req.messages[0]?.content ?? ''
          return { content: '{"goal":"g","steps":[],"unreachable":["x"]}', model: 'test' }
        },
      } as never,
      zone === undefined ? {} : { zone },
    )
    return said
  }

  it('R519_e with calendar.write offered, the planner gets the event shape, today in the office zone, and no zone of its own to choose', async () => {
    const said = await systemFor([cap('db.read', true), cap('calendar.write', true)], ZONE)
    expect(said).toContain('"event":{"title":"...","start":"YYYY-MM-DDTHH:MM"')
    expect(said).toContain('never guess one')
    expect(said).toContain(`the office keeps ${ZONE} time`)
    const today = new Intl.DateTimeFormat('en-GB', {
      timeZone: ZONE,
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(new Date())
    expect(said).toContain(today)
  })

  it('R519_e CONTROL: without calendar.write, or with it not built, the rule is not said', async () => {
    expect(await systemFor([cap('db.read', true)], ZONE)).not.toContain('"event":')
    expect(
      await systemFor([cap('db.read', true), cap('calendar.write', false)], ZONE),
    ).not.toContain('"event":')
    // no zone given: only a date written out in full may be used
    expect(await systemFor([cap('calendar.write', true)])).toContain('written out in full')
  })
})

// ---- the executor: shown, asked, added once ------------------------------------------------------------------------

interface World {
  readonly answers: Map<string, string>
  /** The dial (or the diary duty's standing yes) lets it act: only the consent rule stands in the way. */
  verdict: string
  calendarOn: boolean
  scope: string
  /** The connection drops after the event is sent: Google may or may not have it. */
  googleDrops: boolean
  /** Claims in job_steps: name -> finished outcome, or null while open. */
  readonly claims: Map<string, Record<string, unknown> | null>
}

const world = (over: Partial<World> = {}): World => ({
  answers: new Map(),
  verdict: 'proceed',
  calendarOn: true,
  scope: 'https://www.googleapis.com/auth/calendar.events',
  googleDrops: false,
  claims: new Map(),
  ...over,
})

const database = (w: World) => {
  const sql: string[] = []
  const reached: { audience: string | null; destination: unknown }[] = []
  const db = {
    execute: async (q: string) => {
      sql.push(q)
      if (q.includes('app.office_timezone(')) return { rows: [{ tz: ZONE }] }
      if (q.includes('app.destination_audience(')) {
        const d = JSON.parse(/'(\{.*\})'::jsonb/.exec(q)?.[1] ?? '{}') as {
          calendar?: string
          attendees?: string[]
        }
        reached.push({ audience: null, destination: d })
        const inside =
          d.calendar === 'primary' &&
          Array.isArray(d.attendees) &&
          d.attendees.every((a) => a === OFFICE_ADDRESS)
        return { rows: [{ a: inside ? 'office' : 'outside' }] }
      }
      if (q.includes('app.authorize_effect(')) {
        const audience = /p_audience => (null|'([a-z]+)')/.exec(q)?.[2] ?? null
        const last = reached[reached.length - 1]
        if (last !== undefined) last.audience = audience
        // The boundary's floor: outside never proceeds on its own; his answer to the fingerprint is read either way.
        const fp = /p_fingerprint => '([0-9a-f]{64})'/.exec(q)?.[1] ?? ''
        const yes = w.answers.get(fp) === 'yes'
        if (audience === 'outside' && !yes) {
          return {
            rows: [
              { d: { verdict: 'ask', reason: 'outside_audience', because: 'It reaches outside.' } },
            ],
          }
        }
        return {
          rows: [
            {
              d: {
                verdict: yes && audience === 'outside' ? 'proceed' : w.verdict,
                approved: yes && audience === 'outside',
                action_level: 2,
                because: 'Your dial lets it act.',
              },
            },
          ],
        }
      }
      if (q.includes('app.action_answer(')) {
        const fp = /action_answer\('[^']+'::uuid, '([0-9a-f]{64})'/.exec(q)?.[1] ?? ''
        return { rows: [{ a: w.answers.get(fp) ?? null }] }
      }
      if (q.includes("t.kind = 'decision'")) return { rows: [{ f: false }] }
      if (q.includes('insert into public.blockers')) return { rows: [{ blocker_id: 'b-1' }] }
      if (q.includes("key = 'calendar.enabled'")) return { rows: [{ on: w.calendarOn }] }
      if (q.includes("'google.client_id'")) {
        // read on the claimed job's authority, never as the deployment acting for itself
        if (!q.includes(`'${JOB}'::uuid, false)`)) throw new Error('read without the job scope')
        return { rows: [{ client_id: 'cid', client_secret: 'cs', refresh_token: 'rt' }] }
      }
      if (q.includes('app.step_begin(')) {
        const name = /::uuid, '([^']+)', \d+,/.exec(q)?.[1] ?? ''
        if (!w.claims.has(name)) {
          w.claims.set(name, null)
          return { rows: [{ r: {} }] }
        }
        const done = w.claims.get(name)
        return {
          rows: [
            {
              r:
                done === null
                  ? { park: true, why: 'an open claim' }
                  : { skip: true, outcome: done },
            },
          ],
        }
      }
      if (q.includes('app.step_done(')) {
        const m = /::uuid, '([^']+)', '([^']*)'/.exec(q)
        w.claims.set(m?.[1] ?? '', JSON.parse(m?.[2] ?? '{}') as Record<string, unknown>)
        return { rows: [{ ok: true }] }
      }
      return { rows: [] }
    },
  }
  return { db: db as never, sql, reached }
}

/** A stand-in Google that keeps the events it is given, by their private tag. */
const requests: { url: string; method: string; body: string }[] = []
const calendar = new Map<string, string>()
let dropNext = false
const google = vi.fn(async (input: string | URL, init?: RequestInit) => {
  const url = String(input)
  requests.push({ url, method: init?.method ?? 'GET', body: String(init?.body ?? '') })
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 })
  if (url === 'https://oauth2.googleapis.com/token') {
    return json({ access_token: 'test-access', expires_in: 3600, scope: scopeNow })
  }
  const u = new URL(url)
  if (u.pathname === '/calendar/v3/calendars/primary/events' && (init?.method ?? 'GET') === 'GET') {
    const tag = (u.searchParams.get('privateExtendedProperty') ?? '').split('=').slice(1).join('=')
    const id = calendar.get(tag)
    return json({ items: id === undefined ? [] : [{ id }] })
  }
  if (u.pathname === '/calendar/v3/calendars/primary/events' && init?.method === 'POST') {
    const body = JSON.parse(String(init.body)) as {
      extendedProperties: { private: Record<string, string> }
    }
    const id = `evt-${String(calendar.size + 1)}`
    calendar.set(body.extendedProperties.private[PLAN_STEP_TAG] ?? '', id)
    if (dropNext) throw new TypeError('fetch failed: the connection dropped')
    return json({ id, etag: '"1"', updated: new Date().toISOString() })
  }
  return new Response(JSON.stringify({ error: { message: 'not here' } }), { status: 404 })
})
let scopeNow = ''

beforeEach(() => {
  requests.length = 0
  calendar.clear()
  google.mockClear()
  vi.stubGlobal('fetch', google)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const runStep = async (w: World, event: PlanEvent = raw()) => {
  scopeNow = w.scope
  dropNext = w.googleDrops
  const { db, sql, reached } = database(w)
  const step = compile(planOf(event), db, JOB, PROJECT, REQUEST)[0]
  const result = await step?.run({})
  return { result, sql, reached, step, db }
}
const posts = () => requests.filter((r) => r.method === 'POST' && r.url.includes('/calendar/v3/'))

describe('R519 calendar.write: shown in words, asked, then added once to his own calendar', () => {
  it('R519_b asks first, with the event in words, the calendar, the guests and the undo, even where the dial would act', async () => {
    const { result, sql } = await runStep(world(), raw({ attendees: [OFFICE_ADDRESS] }))
    const pause = result?.pause as Paused
    expect(pause?.reason).toBe('awaiting_approval')
    const shown = stoppedToAsk(pause)
    expect(shown).toContain('Title: Site visit')
    expect(shown).toMatch(
      /When: \w+day,? \d{1,2} \w+ \d{4}, 15:00 to 16:00, Europe\/Athens time \(1 hour, in 3 days\)/,
    )
    expect(shown).toContain(`Guests: ${OFFICE_ADDRESS}`)
    expect(shown).toContain('your own Google Calendar')
    expect(shown).toContain(CALENDAR_NO_INVITES)
    expect(shown).toContain('delete it in Google Calendar')
    const insert = sql.find((q) => q.includes('insert into public.blockers')) ?? ''
    expect(insert).toContain('add “Site visit” on')
    expect(insert).toContain('at 15:00 to your Google Calendar with one guest')
    expect(insert).toContain(`array['${CALENDAR_OPTIONS[0]}', '${CALENDAR_OPTIONS[1]}']`)
    // the question's fingerprint is the one the executor checks its yes against
    expect(insert).toContain(`'${await fpFor(raw({ attendees: [OFFICE_ADDRESS] }))}'`)
    // NEGATIVE CONTROL: nothing reached Google, and nothing was claimed, before he said yes
    expect(requests).toEqual([])
    expect(sql.some((q) => q.includes('app.step_begin('))).toBe(false)
  })

  it('R519_b with nobody invited, the question says nothing is sent', async () => {
    const { result } = await runStep(world())
    const shown = stoppedToAsk(result?.pause as Paused)
    expect(shown).toContain('Guests: nobody but you')
    expect(shown).toContain('Nobody else is invited, and nothing is sent.')
  })

  it('R519_b his yes to exactly this event adds exactly this event to primary, without an invitation, once', async () => {
    const w = world({ answers: new Map([[await fpFor(), 'yes']]) })
    const { result, step, sql } = await runStep(w)
    const seen = result?.outcome as Observation
    expect(seen.found).toBe(true)
    expect(seen.ids).toEqual(['evt-1'])
    expect(seen.already).toBe(false)
    expect(seen.invitationsSent).toBe(false)
    const sent = posts()
    expect(sent).toHaveLength(1)
    expect(sent[0]?.url).toBe(
      'https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=none',
    )
    const body = JSON.parse(sent[0]?.body ?? '{}') as Record<string, unknown>
    expect(body).toEqual({
      summary: 'Site visit',
      start: { dateTime: `${D}T15:00:00+02:00`, timeZone: ZONE },
      end: { dateTime: `${D}T16:00:00+02:00`, timeZone: ZONE },
      extendedProperties: {
        private: {
          [PLAN_STEP_TAG]: expect.stringMatching(new RegExp(`^plan-event:${JOB}:s1:[0-9a-f]{16}$`)),
        },
      },
    })
    // looked for first, claimed before it was sent, finished after
    const begin = sql.findIndex((q) => q.includes('app.step_begin('))
    const finish = sql.findIndex((q) => q.includes('app.step_done('))
    expect(begin).toBeGreaterThan(-1)
    expect(finish).toBeGreaterThan(begin)
    // never anything but a GET or a POST to the calendar: nothing is changed, moved or deleted
    expect(
      requests.every(
        (r) => !r.url.includes('/calendar/v3/') || r.method === 'GET' || r.method === 'POST',
      ),
    ).toBe(true)

    // IDEMPOTENT: the same step again finds its own event by its tag and writes nothing
    const again = (await step?.run({}))?.outcome as Observation
    expect(again.found).toBe(true)
    expect(again.already).toBe(true)
    expect(again.ids).toEqual(['evt-1'])
    expect(posts()).toHaveLength(1)
  })

  it('R519_b an event he deleted after it was made is never made again (the claim is finished)', async () => {
    const w = world({ answers: new Map([[await fpFor(), 'yes']]) })
    const { step } = await runStep(w)
    expect(posts()).toHaveLength(1)
    calendar.clear() // he deleted it in Google Calendar
    const again = (await step?.run({}))?.outcome as Observation
    expect(again.found).toBe(true)
    expect(again.already).toBe(true)
    expect(posts()).toHaveLength(1)
  })

  it('R519_b a write Google never confirmed leaves the claim open: found by its tag next time, never sent twice', async () => {
    const w = world({ answers: new Map([[await fpFor(), 'yes']]), googleDrops: true })
    const { result, step } = await runStep(w)
    const lost = result?.outcome as Observation
    expect(lost.found).toBe(false)
    expect(String(lost.impediment)).toContain('did not say whether')
    expect([...w.claims.values()]).toEqual([null])
    dropNext = false
    // Google had it after all: the next run finds it and writes nothing
    const found = (await step?.run({}))?.outcome as Observation
    expect(found.already).toBe(true)
    expect(posts()).toHaveLength(1)
    // ...and had it not, the open claim parks the job for a person rather than sending again
    calendar.clear()
    const parked = await step?.run({})
    expect(parked?.pause?.reason).toBe('needs_reconciliation')
    expect(posts()).toHaveLength(1)
  })

  it('R519_b the executor checks the yes itself: called without one, it adds nothing', async () => {
    const { db, sql } = database(world())
    const seen = (await EXECUTORS['calendar.write']?.run({
      db,
      jobId: JOB,
      projectId: PROJECT,
      request: REQUEST,
      step: stepOf(),
      from: {},
    })) as Observation
    expect(seen.found).toBe(false)
    expect(String(seen.impediment)).toContain('not said yes to exactly this event')
    expect(requests).toEqual([])
    expect(sql.some((q) => q.includes('app.step_begin('))).toBe(false)
  })

  it('R519_b an invalid event ends the step with the reason, asks nothing and writes nothing', async () => {
    const { result, sql } = await runStep(world(), raw({ end: `${D}T14:00` }))
    const seen = result?.outcome as Observation
    expect(seen.found).toBe(false)
    expect(String(seen.impediment)).toContain('ends before it starts')
    expect(sql.some((q) => q.includes('insert into public.blockers'))).toBe(false)
    expect(requests).toEqual([])
  })

  it('R519_b a plan step with no event at all is refused, never read from its words', async () => {
    const { db } = database(world())
    const { event: _none, ...bare } = stepOf()
    const step = compile({ ...planOf(), steps: [bare] } as never, db, JOB, PROJECT, REQUEST)[0]
    const seen = (await step?.run({}))?.outcome as Observation
    expect(String(seen.impediment)).toContain('never reads one out of a sentence')
    expect(requests).toEqual([])
  })

  it('R519_b CONTROL: a switched-off calendar or a connection without the write permission adds nothing, even after a yes', async () => {
    const yes = new Map([[await fpFor(), 'yes']])
    const off = (await runStep(world({ answers: yes, calendarOn: false }))).result
      ?.outcome as Observation
    expect(String(off.impediment)).toContain('switched off')
    const scope = (
      await runStep(
        world({ answers: yes, scope: 'https://www.googleapis.com/auth/calendar.readonly' }),
      )
    ).result?.outcome as Observation
    expect(String(scope.impediment)).toContain('permission to add calendar events')
    expect(posts()).toHaveLength(0)
  })
})

describe('R519 the fingerprint binds every field: any change asks again', () => {
  it('R519_c title, start, end, zone, guests and calendar each change what his yes is a yes to', async () => {
    const base = valid()
    const fp = (e: CalendarEvent) =>
      consentFingerprint({ step: stepOf(), projectId: PROJECT, request: REQUEST }, eventBinds(e))
    const first = await fp(base)
    const changed: CalendarEvent[] = [
      { ...base, title: 'Site visit (moved)' },
      { ...base, start: base.start.replace('15:00', '15:30') },
      { ...base, end: base.end.replace('16:00', '16:30') },
      { ...base, timeZone: 'Europe/London' },
      { ...base, attendees: ['dana@client.example'] },
      { ...base, calendar: 'someone-else' as never },
    ]
    const prints = await Promise.all(changed.map(fp))
    for (const p of prints) expect(p).not.toBe(first)
    expect(new Set(prints).size).toBe(changed.length)
    // the same guests in another order and case are the same event
    const reordered = valid(raw({ attendees: ['B@x.example', 'a@x.example'] }))
    const sorted = valid(raw({ attendees: ['a@x.example', 'b@x.example'] }))
    expect(await fp(reordered)).toBe(await fp(sorted))
  })

  it('R519_c a yes to the event before it changed is not a yes to it: it asks again and adds nothing', async () => {
    const w = world({ answers: new Map([[await fpFor(), 'yes']]) })
    for (const later of [
      raw({ title: 'Site visit and lunch' }),
      raw({ start: `${D}T14:00` }),
      raw({ end: `${D}T17:00` }),
      raw({ attendees: ['dana@client.example'] }),
    ]) {
      const { result } = await runStep(w, later)
      expect((result?.pause as Paused | undefined)?.reason, JSON.stringify(later)).toBe(
        'awaiting_approval',
      )
    }
    expect(posts()).toHaveLength(0)
  })
})

describe('R519 who an event reaches is read from its guests (#514)', () => {
  it('R519_d the office’s own calendar with nobody else invited is the office', async () => {
    const { reached } = await runStep(world(), raw({ attendees: [OFFICE_ADDRESS] }))
    expect(reached).toEqual([
      {
        audience: 'office',
        destination: { kind: 'calendar', calendar: 'primary', attendees: [OFFICE_ADDRESS] },
      },
    ])
    const none = await runStep(world())
    expect(none.reached[0]?.audience).toBe('office')
    expect(none.reached[0]?.destination).toEqual({
      kind: 'calendar',
      calendar: 'primary',
      attendees: [],
    })
  })

  it('R519_d any guest who is not provably the office’s own makes it outside, which still asks', async () => {
    const { result, reached } = await runStep(
      world(),
      raw({ attendees: [OFFICE_ADDRESS, 'Dana@Client.example'] }),
    )
    expect(reached[0]?.audience).toBe('outside')
    expect(reached[0]?.destination).toEqual({
      kind: 'calendar',
      calendar: 'primary',
      attendees: ['dana@client.example', OFFICE_ADDRESS],
    })
    const pause = result?.pause as Paused
    expect(pause.reason).toBe('awaiting_approval')
    expect(pause.resumeWhen).toContain('outside the office')
    expect(requests).toEqual([])
  })

  it('R519_d his yes to the exact event with an outside guest lets it proceed, once', async () => {
    const event = raw({ attendees: ['dana@client.example'] })
    const w = world({ answers: new Map([[await fpFor(event), 'yes']]) })
    const { result, reached } = await runStep(w, event)
    expect(reached[0]?.audience).toBe('outside')
    expect((result?.outcome as Observation | undefined)?.found).toBe(true)
    const body = JSON.parse(posts()[0]?.body ?? '{}') as {
      attendees?: { email: string }[]
      guestsCanInviteOthers?: boolean
    }
    expect(body.attendees).toEqual([{ email: 'dana@client.example' }])
    expect(body.guestsCanInviteOthers).toBe(false)
    expect(posts()[0]?.url).toContain('sendUpdates=none')
  })

  it('R519_d the destination names the same tidied guests the question binds', () => {
    expect(guestsOf([' B@x.example', 'a@x.example', 'b@x.example'])).toEqual([
      'a@x.example',
      'b@x.example',
    ])
    // what is not an address is kept as given, so it can never read as the office's own
    expect(guestsOf(['Dana'])).toEqual(['Dana'])
    expect(guestsOf(undefined)).toEqual([])
  })
})
