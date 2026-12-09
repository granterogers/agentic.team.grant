/**
 * #514 (ADR-0093): the outside-audience floor is derived from where a delivery goes, not only from what it says.
 *
 *   npx tsx scripts/isolated/outside-floor-from-destination.ts <replica-db>
 *
 * The REAL `mayAct` (-> `app.destination_audience` -> `app.authorize_effect`), `governEffect` and the plan executor
 * (`compile`), against an isolated replica carrying migration 1167. Four properties, each with a positive control so a
 * derivation that calls everything "outside" cannot pass:
 *
 *   A. the derivation, kind by kind: inside only when the office's own records prove it, and one office's records never
 *      make a destination inside for another;
 *   B. at the boundary, at the dial setting `act` with a standing yes: a delivery to an outside destination asks whether
 *      it was declared inside, undeclared, or named no destination at all; an inside one proceeds as before; a
 *      declaration can still add the question; a capability that delivers nowhere is untouched;
 *   C. a plan step: the real executor's step, declared `office` or undeclared, reaches the boundary as outside, and an
 *      internal step still performs at `act`;
 *   D. a handler's effect (`governEffect`, which always declares `office`): a person's own turn writes into the
 *      office's attached notebook and not into one it cannot prove is its own; a scoped standing yes is not honoured
 *      for an outside destination;
 *   E. the boundary still names no tool, and neither does the derivation.
 */

import { mayAct } from '../../src/agents/approval.ts'
import { compile } from '../../src/agents/perform.ts'
import { governEffect } from '../../src/handlers/approval-gate.ts'
import type { Job } from '../../src/jobs/worker.ts'
import { isolated } from './guard.ts'
import { realParent } from './real-telegram.ts'

const db = await isolated(process.argv[2] ?? 'outside-floor-from-destination')
const run = Date.now().toString(36)
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string) => (await db.execute(sql)).rows[0] as Record<string, unknown>
const results: { ok: boolean }[] = []
const check = (what: string, ok: boolean, detail: string) => {
  results.push({ ok })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} - ${detail}`)
}
const json = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v) as Record<string, unknown>

const OP = String((await one(`select app.operator_office()::text as o`)).o)
const TEST = String((await one(`select app.test_office()::text as o`)).o)

const project = async (office: string, label: string, connector = 'upload', ref?: string) =>
  String(
    json(
      (
        await one(`select app.hq_create_project(${lit(office)}::uuid, ${lit(`Reach ${label} ${run}`)}, ${lit(connector)},
          ${lit(ref ?? `reach-${label}-${run}`)}, ${lit(`Reach ${label} ${run}`)}, true) as v`)
      ).v,
    ).project_id,
  )
const dial = async (office: string, p: string, level: string) =>
  db.execute(
    `insert into public.autonomy_settings (office_id, project_id, level, set_by, reason) values (${lit(office)}::uuid, ${lit(p)}::uuid, ${lit(level)}, 'grant', 'reach proof')`,
  )
const job = async (office: string, p: string, by: string, kind = 'office.instruction') =>
  String(
    (
      await one(`insert into public.jobs (office_id, kind, requested_by, project_id, idempotency_key, correlation_id)
        values (${lit(office)}::uuid, ${lit(kind)}, ${lit(by)}, ${lit(p)}::uuid, 'reach-' || gen_random_uuid(), gen_random_uuid())
        returning job_id::text as id`)
    ).id,
  )
const jobOf = (id: string, p: string, kind = 'office.instruction'): Job => ({
  jobId: id,
  kind,
  correlationId: id,
  projectId: p,
  idempotencyKey: `reach-${id}`,
  attempt: 1,
})
const audienceOf = async (office: string, destination: unknown) =>
  String(
    (
      await one(
        `select app.destination_audience(${lit(office)}::uuid, ${lit(JSON.stringify(destination))}::jsonb) as a`,
      )
    ).a,
  )

// ---- fixtures: what the office's own records hold ------------------------------------------------------------------
const personAddress = String(
  (
    await one(`select lower(u.email) as e from public.offices o join auth.users u on u.id = o.auth_user_id
                where o.office_id = ${lit(OP)}::uuid`)
  ).e,
)
const connected = `assistant-${run}@example.org`
await db.execute(`insert into public.integration_connections (office_id, provider, account_ref, state, secret_name)
  values (${lit(OP)}::uuid, 'reachproof', ${lit(connected)}, 'active', ${lit(`reach.${run}`)})`)
const testOnly = `test-only-${run}@example.org`
await db.execute(`insert into public.integration_connections (office_id, provider, account_ref, state, secret_name)
  values (${lit(TEST)}::uuid, 'reachproof', ${lit(testOnly)}, 'active', ${lit(`reach.t.${run}`)})`)
const stranger = `client-${run}@client.example`

const team = `T514${run.toUpperCase()}`.slice(0, 20)
const bot = `B514${run.toUpperCase()}`
const me = `U514P${run.toUpperCase()}`
const them = `U514X${run.toUpperCase()}`
const teamTest = `T514T${run.toUpperCase()}`.slice(0, 20)
const meTest = `U514T${run.toUpperCase()}`
const channel = `C514${run.toUpperCase()}`
const channelTest = `C514T${run.toUpperCase()}`
await db.execute(`insert into public.slack_workspaces (team_id, team_name, bot_user_id, office_id)
  values (${lit(team)}, 'reach proof', ${lit(bot)}, ${lit(OP)}::uuid),
         (${lit(teamTest)}, 'reach proof test', ${lit(`${bot}T`)}, ${lit(TEST)}::uuid)`)
await db.execute(`insert into public.slack_channel_map (channel_id, team_id, channel_name, purpose)
  values (${lit(channel)}, ${lit(team)}, 'reach-proof', 'general'),
         (${lit(channelTest)}, ${lit(teamTest)}, 'reach-proof-test', 'general')`)
await db.execute(`insert into public.subject_identities (office_id, subject, origin_channel, actor, kind, note)
  values (${lit(OP)}::uuid, coalesce((select subject from public.subject_identities where office_id = ${lit(OP)}::uuid and kind = 'person' limit 1), 'grant'),
          'slack', ${lit(me)}, 'person', 'reach proof'),
         (${lit(TEST)}::uuid, 'reach-test-${run}', 'slack', ${lit(meTest)}, 'person', 'reach proof')`)

const nbRef = `nb-reach-${run}`
const pNotebook = await project(OP, 'notebook', 'notebooklm', nbRef)
const nbTestRef = `nb-reach-test-${run}`
await project(TEST, 'notebook-test', 'notebooklm', nbTestRef)
const notionRef = `1167aaaa-bbbb-cccc-dddd-${run.padStart(12, '0').slice(-12)}`
await db.execute(`insert into public.project_attachments (project_id, connector, external_ref, display_name, role, artifact_kind)
  values (${lit(pNotebook)}::uuid, 'notion', ${lit(notionRef)}, 'Reach proof database', 'home', 'document')`)

const BASE = `https://reach-${run}.example.test`
await db.execute(`insert into public.system_config (key, value, description) values
  ('vikunja.base_url', to_jsonb(${lit(BASE)}::text), 'reach proof'), ('vikunja.project_id', '7'::jsonb, 'reach proof')
  on conflict (key) do update set value = excluded.value`)
const board = `vikunja:${BASE}#7`

// ---- A. the derivation, kind by kind --------------------------------------------------------------------------------
{
  const email = (addresses: string[]) => ({ kind: 'email', addresses })
  check(
    "control: the office's person's own address is inside, written as a bare address or as 'Name <address>'",
    (await audienceOf(OP, email([personAddress]))) === 'office' &&
      (await audienceOf(OP, email([`Someone <${personAddress.toUpperCase()}>`]))) === 'office',
    personAddress.replace(/^.*@/, '…@'),
  )
  check(
    'control: the account of a connection the office made is inside',
    (await audienceOf(OP, email([connected]))) === 'office',
    'integration_connections.account_ref',
  )
  check(
    'a stranger is outside, and one stranger among office addresses makes the whole list outside',
    (await audienceOf(OP, email([stranger]))) === 'outside' &&
      (await audienceOf(OP, email([personAddress, stranger]))) === 'outside',
    stranger.replace(/^.*@/, '…@'),
  )
  check(
    "an empty recipient list proves nothing and is outside; so is a domain the office's own address shares",
    (await audienceOf(OP, email([]))) === 'outside' &&
      (await audienceOf(OP, email([`somebody-else-${run}@${personAddress.split('@')[1]}`]))) ===
        'outside',
    'no domain counts',
  )
  check(
    "one office's connected account is not inside for another office",
    (await audienceOf(OP, email([testOnly]))) === 'outside' &&
      (await audienceOf(TEST, email([testOnly]))) === 'office',
    'the Test office owns it, the operator does not',
  )

  check(
    "control: a channel in the office's own workspace, whose members are its own person and its own bot, is inside",
    (await audienceOf(OP, { kind: 'slack', channel, members: [me, bot] })) === 'office',
    channel,
  )
  check(
    'the same channel with one member who is not the office is outside',
    (await audienceOf(OP, { kind: 'slack', channel, members: [me, them] })) === 'outside',
    them,
  )
  check(
    'a channel named without its members cannot be proved inside, and is outside',
    (await audienceOf(OP, { kind: 'slack', channel })) === 'outside' &&
      (await audienceOf(OP, { kind: 'slack', channel, members: [] })) === 'outside',
    'no membership on record',
  )
  check(
    "another office's channel and members are outside for this office (and inside for that one)",
    (await audienceOf(OP, { kind: 'slack', channel: channelTest, members: [meTest] })) ===
      'outside' &&
      (await audienceOf(TEST, { kind: 'slack', channel: channelTest, members: [meTest] })) ===
        'office',
    channelTest,
  )

  check(
    "control: the office's own calendar with nobody invited, or only the office's own addresses, is inside",
    (await audienceOf(OP, { kind: 'calendar', calendar: 'primary', attendees: [] })) === 'office' &&
      (await audienceOf(OP, {
        kind: 'calendar',
        calendar: 'primary',
        attendees: [personAddress, connected],
      })) === 'office',
    'primary',
  )
  check(
    'inviting a stranger, leaving the attendee list unsaid, or writing to a calendar that is not the office’s is outside',
    (await audienceOf(OP, { kind: 'calendar', calendar: 'primary', attendees: [stranger] })) ===
      'outside' &&
      (await audienceOf(OP, { kind: 'calendar', calendar: 'primary' })) === 'outside' &&
      (await audienceOf(OP, { kind: 'calendar', calendar: stranger, attendees: [] })) === 'outside',
    'three cases',
  )

  check(
    'control: a notebook attached to a project of this office is inside',
    (await audienceOf(OP, { kind: 'notebook', notebook: nbRef })) === 'office',
    nbRef,
  )
  check(
    "a notebook nobody attached, or another office's, is outside",
    (await audienceOf(OP, { kind: 'notebook', notebook: `nb-nobody-${run}` })) === 'outside' &&
      (await audienceOf(OP, { kind: 'notebook', notebook: nbTestRef })) === 'outside',
    nbTestRef,
  )
  check(
    'control: an attached Notion database is inside, with or without the dashes in its id; another is outside',
    (await audienceOf(OP, { kind: 'notion', database: notionRef })) === 'office' &&
      (await audienceOf(OP, { kind: 'notion', database: notionRef.replace(/-/g, '') })) ===
        'office' &&
      (await audienceOf(OP, { kind: 'notion', database: `ffff${notionRef.slice(4)}` })) ===
        'outside',
    notionRef.slice(0, 8),
  )
  check(
    "control: the deployment's connected board is inside for the operator's office; another board, or another office, is outside",
    (await audienceOf(OP, { kind: 'task_board', board })) === 'office' &&
      (await audienceOf(OP, { kind: 'task_board', board: `vikunja:${BASE}#8` })) === 'outside' &&
      (await audienceOf(TEST, { kind: 'task_board', board })) === 'outside',
    board,
  )
  check(
    'an unknown kind, a malformed destination and no destination at all are outside',
    (await audienceOf(OP, { kind: 'carrier-pigeon', to: personAddress })) === 'outside' &&
      (await audienceOf(OP, ['email', personAddress])) === 'outside' &&
      (await audienceOf(OP, { kind: 'email', addresses: personAddress })) === 'outside' &&
      String((await one(`select app.destination_audience(${lit(OP)}::uuid, null) as a`)).a) ===
        'outside',
    'four cases',
  )
}

// ---- B. the boundary, at act, with a standing yes -------------------------------------------------------------------
{
  const p = await project(OP, 'act')
  await dial(OP, p, 'act')
  await db.execute(
    `select app.grant_standing(${lit(OP)}::uuid, 'slack.post', ${lit(p)}::uuid, 'reach proof', 'grant', null)`,
  )
  const inside = { kind: 'slack' as const, channel, members: [me, bot] }
  const outside = { kind: 'slack' as const, channel, members: [me, them] }
  const asks = (d: { verdict: string; reason: string | null }) =>
    d.verdict === 'ask' && d.reason === 'outside_audience'
  const said = (d: { verdict: string; reason: string | null }) => `${d.verdict}/${String(d.reason)}`

  const inOffice = await mayAct(db as never, {
    projectId: p,
    tool: 'slack.post',
    audience: 'office',
    destination: inside,
  })
  check(
    'control: a post to an inside channel, declared inside, proceeds at act as it did before',
    inOffice.verdict === 'proceed',
    said(inOffice),
  )
  const inUndeclared = await mayAct(db as never, {
    projectId: p,
    tool: 'slack.post',
    destination: inside,
  })
  check(
    'control: the same post undeclared proceeds too (an inside destination adds nothing)',
    inUndeclared.verdict === 'proceed',
    said(inUndeclared),
  )
  const declaredInside = await mayAct(db as never, {
    projectId: p,
    tool: 'slack.post',
    audience: 'office',
    destination: outside,
  })
  check(
    'a post to an outside channel DECLARED inside asks at act, by the outside floor',
    asks(declaredInside),
    said(declaredInside),
  )
  const undeclared = await mayAct(db as never, {
    projectId: p,
    tool: 'slack.post',
    destination: outside,
  })
  check(
    'the same post UNDECLARED asks at act, by the outside floor',
    asks(undeclared),
    said(undeclared),
  )
  const nowhere = await mayAct(db as never, {
    projectId: p,
    tool: 'slack.post',
    audience: 'office',
  })
  check(
    'a delivery that names no destination at all is outside: forgetting to say where fails closed',
    asks(nowhere),
    said(nowhere),
  )
  const wrongKind = await mayAct(db as never, {
    projectId: p,
    tool: 'slack.post',
    audience: 'office',
    destination: { kind: 'notebook', notebook: nbRef },
  })
  check(
    'an inside destination of the wrong kind (a notebook named for a Slack post) proves nothing: it asks',
    asks(wrongKind),
    said(wrongKind),
  )
  const declaredOutside = await mayAct(db as never, {
    projectId: p,
    tool: 'slack.post',
    audience: 'outside',
    destination: inside,
  })
  check(
    'a declaration can still ADD the question: declared outside, to an inside channel, asks',
    asks(declaredOutside),
    said(declaredOutside),
  )
  const internal = await mayAct(db as never, {
    projectId: p,
    tool: 'task.create',
    audience: 'office',
  })
  check(
    'a capability that delivers nowhere is untouched: an internal write with no destination proceeds at act',
    internal.verdict === 'proceed',
    said(internal),
  )
  const mail = await mayAct(db as never, {
    projectId: p,
    tool: 'gmail.draft',
    audience: 'grant',
    destination: { kind: 'email', addresses: [stranger] },
  })
  const mailIn = await mayAct(db as never, {
    projectId: p,
    tool: 'gmail.draft',
    audience: 'grant',
    destination: { kind: 'email', addresses: [personAddress] },
  })
  check(
    "gmail.* is derived from its recipients: to a stranger it asks; to the office's own address it proceeds at act",
    asks(mail) && mailIn.verdict === 'proceed',
    `${said(mail)} / ${said(mailIn)}`,
  )
}

// ---- C. a plan step through the real executor -----------------------------------------------------------------------
{
  const p = await project(OP, 'steps')
  await dial(OP, p, 'act')
  const upstream = {
    'm1:gmail.search': {
      capability: 'gmail.search',
      found: true,
      saw: 'One message about the venue.',
      messages: [
        {
          id: `msg-${run}`,
          subject: 'The venue on Thursday',
          from: 'someone at client.example',
          sentAt: '2026-12-01',
          matchedSearch: true,
        },
      ],
    },
    'w1:draft.create': { capability: 'draft.create', found: true, saw: 'Thursday works for us.' },
  }
  const draftStep = async (label: string, audience: 'office' | null) => {
    const j = await job(OP, p, `telegram:grant-reach-${label}`, 'office.pursue')
    const plan = {
      goal: 'reach proof',
      steps: [
        {
          id: 'm1',
          capability: 'gmail.search',
          why: 'find it',
          needs: [],
          specialist: null,
          audience: 'office',
        },
        {
          id: 'w1',
          capability: 'draft.create',
          why: 'word it',
          needs: [],
          specialist: null,
          audience: 'office',
        },
        {
          id: 'd1',
          capability: 'gmail.draft',
          why: `REACH ${label} ${run}`,
          needs: ['m1', 'w1'],
          specialist: null,
          audience,
        },
      ],
      unreachable: [],
      refused: [],
      how: 'fallback',
    }
    const steps = compile(plan as never, db as never, j, p, 'reach proof')
    return await steps[2]?.run(upstream as never)
  }
  for (const [label, audience] of [
    ['declared-inside', 'office'],
    ['undeclared', null],
  ] as const) {
    const done = await draftStep(label, audience)
    check(
      `a reply draft step ${label.replace('-', ' ')} reaches the boundary as OUTSIDE at act: it pauses, and says it reaches somebody outside the office`,
      done?.pause?.reason === 'awaiting_approval' &&
        String(done.pause.resumeWhen ?? '').includes('outside the office') &&
        done.outcome === undefined,
      String(done?.pause?.resumeWhen ?? JSON.stringify(done?.outcome ?? {})).slice(0, 90),
    )
  }
  const j = await job(OP, p, 'telegram:grant-reach-internal', 'office.pursue')
  const [internal] = compile(
    {
      goal: 'reach proof',
      steps: [
        {
          id: 't1',
          capability: 'task.create',
          why: `REACH internal ${run}`,
          needs: [],
          specialist: null,
          audience: 'office',
        },
      ],
      unreachable: [],
      refused: [],
      how: 'fallback',
    } as never,
    db as never,
    j,
    p,
    'reach proof',
  )
  const made = await internal?.run({})
  const tasks = Number(
    (
      await one(
        `select count(*)::int as n from public.tasks where title like ${lit(`%REACH internal ${run}%`)}`,
      )
    ).n,
  )
  check(
    'control: an internal step declared inside still performs at act, unasked',
    made?.pause === undefined && tasks === 1,
    `tasks ${String(tasks)}`,
  )
}

// ---- D. a handler's effect: governEffect declares office, the destination decides ----------------------------------
{
  await dial(OP, pNotebook, 'suggest')
  // A person's own turn, made the way the Telegram adapter makes one (so the policy reads it as asked for).
  const turn = await realParent(db)
  const own = await governEffect(db as never, jobOf(turn, pNotebook), {
    projectId: pNotebook,
    tool: 'notebook.write',
    material: { what: 'add_source', notebook: nbRef, url: `https://example.org/${run}` },
    summary: 'Add a source to the notebook?',
    agent: 'chief-of-staff',
    destination: { kind: 'notebook', notebook: nbRef },
  })
  check(
    "control: a person's own turn writes into the office's attached notebook, as before",
    own.ok,
    own.ok ? own.how : own.said.slice(0, 80),
  )
  const turn2 = await realParent(db)
  const foreign = await governEffect(db as never, jobOf(turn2, pNotebook), {
    projectId: pNotebook,
    tool: 'notebook.write',
    material: {
      what: 'add_source',
      notebook: `nb-nobody-${run}`,
      url: `https://example.org/${run}`,
    },
    summary: 'Add a source to somebody else’s notebook?',
    agent: 'chief-of-staff',
    destination: { kind: 'notebook', notebook: `nb-nobody-${run}` },
  })
  check(
    'the same turn writing into a notebook the office cannot prove is its own does not go ahead',
    !foreign.ok && foreign.said.includes('outside the office'),
    foreign.ok ? 'went ahead' : foreign.said.slice(0, 80),
  )
  const turn3 = await realParent(db)
  const unnamed = await governEffect(db as never, jobOf(turn3, pNotebook), {
    projectId: pNotebook,
    tool: 'notebook.write',
    material: { what: 'add_source', notebook: nbRef, url: `https://example.org/unnamed-${run}` },
    summary: 'Add a source?',
    agent: 'chief-of-staff',
  })
  check(
    'a handler that forgets to name where its delivery goes does not go ahead',
    !unnamed.ok,
    unnamed.ok ? 'went ahead' : unnamed.said.slice(0, 80),
  )

  // A scoped standing yes (0640) is honoured only for a destination that is not outside.
  await db.execute(
    `select app.grant_standing(${lit(OP)}::uuid, 'notion.write', null, 'reach proof', 'grant', null, ${lit(`notion:${notionRef}`)})`,
  )
  const duty = String(
    (
      await one(`insert into public.jobs (office_id, kind, requested_by, project_id, idempotency_key, correlation_id)
        values (${lit(OP)}::uuid, 'office.notion_import', 'duty:reach', ${lit(pNotebook)}::uuid, 'reach-' || gen_random_uuid(), gen_random_uuid())
        returning job_id::text as id`)
    ).id,
  )
  const attached = await governEffect(db as never, jobOf(duty, pNotebook, 'office.notion_import'), {
    tool: 'notion.write',
    material: { op: 'import', destination: notionRef },
    scope: `notion:${notionRef}`,
    summary: 'Import into the database',
    agent: 'operations-director',
    destination: { kind: 'notion', database: notionRef },
  })
  check(
    'control: a duty writing into the attached database it holds a scoped yes for goes ahead, as before',
    attached.ok && attached.how === 'standing',
    attached.ok ? attached.how : attached.said.slice(0, 80),
  )
  const laundered = await mayAct(db as never, {
    projectId: pNotebook,
    tool: 'notion.write',
    job: duty,
    audience: 'office',
    scope: `notion:${notionRef}`,
    destination: { kind: 'notion', database: `ffff${notionRef.slice(4)}` },
  })
  check(
    'the same scoped yes does not carry a write whose destination is outside',
    laundered.verdict === 'ask' && laundered.standing === null,
    `${laundered.verdict}/${String(laundered.reason)}`,
  )
}

// ---- E. the boundary still names no tool ----------------------------------------------------------------------------
{
  const boundary = String(
    (
      await one(
        `select pg_get_functiondef('app.authorize_effect(uuid, uuid, text, uuid, text, text, text, uuid, text, text)'::regprocedure) as d`,
      )
    ).d,
  )
  const TOOL = /\b(?:slack|gmail|notion|notebook|calendar|task\.board|task|draft|document)\.[a-z_]+/
  check(
    'app.authorize_effect names no tool (authority §11 holds after 1167)',
    !TOOL.test(boundary),
    'authorize_effect body scanned',
  )
  const derivation = String(
    (
      await one(
        `select pg_get_functiondef('app.destination_audience(uuid, jsonb)'::regprocedure) as d`,
      )
    ).d,
  )
  check(
    'app.destination_audience names destination kinds and no tool',
    !/\b(?:slack|gmail|notion|notebook|calendar|task\.board)\.(?:post|write|send|draft|delete|read|search)\b/.test(
      derivation,
    ) && /'slack'/.test(derivation),
    'destination_audience body scanned',
  )
}

const failed = results.filter((r) => !r.ok).length
console.log(`\n${String(results.length - failed)}/${String(results.length)} passed`)
await db.end()
process.exit(failed === 0 ? 0 : 1)
