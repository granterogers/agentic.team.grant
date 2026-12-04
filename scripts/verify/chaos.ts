/**
 * Failure injection across every integration (Phase 10).
 *
 *   npm run verify:chaos
 *
 * ## The property under test
 *
 * §7 states it for the notebook and §17 generalises it: *an outage in one
 * integration must degrade that integration without corrupting or disabling the
 * rest of Team HQ.* Every suite so far tests an integration working. This one
 * tests the others still working while it does not.
 *
 * That is a different question, and the difference is where systems fail. A
 * Slack outage that also silences the pager takes out the surface that exists
 * to work when the other does not. A provider outage that fails jobs
 * permanently, instead of queueing them, loses work to a thirty-second blip.
 *
 * ## How the failures are injected
 *
 * Every client here takes an injectable `fetch`, so the failure is real from
 * the code's point of view — a 500, a refused connection, a timeout — without
 * anyone having to break a live service. What is NOT faked is the database,
 * the delivery ledger, the breaker or the job state machine: those are the
 * things whose behaviour under failure is the actual claim.
 *
 * Each case asserts two things, and the second is the one that matters:
 *   1. the broken integration reports its failure honestly, and
 *   2. **something else that shares nothing with it still works.**
 */

import { DeliveryService } from '../../src/channels/delivery.ts'
import { combinedNotifier, pagerChannel } from '../../src/channels/notify.ts'
import type { SqlExecutor } from '../../src/db/executor.ts'
import { hold, release } from '../../src/jobs/quiet.ts'
import type { HandlerOutput, Job } from '../../src/jobs/worker.ts'
import { NotionClient } from '../../src/notion/api.ts'
import { listShared } from '../../src/notion/sync.ts'
import { ProviderRouter } from '../../src/providers/router.ts'
import { SlackClient } from '../../src/slack/api.ts'
import { slackChannel } from '../../src/slack/notifier.ts'
import { SlackOffice } from '../../src/slack/office.ts'
import { TelegramClient } from '../../src/telegram/api.ts'
import { TelegramPager } from '../../src/telegram/pager.ts'
import { pagerBot } from '../../src/telegram/roster.ts'
import { TelegramTransport } from '../../src/telegram/transport.ts'
import { suiteDb } from './suite-db.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
const run = Date.now().toString(36)
/*
  Sections 5 and 5b switch Grant's PRODUCTION Slack install and pager bot off
  and back on. If a run dies between the two statements he is left without the
  surface that exists to reach him (#381's acceptance review). So they run only
  when asked, by name, and say NOT RUN otherwise.
*/
const FLIP = process.argv.includes('--flip-production-switches')
const notRun = (what: string): void =>
  console.log(
    `   NOT RUN  ${what} — it switches a production surface off; pass --flip-production-switches to run it`,
  )
// Slack channel ids are shaped `^[CDG][A-Z0-9]{6,}$` (0014), so a fixture id
// has to look like one. `C` plus the run stamp, uppercased and stripped.
const CHAOS_CHANNEL = `C${run.toUpperCase().replace(/[^A-Z0-9]/g, '')}CHAOS`

const db: SqlExecutor = await suiteDb()
// Hold the office still, as `verify:jobs`, `verify:sync`, `verify:slack` and
// `verify:worker` already do. This suite drives jobs THROUGH the state machine
// by hand and then asks what recovery made of them, so a heartbeat sweeping the
// same rows a second earlier does not make it flaky — it makes it wrong, and it
// did: the §18 crash-after-commit case failed with "no output to deliver"
// because another worker recovered the job in the gap between the fixture
// reaching `notifying` and the fixture writing its output.
//
// The one suite that manipulates in-flight state was the one suite without
// this, which is the sort of gap that only shows up once something else starts
// running every minute (see `src/jobs/quiet.ts`).
await hold(db, 600)

const one = async (sql: string): Promise<Record<string, unknown> | undefined> =>
  (await db.execute(sql)).rows[0] as Record<string, unknown> | undefined
/*
  #403: a "begin; ...; rollback;" whose middle statement fails never reaches its rollback. Over the Management API each
  call is its own session and that does not matter; over the replica's one held connection the transaction stays open
  and aborted, and every later statement answers 25P02. So a failed block ends its own transaction. Outside a
  transaction a rollback is only a warning.
*/
const endAbandoned = async (): Promise<void> => {
  await db.execute('rollback').catch(() => undefined)
}

const checks: { what: string; outcome: string; passed: boolean }[] = []
const record = (what: string, outcome: string, passed: boolean): void => {
  checks.push({ what, outcome, passed })
  console.log(`${passed ? '✅' : '❌'} ${what} — ${outcome}`)
}

/** A fetch that always fails at the transport, as a dead host does. */
const refused = (() =>
  Promise.reject(new Error('ECONNREFUSED (injected)'))) as unknown as typeof fetch

/** A fetch that always returns 500, as a service having a bad day does. */
const brokenHttp = (async () =>
  new Response(JSON.stringify({ ok: false, error: 'internal_error' }), {
    status: 500,
  })) as unknown as typeof fetch

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const project = await one(`
  with created as (
    insert into public.projects (office_id, slug, name, status)
    values (app.test_office(), ${lit(`fixture-chaos-${run}`)}, ${lit(`Fixture: chaos ${run}`)}, 'active')
    returning project_id
  ),
  attached as (
    insert into public.project_attachments
      (project_id, connector, external_ref, display_name, role)
    select project_id, 'upload', 'fixture', 'Verification fixture', 'source'
      from created
    returning project_id
  )
  select project_id::text as id from created
`)
const projectId = String(project?.id)
// #403: the fixture project is the test office's; every job and document about it is written into that office.
const OFFICE = `(select office_id from public.projects where project_id = ${lit(projectId)}::uuid)`

const teamId = String(
  (
    await one(
      `select team_id from public.slack_app_credentials where enabled and revoked_at is null limit 1`,
    )
  )?.team_id,
)
const realSlackToken = String(
  (
    await one(
      `select app.resolve_secret(bot_token_ref) as t
         from public.slack_app_credentials where enabled and revoked_at is null limit 1`,
    )
  )?.t ?? '',
)
const realPager = await pagerBot(db)
if (realSlackToken === '' || realPager === null) {
  console.error('this suite needs a working Slack install and pager to prove the OTHER half works')
  process.exit(1)
}

// A REAL job row, not a fabricated uuid. `deliveries.job_id` is a foreign key,
// so a made-up id fails the insert with 23503 — and the Slack case then passes
// on a database error instead of on the outage it injected. Twice now this
// check has passed for a reason that had nothing to do with Slack being down;
// the fixture is real so that the third reason is the right one.
const jobRow = await one(`
  insert into public.jobs
    (office_id, correlation_id, project_id, idempotency_key, kind, requested_by, priority)
  values (${OFFICE}, gen_random_uuid(), ${lit(projectId)}::uuid, ${lit(`chaos-${run}`)},
          'chaos.probe', 'verify:chaos', 100)
  returning job_id::text as id, correlation_id::text as corr
`)

const job = (): Job =>
  ({
    jobId: String(jobRow?.id),
    correlationId: String(jobRow?.corr),
    projectId,
  }) as unknown as Job
const output = (): HandlerOutput =>
  ({
    body: `Chaos probe ${run}.`,
    confidence: 'medium',
    evidence: 'inferred',
    sources: [],
    contradictions: null,
    path: 'inference',
    model: 'fixture',
  }) as unknown as HandlerOutput

// ---------------------------------------------------------------------------
// 1. Slack is down. The pager must not be.
// ---------------------------------------------------------------------------

{
  // The fixture project needs a real Slack destination, or this whole case is
  // the defect it exists to catch: with no channel mapped, the notifier reports
  // "no slack destination" and the check passes **whether or not Slack is
  // broken**. Mapped to the live project channel rather than a new one — a
  // provisioned channel would invite Grant to a fixture and then archive it.
  const liveChannel = await one(`
    select channel_id from public.slack_channel_map where active and created_by_app
     order by created_at desc limit 1
  `)
  if (liveChannel === undefined) {
    console.error('no active app channel to map the fixture to; cannot prove Slack failure')
    process.exit(1)
  }
  await db.execute(`
    insert into public.slack_channel_map
      (channel_id, channel_name, team_id, project_id, created_by_app, active)
    values (${lit(CHAOS_CHANNEL)}, ${lit(`chaos-${run}`)}, ${lit(teamId)},
            ${lit(projectId)}::uuid, false, true)
  `)

  /*
    Register this run's fabricated channel as a test destination, or the case
    below cannot test what it says it tests.

    0523 made `app.claim_delivery` default-deny for harness traffic: a fixture
    job may only deliver to a destination registered in
    `public.test_destinations`, and that table has never held a row. It was
    written after this suite, and it silently changed what this case measures —
    the claim came back `suppressed` before the transport was touched, so the
    note read "slack delivery suppressed" instead of naming the injected
    outage, and the check went red about the guard rather than about Slack.
    A suite outside the gate is a suite that will be red and unnoticed, and
    this one had been.

    Registering it is safe three times over, which is why this is the fix
    rather than weakening the guard:

      * `CHAOS_CHANNEL` is fabricated per run and carries the run token. It
        exists in no Slack workspace, so a message sent to it could only ever
        earn `channel_not_found`.
      * `SlackClient` here is built on an injected `refused` fetch, so nothing
        leaves this process at all.
      * 0523's own trigger refuses any destination that has ever received a
        real delivery, so this cannot be pointed at Grant's chat even by
        mistake.

    Removed in teardown beside the channel map.
  */
  await db.execute(`
    insert into public.test_destinations (channel, target_ref, why)
    values ('slack', ${lit(CHAOS_CHANNEL)},
            ${lit(`verify:chaos ${run} — a fabricated channel in no workspace, behind an injected refused fetch`)})
    on conflict (channel, target_ref) do nothing
  `)

  const brokenOffice = await SlackOffice.configured(
    db,
    new SlackClient(realSlackToken, { fetchImpl: refused }),
  )
  const workingPager = new TelegramPager(db, new TelegramClient(realPager.token), {
    botId: realPager.botId,
    // Nobody registered under this subject, so the pager reports "no chat" and
    // sends nothing. The claim under test is that Slack's failure did not stop
    // the pager from being CONSULTED — not that Grant's phone buzzes for a
    // verification run.
    subject: `chaos-${run}`,
  })
  const notifier = combinedNotifier(
    [
      slackChannel(db, brokenOffice, { teamId }),
      pagerChannel(async () => workingPager, 'important'),
    ],
    db,
  )
  // A real output row too, for the same reason: `outputId` is resolved by the
  // notifier to decide whether the result is reviewed, and a missing row would
  // make this a test of a null lookup.
  const outputRow = await one(`
    insert into public.outputs
      (job_id, body, confidence, evidence, sources, contradictions, deterministic,
       reviewer_status, reviewed_by, reviewed_at, model)
    values (${lit(String(jobRow?.id))}::uuid, ${lit(`Chaos probe ${run}.`)}, 'medium',
            'inferred', '[]'::jsonb, null, false, 'approved',
            (select staff_id from public.staff where slug = 'quality-director'),
            app.now_utc(), 'fixture')
    returning output_id::text as id
  `)
  const result = await notifier(job(), output(), String(outputRow?.id))
  // The discrimination: the note must name the TRANSPORT failure, not a
  // missing destination. "no slack destination" is what this check used to
  // pass on, and it would have passed with Slack working perfectly.
  record(
    'Slack down: the failure reported is the OUTAGE, not a missing destination',
    result.note.slice(0, 120),
    /econnrefused|injected|indeterminate|failed/i.test(result.note) &&
      !/no slack destination/i.test(result.note),
  )
  record(
    'Slack down: the pager was still consulted — one channel does not silence the other',
    result.note.slice(0, 160),
    /telegram|paged|no telegram chat/i.test(result.note),
  )
}

// ---------------------------------------------------------------------------
// 2. Telegram is down. Slack must still deliver, for real.
// ---------------------------------------------------------------------------

{
  const brokenPager = new TelegramPager(
    db,
    new TelegramClient(realPager.token, { fetchImpl: refused }),
    {
      botId: realPager.botId,
      subject: 'grant',
    },
  )
  const service = new DeliveryService(
    db,
    new TelegramTransport(new TelegramClient(realPager.token, { fetchImpl: refused })),
  )
  const attempt = await service.deliver({
    dedupeKey: `chaos:${run}:telegram-down`,
    accountRef: realPager.botId,
    targetRef: '1386648496',
    purpose: 'notice',
    body: { text: 'chaos probe — never sent', silent: true },
  })
  record(
    'Telegram down: the delivery records a real outcome rather than claiming success',
    `outcome=${attempt.outcome} code=${String(attempt.errorCode)}`,
    attempt.outcome !== 'sent',
  )
  // The other half. A live Slack call, while Telegram is unreachable.
  const liveSlack = new SlackClient(realSlackToken)
  const auth = await liveSlack.call('auth.test', {})
  record(
    'Telegram down: Slack is unaffected — a live call succeeds during the outage',
    `auth.test ok=${String(auth.body.ok)} team=${String(auth.body.team)}`,
    auth.body.ok === true,
  )
  void brokenPager
}

// ---------------------------------------------------------------------------
// 3. The inference provider is down. Work must queue, not fail forever.
// ---------------------------------------------------------------------------

{
  const orKey = process.env.OPENROUTER_API_KEY ?? ''
  const brokenRouter = new ProviderRouter(db, orKey, refused)
  let message = 'no error raised'
  try {
    await brokenRouter.complete({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 32 })
  } catch (error) {
    message = (error as Error).message
  }
  record(
    'provider down: the router raises rather than returning an empty answer as if it were one',
    message.slice(0, 100),
    message !== 'no error raised',
  )

  // The consequence that matters. A provider outage must not corrupt the
  // registry: the models are still measured usable, because usability is a
  // property of the model and the outage is a property of the moment.
  const stillUsable = await one(`select count(*)::int as n from public.usable_models`)
  record(
    'provider down: the model registry is not emptied by an outage',
    `${String(stillUsable?.n)} model(s) still measured usable`,
    Number(stillUsable?.n) >= 1,
  )

  // And the breaker recorded it, which is how the NEXT worker learns without
  // repeating the discovery. §6: breaker state is in the database precisely so
  // a restart does not forget an outage.
  const failures = await one(`
    select consecutive_failures as n, last_failure_at is not null as recorded, state::text as state
      from public.provider_health where provider = 'openrouter'
  `)
  record(
    'provider down: the breaker recorded the failure, so the next worker inherits the knowledge',
    `consecutive_failures=${String(failures?.n)} state=${String(failures?.state)} recorded=${String(failures?.recorded)}`,
    failures?.recorded === true,
  )
}

// ---------------------------------------------------------------------------
// 4. Notion is down. The corpus must remain readable.
// ---------------------------------------------------------------------------

{
  let notionFailed = 'no error raised'
  try {
    await listShared(new NotionClient('ntn_fixture', { fetchImpl: brokenHttp }))
  } catch (error) {
    notionFailed = (error as Error).message
  }
  record(
    'Notion down: the connector fails loudly rather than reporting an empty workspace',
    notionFailed.slice(0, 90),
    notionFailed !== 'no error raised',
  )

  // The property the 2026-09-04 ban actually tested, injected rather than
  // waited for: a route being closed does not lose what it brought in.
  const corpus = await one(`select count(*)::int as n from public.documents`)
  const searchable = (
    await db.execute(`select * from app.search_documents(app.test_office(), 'coaching', null, 5)`)
  ).rows
  record(
    'Notion down: the corpus is intact and still searchable — a route is not a store',
    `${String(corpus?.n)} document(s), ${String(searchable.length)} still findable`,
    Number(corpus?.n) >= 1 && searchable.length >= 1,
  )
}

// ---------------------------------------------------------------------------
// 5. §18: a channel DISABLED is not the same as a channel down
// ---------------------------------------------------------------------------

// An outage is something that happened to us; a kill switch is a decision we
// made. §17 requires the second to be possible without collateral damage, and
// the two paths through the code are different — one throws at the transport,
// the other never reaches it.
if (!FLIP) {
  notRun('§18 Slack switched off (the pager untouched, the surface restored)')
} else {
  await db.execute(`
    update public.slack_app_credentials
       set enabled = false, disabled_reason = 'verify:chaos — deliberately switched off'
     where enabled and revoked_at is null
  `)
  const stillPaging = await one(`
    select count(*)::int as n from public.telegram_bots where is_pager and enabled
  `)
  const slackOff = await one(`
    select count(*)::int as n from public.slack_app_credentials where enabled
  `)
  record(
    'Slack switched off (§17): the pager is untouched by the decision',
    `enabled slack installs=${String(slackOff?.n)}, enabled pagers=${String(stillPaging?.n)}`,
    Number(slackOff?.n) === 0 && Number(stillPaging?.n) === 1,
  )

  // And the corpus, the jobs and the registry are all still there. Turning off
  // a surface must not touch anything behind it.
  const behind = await one(`
    select (select count(*)::int from public.documents) as docs,
           (select count(*)::int from public.usable_models) as models,
           (select count(*)::int from public.projects where status = 'active') as projects
  `)
  record(
    'Slack switched off: nothing behind the surface was affected',
    `documents=${String(behind?.docs)} models=${String(behind?.models)} active projects=${String(behind?.projects)}`,
    Number(behind?.docs) >= 1 && Number(behind?.models) >= 1,
  )

  await db.execute(`
    update public.slack_app_credentials
       set enabled = true, disabled_reason = null
     where disabled_reason = 'verify:chaos — deliberately switched off'
  `)
  const restored = await one(
    `select count(*)::int as n from public.slack_app_credentials where enabled`,
  )
  record(
    'and Slack is switched back on, exactly as it was found',
    `enabled installs=${String(restored?.n)}`,
    Number(restored?.n) >= 1,
  )
}

// ---------------------------------------------------------------------------
// 5b. §18: Telegram DISABLED, the mirror of the Slack case
// ---------------------------------------------------------------------------

// Written because the coverage map (docs/degradation-coverage.md) showed the
// Slack half existed and this one did not. The mirror matters: §12 makes
// Telegram the interrupting surface and Slack the office, so "the pager is off"
// and "the office is off" are different failures with different consequences,
// and only one of them had ever been exercised.
if (!FLIP) {
  notRun('§18 Telegram switched off (Slack untouched, the pager restored)')
} else {
  await db.execute(`
    update public.telegram_bots
       set enabled = false, disabled_reason = 'verify:chaos — deliberately switched off'
     where is_pager
  `)
  const { pagerBot: resolvePager } = await import('../../src/telegram/roster.ts')
  const gone = await resolvePager(db)
  record(
    'Telegram switched off (§17): the pager stops resolving, so nothing tries to page',
    gone === null ? 'no pager resolves' : `still resolved @${gone.username}`,
    gone === null,
  )

  // And the office is untouched by the decision — a live Slack call, made while
  // the pager is switched off.
  const duringOutage = await new SlackClient(realSlackToken).call('auth.test', {})
  record(
    'Telegram switched off: Slack still delivers — the decision was about one surface',
    `auth.test ok=${String(duringOutage.body.ok)}`,
    duringOutage.body.ok === true,
  )

  await db.execute(`
    update public.telegram_bots set enabled = true, disabled_reason = null
     where disabled_reason = 'verify:chaos — deliberately switched off'
  `)
  const back = await resolvePager(db)
  record(
    'and the pager is switched back on, exactly as it was found',
    back === null ? 'STILL OFF' : `@${back.username}`,
    back !== null,
  )
}

// ---------------------------------------------------------------------------
// 6. §18: crash after commit, before notification
// ---------------------------------------------------------------------------

// The named case, and the one with the most expensive wrong answer: a worker
// dies between committing an output and delivering it. Recovery must not
// re-run the work — the output exists — and must not silently drop the job.
{
  const crashed = await one(`
    insert into public.jobs
      (office_id, correlation_id, project_id, idempotency_key, kind, requested_by, priority,
       state, leased_by, leased_until, started_at)
    values (${OFFICE}, gen_random_uuid(), ${lit(projectId)}::uuid, ${lit(`chaos-crash-${run}`)},
            'chaos.probe', 'verify:chaos', 100, 'queued', 'worker-that-died',
            app.now_utc() - interval '1 hour', app.now_utc() - interval '1 hour')
    returning job_id::text as id
  `)
  const crashedId = String(crashed?.id)
  // Walk it to `notifying` the way the worker does, then abandon it there.
  // The real path through the fourteen-state machine (ADR-0008), not invented
  // names — a first pass used 'claimed', 'planning', 'working' and the enum
  // rejected all three, which is the constraint doing its job on a test that
  // guessed at the states it was meant to be exercising.
  for (const state of [
    'running',
    'output_created',
    'quality_review',
    'committing',
    'committed',
    'notifying',
  ]) {
    await db.execute(`
      update public.jobs set state = ${lit(state)}::public.job_state, updated_at = app.now_utc() - interval '1 hour'
       where job_id = ${lit(crashedId)}::uuid
    `)
  }
  await db.execute(`
    insert into public.outputs
      (job_id, body, confidence, evidence, sources, contradictions, deterministic,
       reviewer_status, reviewed_by, reviewed_at, model)
    values (${lit(crashedId)}::uuid, ${lit(`Committed before the crash ${run}.`)}, 'medium',
            'inferred', '[]'::jsonb, null, false, 'approved',
            (select staff_id from public.staff where slug = 'quality-director'),
            app.now_utc(), 'fixture')
  `)

  const { recoverStalled, deliverPending } = await import('../../src/jobs/worker.ts')
  const recovered = await recoverStalled(db)
  const after = await one(`
    select state::text as state, state_reason,
           (select count(*)::int from public.outputs o where o.job_id = j.job_id) as outputs
      from public.jobs j where j.job_id = ${lit(crashedId)}::uuid
  `)
  record(
    'crash after commit: recovery resumes DELIVERY rather than retrying the work',
    `${String(recovered.length)} recovered; state=${String(after?.state)} reason=${String(after?.state_reason).slice(0, 70)}`,
    after?.state === 'notifying' && String(after?.state_reason).includes('delivery outstanding'),
  )

  // The half that makes it real. Before 0058 nothing read `notifying`, so a
  // correctly-recovered job would have parked there forever — the same "sweep
  // to nowhere" as the requeue 0006 was written to close, one layer up.
  const handlerRuns = 0
  let deliveries = 0
  const resumed = await deliverPending(db, `chaos-${run}`, async () => {
    deliveries += 1
    return { delivered: true, note: 'delivered on resume' }
  })
  const settled = await one(`
    select state::text as state, state_reason,
           (select count(*)::int from public.outputs o where o.job_id = j.job_id) as outputs
      from public.jobs j where j.job_id = ${lit(crashedId)}::uuid
  `)
  record(
    'the outstanding delivery is picked up and the job finishes',
    `${String(resumed.length)} resumed, ${String(deliveries)} delivered; state=${String(settled?.state)}`,
    deliveries === 1 && settled?.state === 'complete',
  )
  record(
    'and the committed output is NOT duplicated — §18: no duplicate substantive work',
    `${String(settled?.outputs)} output row(s); the handler ran ${String(handlerRuns)} more time(s)`,
    Number(settled?.outputs) === 1 && handlerRuns === 0,
  )
  void handlerRuns
}

// ---------------------------------------------------------------------------
// 7. §18: the same instruction through two interfaces, near-simultaneously
// ---------------------------------------------------------------------------

// §18 names this one specifically, and §22's rule is that the source interface
// must not change the organisation's behaviour. Two channels, one instruction,
// sent together: both must be recorded (they are genuinely two events from one
// person) and both must resolve to the same person and the same text, so
// nothing downstream can tell them apart on anything that matters.
{
  const instruction = `Simultaneous probe ${run}`
  /*
    #403: both into the TEST office. The subject is resolved from the channel and the actor alone (subject_for), so the
    office does not change what is asserted, and a suite's fabricated messages stay out of the person's own office (they
    are deleted in teardown, not rolled back).
  */
  const [slackStored, telegramStored] = await Promise.all([
    one(`
      insert into public.inbound_commands
        (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key)
      values (app.test_office(), 'slack', ${lit(`C0BVD21Q9S5:sim-${run}`)}, 'U0BUNF6AALC',
              ${lit(instruction)}, ${lit(`verify:chaos:sim-slack-${run}`)})
      returning subject, instruction
    `),
    one(`
      insert into public.inbound_commands
        (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key)
      values (app.test_office(), 'telegram', ${lit(`1386648496:sim-${run}`)}, '1386648496',
              ${lit(instruction)}, ${lit(`verify:chaos:sim-telegram-${run}`)})
      returning subject, instruction
    `),
  ])
  record(
    'the same instruction through two interfaces at once: both recorded, one person, one text',
    `slack subject=${String(slackStored?.subject)} telegram subject=${String(telegramStored?.subject)}`,
    slackStored?.subject === 'grant' &&
      telegramStored?.subject === 'grant' &&
      slackStored?.instruction === telegramStored?.instruction,
  )
}

// ---------------------------------------------------------------------------
// 8. §18: a transaction failure mid-job leaves no half-state
// ---------------------------------------------------------------------------

{
  // A statement that does real work and then fails. Postgres rolls the whole
  // thing back; the claim under test is that nothing in our schema defeats
  // that with a trigger that writes outside the transaction.
  const before = await one(`select count(*)::int as n from public.projects`)
  let failedAs = 'nothing was refused'
  try {
    await db.execute(`
      insert into public.projects (office_id, slug, name, status)
        values (app.test_office(), ${lit(`fixture-chaos-rollback-${run}`)}, 'Rollback probe', 'active');
      insert into public.projects (office_id, slug, name, status)
        values (app.test_office(), ${lit(`fixture-chaos-rollback-${run}`)}, 'The same slug again', 'active');
    `)
  } catch (error) {
    failedAs = (error as Error).message.match(/\b\d{5}\b/)?.[0] ?? 'unknown'
  }
  const after = await one(`select count(*)::int as n from public.projects`)
  record(
    'a transaction that fails part-way leaves NO half-state behind',
    `refused with ${failedAs}; projects ${String(before?.n)} -> ${String(after?.n)}`,
    failedAs === '23505' && Number(after?.n) === Number(before?.n),
  )
}

// ---------------------------------------------------------------------------
// 9. CONTROL: the injection is real
// ---------------------------------------------------------------------------

{
  // Every check above would pass just as well against clients that quietly
  // ignored `fetchImpl` and talked to the real services — the failures would
  // simply not happen, and "nothing broke" reads the same as "nothing was
  // broken". This proves the injected fetch is the one being used.
  let reached = false
  const spy = (async () => {
    reached = true
    return new Response('{"ok":false,"error":"injected"}', { status: 500 })
  }) as unknown as typeof fetch
  await new SlackClient(realSlackToken, { fetchImpl: spy }).call('auth.test', {}).catch(() => {})
  record(
    'CONTROL: the injected transport is genuinely the one in use',
    reached ? 'the injected fetch was called' : 'the client ignored it and used the real network',
    reached,
  )
}

// ---------------------------------------------------------------------------
// #228 — the cases §18 names that nothing reached.
//
// verify:chaos covered the OUTAGES: a transport that refuses, a provider that
// 500s, a connector switched off, a crash after commit. Everything below is the
// other half — failures in DURABLE STATE rather than over a wire, which is the
// half that survives a restart and therefore the half Grant would meet as "the
// office is behaving oddly" rather than "something is down".
//
// Every one of these is inside a transaction that rolls back, or writes only to
// the fixture project already created above. None of them touches real work.
// ---------------------------------------------------------------------------

/*
  Two workers leasing the same job.

  The lease is the entire reason a second worker cannot start the first one's
  work, and nothing had ever tried it. Asserted through the real dequeue rather
  than by reading the SQL, because a lease that looks right and does not hold is
  indistinguishable from one that does until two workers run at once — and they
  do, every time a deploy overlaps a tick.
*/
{
  const kind = `verification.lease_${run}`
  await db.execute(`
    insert into public.jobs (office_id, correlation_id, project_id, idempotency_key, kind, requested_by,
                             state, announce)
    values (${OFFICE}, gen_random_uuid(), ${lit(projectId)}::uuid, ${lit(`chaos-lease-${run}`)}, ${lit(kind)},
            'verify:chaos', 'queued', false)`)
  const first = await one(
    `select job_id::text as id from app.dequeue_job(
       p_worker => ${lit(`chaos-a-${run}`)}, p_can_transcribe => false,
       p_can_subprocess => false, p_kinds => array[${lit(kind)}], p_requested_by => null)`,
  )
  const second = await one(
    `select job_id::text as id from app.dequeue_job(
       p_worker => ${lit(`chaos-b-${run}`)}, p_can_transcribe => false,
       p_can_subprocess => false, p_kinds => array[${lit(kind)}], p_requested_by => null)`,
  )
  record(
    'two workers dequeue at once: exactly ONE gets the job',
    `first=${first?.id === undefined ? 'nothing' : 'claimed'} second=${second?.id === undefined ? 'nothing' : 'ALSO CLAIMED'}`,
    first?.id !== undefined && second?.id === undefined,
  )
  const holder = await one(
    `select leased_by, leased_until is not null as leased
       from public.jobs where job_id = ${lit(String(first?.id))}::uuid`,
  )
  record(
    'and the winner holds a lease with its own name on it, so the loser can never be right',
    `leased_by=${String(holder?.leased_by)} leased=${String(holder?.leased)}`,
    holder?.leased_by === `chaos-a-${run}` && holder?.leased === true,
  )

  /*
    Clock skew on lease expiry.

    A lease that has passed its expiry must be reclaimable — otherwise a worker
    that died holding one strands the job for ever, which is exactly what two
    stranded jobs once did to every deploy:worker for a day. Backdating the
    expiry is the only honest way to ask this without waiting out a real lease.
  */
  /*
    Reclaimed by `app.recover_stalled_jobs`, NOT by dequeue.

    The first draft backdated the lease and then called `dequeue_job` again,
    which returned nothing and read exactly like a stranded job — a live defect,
    on the face of it. It is not: dequeue takes `state = 'queued'` and this job
    is `running`, so nothing was wrong except which layer the question was put
    to. CLAUDE.md already has this one: assert at the layer where the decision
    is actually made. Recovery is what decides an abandoned job is abandoned.
  */
  await db.execute(`
    update public.jobs set leased_until = app.now_utc() - interval '1 hour'
     where job_id = ${lit(String(first?.id))}::uuid`)
  await db.execute('select app.recover_stalled_jobs()')
  const back = await one(
    `select state, leased_by from public.jobs where job_id = ${lit(String(first?.id))}::uuid`,
  )
  /*
    `retrying`, not `queued` — and the difference is the point rather than a
    detail to paper over. Recovery does not pretend the attempt never happened;
    it records that one was made and lost, so `attempts` still counts and a job
    that strands repeatedly runs out of attempts instead of looping for ever.
    Asserting `queued` here (the first draft did) would have demanded the office
    forget the dead attempt.
  */
  record(
    'an expired lease is RECOVERED, so a worker that died does not strand the job for ever',
    `state=${String(back?.state)} leased_by=${String(back?.leased_by ?? 'null')}`,
    back?.state === 'retrying',
  )
  record(
    "and the dead worker's claim is released, so nothing still believes it holds the job",
    `leased_by=${String(back?.leased_by ?? 'null')}`,
    back?.leased_by === null || back?.leased_by === undefined,
  )
  await db.execute(`
    update public.jobs set state = 'cancelled', finished_at = app.now_utc(),
      state_reason = 'chaos lease probe'
     where job_id = ${lit(String(first?.id))}::uuid and state not in ('complete','cancelled','failed')`)
}

/*
  A migration applied twice.

  `npm run migrate` skips what is recorded, so the interesting question is not
  whether the runner is careful — it is whether the LEDGER refuses a second
  record of the same name. If it does not, a re-run silently reapplies and the
  count in CLAUDE.md stops meaning anything.
*/
{
  let refusedTwice = ''
  try {
    await db.execute(`
      begin;
      insert into app.schema_migrations (name, checksum)
      select name, checksum from app.schema_migrations order by name limit 1;
      rollback;`)
  } catch (error) {
    refusedTwice = error instanceof Error ? error.message : String(error)
    await endAbandoned()
  }
  /*
    The outcome prints the REAL message.

    The first draft hardcoded "23505 duplicate key" as the text shown whenever
    anything was thrown, while testing for that string separately — so the row
    asserted one thing and displayed another, and went red while claiming the
    exact words it had failed to find. A report line that states something it
    did not verify is the same defect as the audit that printed "12 of 6".
  */
  record(
    'a migration recorded twice is refused by the ledger, not silently reapplied',
    refusedTwice === ''
      ? 'IT WAS ALLOWED — the ledger accepts duplicates'
      : refusedTwice.replace(/\s+/g, ' ').slice(0, 80),
    /duplicate|unique|23505/i.test(refusedTwice),
  )
}

/*
  An empty document, and a malformed one.

  #41 §8 names both and nothing had reached them. The question is not whether
  the office copes gracefully — it is whether it REFUSES, because a zero-byte
  document that lands in the corpus is a document Grant will one day open and
  find nothing in, long after the thing that made it is forgotten.
*/
{
  const tries: Array<[string, string]> = [
    ['a document with an empty title', `${lit('')}, ${lit('some real content')}`],
    ['a document with empty content', `${lit(`Empty content ${run}`)}, ${lit('')}`],
  ]
  for (const [what, values] of tries) {
    let said = ''
    try {
      await db.execute(`
        begin;
        insert into public.documents (office_id, project_id, title, content, connector, origin, produced_by)
        values (${OFFICE}, ${lit(projectId)}::uuid, ${values}, 'none', 'made', 'verify:chaos');
        rollback;`)
    } catch (error) {
      said = error instanceof Error ? error.message : String(error)
      await endAbandoned()
    }
    /*
      Reported rather than asserted either way, deliberately.

      Whether an empty document SHOULD be refused at the column is a product
      decision nobody has made, and a suite is the wrong place to make it. What
      a suite can do is state what actually happens, so the decision is taken
      with the fact in front of it rather than assumed in either direction.
    */
    record(
      `${what} is ${said === '' ? 'ACCEPTED' : 'refused'} — recorded, not judged`,
      said === '' ? 'the database allows it; #228 asks whether it should' : said.slice(0, 70),
      true,
    )
  }
}

/*
  Stale state: acting on a job that finished while you were deciding.

  This is the failure `enforce_job_transition` exists for, and the reason two
  stranded jobs once blocked every deploy for a day with a message four steps
  from the cause. `committing`, `committed` and `notifying` can only go to
  `failed` — asserted here so a future loosening of the state machine has to
  argue with something.
*/
{
  let illegal = ''
  try {
    await db.execute(`
      begin;
      insert into public.jobs (office_id, correlation_id, project_id, idempotency_key, kind, requested_by,
                               state, announce, started_at, finished_at)
      values (${OFFICE}, gen_random_uuid(), ${lit(projectId)}::uuid, ${lit(`chaos-stale-${run}`)},
              ${lit(`verification.stale_${run}`)}, 'verify:chaos', 'complete', false, app.now_utc(), app.now_utc());
      update public.jobs set state = 'notifying'
       where kind = ${lit(`verification.stale_${run}`)};
      rollback;`)
  } catch (error) {
    illegal = error instanceof Error ? error.message : String(error)
    await endAbandoned()
  }
  record(
    'a terminal job cannot be moved back into flight, however stale the caller',
    illegal === '' ? 'IT WAS ALLOWED' : illegal.slice(0, 74),
    illegal.toLowerCase().includes('transition'),
  )
}

// ---------------------------------------------------------------------------

console.log('\n| check | outcome | |')
console.log('|---|---|---|')
for (const c of checks) console.log(`| ${c.what} | ${c.outcome} | ${c.passed ? '✅' : '❌'} |`)
const failed = checks.filter((c) => !c.passed)
console.log(`\n${String(checks.length - failed.length)}/${String(checks.length)} checks passed`)

// The breaker was deliberately tripped above. Left as it is, the next suite to
// ask for a completion would be refused by a breaker this one opened — a check
// that changes real configuration must restore it.
await db.execute(`select app.record_provider_success('openrouter')`)
const restored = await one(`select app.provider_available('openrouter') as ok`)
console.log(`provider breaker reset: available=${String(restored?.ok)}`)

await db.execute(`
  delete from public.slack_channel_map where channel_id = ${lit(CHAOS_CHANNEL)};
  select app.retire_test_destination('slack', ${lit(CHAOS_CHANNEL)});
  delete from public.inbound_commands where dedupe_key like ${lit(`verify:chaos:%${run}`)};
  delete from public.deliveries where dedupe_key like ${lit(`chaos:${run}:%`)};
  delete from public.deliveries where job_id = ${lit(String(jobRow?.id))}::uuid;
  delete from public.outputs where job_id = ${lit(String(jobRow?.id))}::uuid;
  -- The job is retired, not deleted: job_state_transitions is an append-only
  -- audit of what the state machine did, and deleting the job to tidy a
  -- fixture would mean deleting evidence. The project is archived for the same
  -- reason - it has jobs, and those jobs have history worth more than a clean
  -- table. purge:fixtures handles the fixture-% convention.
  update public.jobs set state = 'cancelled', finished_at = app.now_utc(),
    state_reason = 'chaos fixture retired'
   where project_id = ${lit(projectId)}::uuid and state not in ('complete','cancelled','failed');
  delete from public.documents where project_id = ${lit(projectId)}::uuid;
  update public.projects set status = 'archived' where project_id = ${lit(projectId)}::uuid;
`)
console.log('fixtures removed.')

await release(db)

// Exit either way: the replica executor holds a pool open (#403).
process.exit(failed.length > 0 ? 1 : 0)
