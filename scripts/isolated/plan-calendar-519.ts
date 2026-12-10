/**
 * #519 (migration 1177): a plan's calendar event is added only after his yes to exactly that event, only to the
 * office's own primary calendar, at most once, with no invitation email, and who it reaches is read from its guests.
 *
 *   npx tsx scripts/isolated/plan-calendar-519.ts <replica-db>
 *
 * The REAL step compiler (`compile`), policy (`mayAct` -> `app.authorize_effect`, with #514's `app.destination_audience`),
 * blocker writer and answer (`app.hq_answer_blocker`), the REAL claim (`app.step_begin` / `app.step_done` in
 * `public.job_steps`) and the REAL credential read (`app.deployment_credential` on the claimed job's authority), against
 * an isolated replica. Google itself is a stand-in at the provider seam (`fetch`) that keeps the events it is given by
 * their private tag and records every request, so "nothing went out" is read from what went out. Office A is the
 * operator office and office B the TEST office.
 *
 *   - the registry row names the plan executor (red on a clone without 1177), and the planner is no longer told it is
 *     not built (red without the executor);
 *   - at the dial setting that lets work act, and with the diary duty's standing yes for calendar.write on record, the
 *     step still asks, in words, and nothing reaches Google (not even a token exchange) and nothing is claimed;
 *   - his yes adds one event to primary with sendUpdates=none, claimed and finished in job_steps; the same step again
 *     writes nothing; a changed event re-asks and writes nothing;
 *   - the office's own calendar with only the office's own address as a guest reads `office`; an outside guest reads
 *     `outside`, which still asks, and his yes to that exact event lets it proceed;
 *   - an invalid event asks nothing and writes nothing; a write Google never confirmed is found by its tag next time and
 *     never sent twice;
 *   - a job of another office is never served this office's Google, so it writes nothing.
 */
import { catalogueSheet, planningCatalogue } from '../../src/agents/goal.ts'
import { localIsoDay } from '../../src/agents/office-time.ts'
import { compile, consentFingerprint, performable } from '../../src/agents/perform.ts'
import {
  CALENDAR_OPTIONS,
  type CalendarEvent,
  eventBinds,
  eventFromStep,
  writePlanEvent,
} from '../../src/agents/plan-event.ts'
import { PLAN_STEP_TAG } from '../../src/google/calendar-events.ts'
import { realTurn } from './fixtures-approvals.ts'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'x519')
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const rows = async (sql: string) => (await db.execute(sql)).rows as Record<string, unknown>[]
const one = async (sql: string) => (await rows(sql))[0] ?? {}
let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail: string) => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} - ${detail}`)
}
const run = Date.now().toString(36)
const REFRESH = `isolated-fake-refresh-${run}`

// ---- the provider seam: Google is a stand-in that keeps what it is given ------------------------------------------
const went: { url: string; method: string; body: string }[] = []
const calendar = new Map<string, string>()
let dropNext = false
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input)
  const method = init?.method ?? 'GET'
  went.push({ url, method, body: String(init?.body ?? '') })
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 })
  if (url === 'https://oauth2.googleapis.com/token') {
    return json({
      access_token: `isolated-access-${run}`,
      expires_in: 3600,
      scope: 'https://www.googleapis.com/auth/calendar.events',
    })
  }
  const u = new URL(url)
  if (
    u.hostname === 'www.googleapis.com' &&
    u.pathname === '/calendar/v3/calendars/primary/events'
  ) {
    if (method === 'GET') {
      const tag = (u.searchParams.get('privateExtendedProperty') ?? '')
        .split('=')
        .slice(1)
        .join('=')
      const id = calendar.get(tag)
      return json({ items: id === undefined ? [] : [{ id }] })
    }
    if (method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        extendedProperties?: { private?: Record<string, string> }
      }
      const id = `evt-${run}-${String(calendar.size + 1)}`
      calendar.set(body.extendedProperties?.private?.[PLAN_STEP_TAG] ?? '', id)
      // The connection dropping after Google took it is the ambiguous case.
      if (dropNext) throw new TypeError('fetch failed: the connection dropped')
      return json({ id, etag: '"1"', updated: new Date().toISOString() })
    }
  }
  return new Response(JSON.stringify({ error: { message: 'not here' } }), { status: 404 })
}) as typeof fetch
const posts = () => went.filter((r) => r.method === 'POST' && r.url.includes('/calendar/v3/'))
const toGoogle = () => went.length

const A = String((await one('select app.operator_office() as o')).o)
const B = String((await one('select app.test_office() as o')).o)
check(
  'two distinct offices to compare',
  A !== 'null' && B !== 'null' && A !== B,
  `A ${A.slice(0, 8)}, B ${B.slice(0, 8)}`,
)
const ZONE = String((await one(`select app.office_timezone(${lit(A)}::uuid) as z`)).z)

// ---- 1. the registry and the planner (1177, and the executor) --------------------------------------------------------
{
  const r = await one(
    `select level, enabled, delivered_by, description from public.tool_permissions where tool = 'calendar.write'`,
  )
  check(
    'calendar.write names its plan executor and is still level 2 and on (1177)',
    String(r.delivered_by ?? '').includes('src/agents/perform.ts') &&
      String(r.delivered_by ?? '').includes('src/agents/plan-event.ts') &&
      Number(r.level) === 2 &&
      r.enabled === true,
    String(r.delivered_by ?? '').slice(0, 100),
  )
  const canDo = new Set(performable())
  const sheet = catalogueSheet(
    (await planningCatalogue(db as never)).map((c) => ({ ...c, performable: canDo.has(c.tool) })),
  )
  const line = sheet.split('\n').find((l) => l.startsWith('- calendar.write ')) ?? ''
  check(
    'the planner is shown calendar.write as something the office does, with what the step must carry',
    line !== '' && !line.includes('NOT YET BUILT') && line.includes('the step carries'),
    line.slice(0, 160),
  )
}

// ---- fixtures: a project at the dial that lets work act, Google connected for A, the calendar on --------------------
const pA = String(
  (
    await one(`insert into public.projects (office_id, slug, name, purpose, status)
               values (${lit(A)}::uuid, ${lit(`p519-${run}`)}, ${lit(`Proof 519 ${run}`)}, 'proof', 'paused')
               returning project_id`)
  ).project_id,
)
await db.execute(
  `insert into public.autonomy_settings (office_id, project_id, level, set_by, reason)
   values (${lit(A)}::uuid, ${lit(pA)}::uuid, 'act', 'grant', 'plan-calendar-519: the dial lets work act')`,
)
await db.execute(`insert into public.system_config (key, value, description)
  values ('google.client_id', to_jsonb(${lit(`isolated-cid-${run}`)}::text), 'plan-calendar-519'),
         ('calendar.enabled', 'true'::jsonb, 'plan-calendar-519')
  on conflict (key) do update set value = excluded.value`)
await db.execute(
  `delete from vault.secrets where name in ('google.client_secret', 'google.refresh_token')`,
)
await db.execute(
  `insert into vault.secrets (name, secret)
   values ('google.client_secret', ${lit(`isolated-cs-${run}`)}), ('google.refresh_token', ${lit(REFRESH)})`,
)
// An address the office provably holds (a connection it made), so a guest can be the office's own.
const MINE = `office-519-${run}@office.example`
await db.execute(
  `insert into public.integration_connections (office_id, provider, account_ref, secret_name)
   values (${lit(A)}::uuid, 'proof_519', ${lit(MINE)}, 'proof.519')`,
)
const OUTSIDER = `dana-${run}@client.example`
{
  const standing = await one(
    `select count(*)::int as n from public.standing_authorizations
      where tool = 'calendar.write' and revoked_at is null and office_id = ${lit(A)}::uuid`,
  )
  check(
    'the diary duty’s standing yes for calendar.write is on record (the step must ask in spite of it)',
    Number(standing.n) >= 1,
    `${String(standing.n)} standing row(s)`,
  )
}

const REQUEST = 'put the site visit in my calendar'
const day = localIsoDay(new Date(Date.now() + 4 * 86_400_000), ZONE)
const event = (over: Record<string, unknown> = {}) => ({
  title: `Site visit ${run}`,
  start: `${day}T15:00`,
  end: `${day}T16:00`,
  attendees: [] as string[],
  ...over,
})
const planOf = (ev: Record<string, unknown>) => ({
  goal: REQUEST,
  steps: [
    {
      id: 's1',
      capability: 'calendar.write',
      why: 'add the site visit',
      needs: [],
      specialist: null,
      audience: 'office',
      event: ev,
    },
  ],
  unreachable: [],
  refused: [],
  how: 'model',
})
const stepFor = (j: string, ev: Record<string, unknown>) =>
  compile(planOf(ev) as never, db as never, j, pA, REQUEST)[0]
const valid = (ev: Record<string, unknown>): CalendarEvent => {
  const e = eventFromStep(ev as never, ZONE, new Date())
  if ('why' in e) throw new Error(e.why)
  return e
}
const fpOf = (ev: Record<string, unknown>) =>
  consentFingerprint(
    { step: planOf(ev).steps[0] as never, projectId: pA, request: REQUEST },
    eventBinds(valid(ev)),
  )
const blockerFor = async (j: string, fp: string) =>
  one(
    `select blocker_id::text as id, why_needed, approval_options from public.blockers
      where job_id = ${lit(j)}::uuid and action_fingerprint = ${lit(fp)} order by created_at desc limit 1`,
  )
const answerYes = async (b: string) =>
  one(
    `select app.hq_answer_blocker(${lit(A)}::uuid, ${lit(b)}::uuid, ${lit(CALENDAR_OPTIONS[0])}, 'grant')::text as r`,
  )
const claims = async (j: string) =>
  rows(
    `select step, effect_kind, effect_ref, finished_at is not null as finished from public.job_steps
      where job_id = ${lit(j)}::uuid and step like 'plan-event:%'`,
  )
const job = async (): Promise<string> =>
  (
    await realTurn(db, {
      channel: 'teamhq',
      text: `plan-calendar-519 ${run} ${crypto.randomUUID()}`,
    })
  ).job
const outcomeOf = (r: unknown) =>
  ((r as { outcome?: Record<string, unknown> } | undefined)?.outcome ?? {}) as {
    found?: boolean
    already?: boolean
    impediment?: string
    ids?: string[]
  }

// ---- 2. who the event reaches, from the office's own records (#514) -------------------------------------------------
{
  const asked = async (attendees: string[]) =>
    String(
      (
        await one(
          `select app.destination_audience(${lit(A)}::uuid, ${lit(JSON.stringify({ kind: 'calendar', calendar: 'primary', attendees }))}::jsonb) as a`,
        )
      ).a,
    )
  const none = await asked([])
  const mine = await asked([MINE])
  const theirs = await asked([MINE, OUTSIDER])
  check(
    'the office’s own calendar with nobody, or only the office’s own address, invited reads office; an outside guest reads outside',
    none === 'office' && mine === 'office' && theirs === 'outside',
    `none ${none}, own address ${mine}, with an outside guest ${theirs}`,
  )
}

// ---- 3. asked, then added once ----------------------------------------------------------------------------------------
{
  const j = await job()
  const ev = event()
  const step = stepFor(j, ev)
  const first = await step?.run({})
  const fp = await fpOf(ev)
  const b = await blockerFor(j, fp)
  check(
    'it asks first, at the dial that lets work act and in spite of the standing yes: a question bound to the exact event, in words',
    first?.pause?.reason === 'awaiting_approval' &&
      typeof b.id === 'string' &&
      String(b.why_needed).includes(`Title: Site visit ${run}`) &&
      String(b.why_needed).includes(`15:00 to 16:00, ${ZONE} time (1 hour, in 4 days)`) &&
      String(b.why_needed).includes('Guests: nobody but you') &&
      String(b.why_needed).includes('delete it in Google Calendar') &&
      JSON.stringify(b.approval_options).includes(CALENDAR_OPTIONS[0]),
    `${String(first?.pause?.reason)}; blocker ${String(b.id ?? 'none').slice(0, 8)}`,
  )
  check(
    'nothing reached Google (not even a token exchange) and nothing was claimed before his yes',
    toGoogle() === 0 && (await claims(j)).length === 0,
    `requests ${String(toGoogle())}, claims ${String((await claims(j)).length)}`,
  )
  await answerYes(String(b.id))
  const second = await step?.run({})
  const sent = posts()
  const body = JSON.parse(sent[0]?.body ?? '{}') as Record<string, unknown>
  const after = await claims(j)
  const want = valid(ev)
  check(
    'his yes adds one event to the primary calendar, with no invitation, exactly as approved, claimed and finished in job_steps',
    outcomeOf(second).found === true &&
      sent.length === 1 &&
      sent[0]?.url ===
        'https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=none' &&
      body.summary === want.title &&
      JSON.stringify(body.start) === JSON.stringify({ dateTime: want.start, timeZone: ZONE }) &&
      JSON.stringify(body.end) === JSON.stringify({ dateTime: want.end, timeZone: ZONE }) &&
      body.attendees === undefined &&
      after.length === 1 &&
      after[0]?.effect_kind === 'external' &&
      after[0]?.finished === true &&
      String(after[0]?.effect_ref ?? '').startsWith(`evt-${run}`),
    `${JSON.stringify(after)} posts ${String(sent.length)} ${String(outcomeOf(second).impediment ?? '')}`,
  )
  // The token went to Google's token endpoint only, as the claimed job's office's own credential.
  const exchange = went.find((r) => r.url === 'https://oauth2.googleapis.com/token')
  check(
    'the credential used is the office’s own, read on the claimed job’s authority',
    exchange?.body.includes(encodeURIComponent(REFRESH)) === true,
    exchange === undefined ? 'no exchange' : 'the office’s refresh token was exchanged',
  )
  const third = await step?.run({})
  check(
    'the same step again finds its own event by its tag and writes nothing more',
    outcomeOf(third).already === true && posts().length === 1,
    `posts ${String(posts().length)}`,
  )
  const moved = await stepFor(j, event({ start: `${day}T15:30`, end: `${day}T16:30` }))?.run({})
  const renamed = await stepFor(j, event({ title: `Site visit and lunch ${run}` }))?.run({})
  check(
    'a moved or renamed event re-asks, and nothing more is written',
    moved?.pause?.reason === 'awaiting_approval' &&
      renamed?.pause?.reason === 'awaiting_approval' &&
      posts().length === 1,
    `${String(moved?.pause?.reason)} / ${String(renamed?.pause?.reason)}; posts ${String(posts().length)}`,
  )
  check(
    'no request changed, moved or deleted anything in the calendar',
    went.every(
      (r) => !r.url.includes('/calendar/v3/') || r.method === 'GET' || r.method === 'POST',
    ),
    went
      .map((r) => `${r.method} ${new URL(r.url).pathname}`)
      .join(', ')
      .slice(0, 160),
  )
}

// ---- 4. an outside guest: outside, still asked, and his yes to that exact event lets it proceed --------------------
{
  const j = await job()
  const ev = event({ title: `Visit with Dana ${run}`, attendees: [OUTSIDER.toUpperCase(), MINE] })
  const step = stepFor(j, ev)
  const before = posts().length
  const first = await step?.run({})
  const fp = await fpOf(ev)
  const b = await blockerFor(j, fp)
  check(
    'an event with an outside guest is asked about as reaching outside the office, naming every guest',
    first?.pause?.reason === 'awaiting_approval' &&
      String(first?.pause?.resumeWhen ?? '').includes('outside the office') &&
      String(b.why_needed).includes(`Guests: ${[OUTSIDER, MINE].sort().join(', ')}`) &&
      String(b.why_needed).includes('No invitation email is sent') &&
      posts().length === before,
    `${String(first?.pause?.reason)}: ${String(first?.pause?.resumeWhen ?? '').slice(0, 80)}`,
  )
  await answerYes(String(b.id))
  const second = await step?.run({})
  const body = JSON.parse(posts()[before]?.body ?? '{}') as {
    attendees?: { email: string }[]
    guestsCanInviteOthers?: boolean
  }
  check(
    'his yes to that exact event lets it proceed: one event, its guests added without an invitation',
    outcomeOf(second).found === true &&
      posts().length === before + 1 &&
      posts()[before]?.url.endsWith('?sendUpdates=none') === true &&
      JSON.stringify(body.attendees) ===
        JSON.stringify([OUTSIDER, MINE].sort().map((email) => ({ email }))) &&
      body.guestsCanInviteOthers === false,
    `posts ${String(posts().length - before)} ${String(outcomeOf(second).impediment ?? '')}`,
  )
}

// ---- 5. an office-only guest list reads office at the boundary --------------------------------------------------------
{
  const j = await job()
  const ev = event({ title: `Planning ${run}`, attendees: [MINE] })
  const first = await stepFor(j, ev)?.run({})
  check(
    'an event whose only guest is the office’s own address is asked about at the dial, not as outside',
    first?.pause?.reason === 'awaiting_approval' &&
      !String(first?.pause?.resumeWhen ?? '').includes('outside the office'),
    String(first?.pause?.resumeWhen ?? '').slice(0, 100),
  )
}

// ---- 6. an invalid event, and an unconfirmed write --------------------------------------------------------------------
{
  const j = await job()
  const before = toGoogle()
  const bad = await stepFor(j, event({ end: `${day}T14:00` }))?.run({})
  const asked = await one(
    `select count(*)::int as n from public.blockers where job_id = ${lit(j)}::uuid`,
  )
  check(
    'an event that ends before it starts says so, asks nothing and writes nothing',
    String(outcomeOf(bad).impediment ?? '').includes('ends before it starts') &&
      Number(asked.n) === 0 &&
      toGoogle() === before,
    String(outcomeOf(bad).impediment ?? '').slice(0, 100),
  )

  const k = await job()
  const ev = event({ title: `Unconfirmed ${run}` })
  const step = stepFor(k, ev)
  await step?.run({})
  await answerYes(String((await blockerFor(k, await fpOf(ev))).id))
  const sentBefore = posts().length
  dropNext = true
  const lost = await step?.run({})
  dropNext = false
  const open = await claims(k)
  const found = await step?.run({})
  check(
    'a write Google never confirmed leaves its claim open; the next run finds the event by its tag and sends nothing',
    String(outcomeOf(lost).impediment ?? '').includes('did not say whether') &&
      open.length === 1 &&
      open[0]?.finished === false &&
      outcomeOf(found).already === true &&
      posts().length === sentBefore + 1,
    `${JSON.stringify(open)} posts ${String(posts().length - sentBefore)}`,
  )
}

// ---- 7. another office's job is never served this office's Google ---------------------------------------------------
{
  const jB = String(
    (
      await one(`insert into public.jobs (kind, requested_by, idempotency_key, correlation_id, office_id)
        values ('office.pursue', 'proof-519', ${lit(`p519-b-${run}`)}, gen_random_uuid(), ${lit(B)}::uuid)
        returning job_id::text as id`)
    ).id,
  )
  const before = went.length
  const r = await writePlanEvent(db as never, {
    jobId: jB,
    event: valid(event({ title: `Not yours ${run}` })),
    key: `plan-event:${jB}:s1:proof`,
  })
  const leaked = went.slice(before).some((x) => x.body.includes(encodeURIComponent(REFRESH)))
  check(
    "a job of office B is not served office A's Google: nothing is written and A's credential never leaves",
    r.ok === false &&
      !leaked &&
      went.slice(before).every((x) => !(x.method === 'POST' && x.url.includes('/calendar/v3/'))),
    r.ok === false ? r.note.slice(0, 100) : 'it wrote',
  )
}

console.log(`\n${String(passed)}/${String(passed + failed)} passed`)
process.exit(failed === 0 ? 0 : 1)
