/**
 * Does more than one person actually work on anything?
 *
 *   npm run verify:collaborates
 *
 * Issue #233. Grant asked directly whether the sub-agents are being used. The
 * measurement said no, and said it in three columns at once:
 *
 *   - `routing_decisions.delegation_depth` was **0 on every real row in the
 *     system's history**.
 *   - `consultations` held 13 real rows and every one of them was Claire
 *     choosing who answers — a routing decision, not a hand-off.
 *   - `jobs.parent_job_id` was set on 247 jobs and not one of them came from an
 *     agent: they were plan steps and notebook mechanics.
 *
 * Three separate causes, none of which is "the mechanism is missing":
 *
 *   1. `pickRoster` returns up to five names and `handlers/instruction.ts`
 *      took `roster[0]` and threw the rest away.
 *   2. `recordDecision`'s `delegationDepth` argument had never been passed by
 *      any caller, so the column was 0 by construction whatever happened.
 *   3. The decision recorded `[who.slug]` — one name — however many were
 *      convened, so even the record was narrower than the decision.
 *
 * ## What this proves
 *
 * That a request genuinely belonging to two specialists produces a second
 * agent doing real work, through the canonical inbound path, on the deployed
 * worker. Not that the mechanism exists — `app.enqueue_child` has existed for
 * months and CLAUDE.md is full of features that existed and were never
 * reached.
 *
 * ## And that it stays bounded
 *
 * The expensive failure here is not under-delegation, it is a job multiplier.
 * So the suite asserts the three properties that keep it safe as hard as it
 * asserts that it happens at all: the child cannot message Grant, the chain
 * terminates rather than recursing, and the depth cap refuses a fourth level.
 */

import type { SqlExecutor } from '../../src/db/executor.ts'
import { withdrawRunQuestions } from './run-questions.ts'
import { suiteDb } from './suite-db.ts'

const db: SqlExecutor = await suiteDb()
const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`

let pass = 0
let fail = 0
const ok = (what: string, good: boolean, note = ''): void => {
  if (good) {
    pass++
    console.log(`  ok   ${what}${note === '' ? '' : ` — ${note}`}`)
  } else {
    fail++
    console.error(`  FAIL ${what}${note === '' ? '' : ` — ${note}`}`)
  }
}
const one = async (sql: string): Promise<Record<string, unknown>> =>
  ((await db.execute(sql)).rows as Record<string, unknown>[])[0] ?? {}
const all = async (sql: string): Promise<Record<string, unknown>[]> =>
  (await db.execute(sql)).rows as Record<string, unknown>[]

console.log('\nverify:collaborates — does a second specialist actually do anything\n')

const run = Math.random().toString(36).slice(2, 10)
/*
  `verify-` is what makes every job this writes harness traffic.

  `enqueue_inbound` composes `requested_by` as `<origin_channel>:<actor>` and
  `jobs.is_fixture` has a `%:verify-%` branch (0342). The CHILD inherits
  `requested_by` from its parent verbatim, so the whole tree is fixture — which
  matters more here than in most suites, because these jobs run for real and
  would otherwise land in Grant's health readings. CLAUDE.md records three
  occasions when harness traffic was about to be reported to him as the office
  collapsing, and a suite whose entire point is to make agents do work is the
  likeliest place for a fourth.
*/
const ACTOR = `verify-collab-${run}`

const project = String(
  (
    await one(`
      insert into public.projects (office_id, name, slug, status)
      values (app.test_office(), ${lit(`Fixture collab ${run}`)}, ${lit(`fixture-collab-${run}`)}, 'paused')
      returning project_id::text as id`)
  ).id,
)

/*
  A request that genuinely belongs to two people.

  Not a contrivance: what a price change costs and how it is announced are two
  different jobs for two different specialists, and answering only half of it is
  the actual failure Grant would notice.

  The four words at the front are load-bearing and were learned by getting it
  wrong. Without them `classifyIntent` recognises nothing, the classification
  is `thought`/unconfident, and #232's unrecognised branch caps the roster at
  ONE — correctly, and not merely as a preference:
  `routing_decisions_unconfident_stays_small` refuses a wider roster on an
  unconfident row. So a suite phrased that way would be asserting against a
  safety rule rather than against the feature, and it would fail while the
  office was behaving exactly as designed. Verified before relying on it:
  "I need you to …" classifies as a confident `assignment` and the roster comes
  back [finance-director, communications-director].
*/
const ASK =
  'I need you to model the margin impact of the fifteen percent price cut and ' +
  'draft the announcement email that goes with it.'

const key = `teamhq:collab_probe:${run}`
const parent = String(
  (
    /*
      #403: one DO block (atomic on every transport) and the read after it. It was begin, a temp table and commit,
      whose rows only came back where the transport returned the select before the commit.
    */
    await one(`
      do $ask$
      declare v_c uuid; v_j uuid;
      begin
        insert into public.inbound_commands
          (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key, received_at, project_id)
        values (app.test_office(), 'teamhq', ${lit(`collab-${run}`)}, ${lit(ACTOR)}, ${lit(ASK)},
                ${lit(key)}, app.now_utc(), ${lit(project)}::uuid)
        returning command_id into v_c;
        v_j := (app.enqueue_inbound(v_c) ->> 'job_id')::uuid;
        /*
          Closed in the SAME transaction as the enqueue.

          The announce column DEFAULTS TO TRUE and the worker ticks every
          minute, so a separate UPDATE is a race against a message to his phone.
        */
        update public.jobs set announce = false where job_id = v_j;
      end
      $ask$;
      select j.job_id::text as id
        from public.inbound_commands c
        join public.jobs j on j.idempotency_key = format('inbound-%s', c.command_id)
       where c.dedupe_key = ${lit(key)};`)
  ).id,
)

ok(
  'the probe cannot reach Grant',
  Number(
    (
      await one(
        `select count(*)::int as n from public.jobs where job_id = ${lit(parent)}::uuid and announce`,
      )
    ).n,
  ) === 0,
  'announce is false on the parent',
)

process.stdout.write('       waiting for the office')
const deadline = Date.now() + 9 * 60 * 1000
let children: Record<string, unknown>[] = []
while (Date.now() < deadline) {
  children = await all(`
    select j.job_id::text as job_id, j.state::text as state, j.announce,
           coalesce(j.state_reason, '') as reason,
           (select count(*) from public.deliveries d
             where d.job_id = j.job_id and d.sent_at is not null)::int as deliveries,
           coalesce(j.recipient_agent, '') as recipient,
           j.pinned_config ->> 'addressed_to' as addressed_to,
           j.pinned_config ->> 'handed_off_by' as handed_off_by,
           app.job_depth(j.job_id)::int as depth
      from public.jobs j
     where j.parent_job_id = ${lit(parent)}::uuid`)
  /*
    Wait for the CHILDREN to finish, not merely for the parent.

    The first version broke as soon as the parent was terminal and a child
    existed, and then asserted on the child's routing decision — which that
    child writes near the end of its own run. It reported "no routing decision
    was recorded for any child" about a child that was still `running`, which
    reads exactly like the column never being written. Assert after the thing
    you are asserting about has happened.
  */
  const settled = (x: unknown): boolean => ['complete', 'failed', 'cancelled'].includes(String(x))
  /*
    A child that stopped to ask Grant has finished, for this suite's purposes.

    `office.pursue` under `autonomy = suggest` -- the global default set by
    migration 0027 and never changed by a person -- correctly pauses with
    `awaiting_approval` and `waiting_on = "Grant answers, or raises this
    project's autonomy above suggest"`. That is the office behaving exactly as
    designed, and it is a TERMINAL state for anything running unattended:
    nothing will move it without a human.

    Before this, the loop waited for it anyway and ran to the nine-minute
    deadline twice, reporting exit 124. A suite that hangs on correct
    behaviour teaches whoever reads it to discount the timeout.

    Keyed on the approval reason, not on `paused` generally: a pause for a
    rate limit or a dependency WILL resolve on its own and must still be
    waited for. And it is asserted below rather than merely tolerated --
    silently accepting a pause would hide a regression that made the office
    stop asking.
  */
  const askedAndStopped = (c: Record<string, unknown>): boolean =>
    String(c.state) === 'paused' && String(c.reason ?? '').startsWith('awaiting_approval:')
  const finished = (c: Record<string, unknown>): boolean => settled(c.state) || askedAndStopped(c)
  const done = String(
    (await one(`select state::text as s from public.jobs where job_id = ${lit(parent)}::uuid`)).s,
  )
  if (settled(done) && children.length > 0 && children.every(finished)) break
  process.stdout.write('.')
  await new Promise((r) => setTimeout(r, 15_000))
}
console.log('')

/*
  Say out loud what the office did with the autonomy level it was given.

  Reported rather than asserted either way: whether a pursue child stops to
  ask depends on `autonomy_settings`, which is Grant's to set, and a check
  that failed when he raised or lowered it would be asserting against his
  preference rather than against the product.
*/
const paused = children.filter(
  (c) => String(c.state) === 'paused' && String(c.reason ?? '').startsWith('awaiting_approval:'),
)
const level = String(
  (await one(`select level::text as v from public.autonomy_settings where project_id is null`)).v ??
    '(unset)',
)
console.log(
  `       autonomy ${level}: ${String(paused.length)} of ${String(children.length)} child job(s) stopped to ask rather than acting`,
)
ok(
  'every child reached a terminal state — finished, or stopped to ask Grant',
  children.length > 0 &&
    children.every(
      (c) =>
        ['complete', 'failed', 'cancelled'].includes(String(c.state)) ||
        String(c.reason ?? '').startsWith('awaiting_approval:'),
    ),
  children.map((c) => String(c.state)).join(', ') || 'no children',
)

const parentRow = await one(`
  select state::text as state, coalesce(recipient_agent, '') as recipient
    from public.jobs where job_id = ${lit(parent)}::uuid`)
const decision = await one(`
  select coalesce(array_to_string(roster, ','), '') as roster, delegation_depth::int as depth,
         confident, coalesce(roster_reason, '') as why
    from public.routing_decisions where job_id = ${lit(parent)}::uuid`)

console.log(
  `       parent ${String(parentRow.state)}, answered by ${String(parentRow.recipient) || '(nobody)'}, ` +
    `roster [${String(decision.roster)}]`,
)

ok(
  'the office convened more than one person',
  String(decision.roster).split(',').filter(Boolean).length > 1,
  `roster was [${String(decision.roster) || 'empty'}] — ${String(decision.why).slice(0, 90)}`,
)

ok(
  'and handed the rest of it to them as real work',
  children.length > 0,
  children.length === 0
    ? 'no child job was created'
    : `${String(children.length)} child job(s): ${children.map((c) => `${String(c.addressed_to)} (${String(c.state)})`).join(', ')}`,
)

/*
  ## Which children these next three assertions are about

  A HAND-OFF, which is what this suite exists to measure: a child carrying
  `handed_off_by`, created because one specialist asked another to do
  something.

  That distinction used to be invisible because the wait loop only ever broke
  when every child was `complete`, so a child that was not a hand-off and had
  stopped for approval simply never arrived here — the suite timed out at nine
  minutes instead. Now that an approval pause is recognised as terminal, an
  `office.pursue` child reaches these lines with `handed_off_by = null`, no
  output and `announce` still set, and failed three assertions written about
  something else entirely.

  Scoped by WHAT THE JOB IS rather than by whether it happens to have
  finished, so a hand-off that stalls still fails these and is not quietly
  excused. The non-hand-off children are asserted separately below rather than
  dropped.
*/
const handOffs = children.filter((c) => String(c.handed_off_by ?? '') !== '')
const others = children.filter((c) => String(c.handed_off_by ?? '') === '')

ok(
  'the request produced at least one real hand-off',
  handOffs.length > 0,
  `${String(handOffs.length)} hand-off(s) of ${String(children.length)} child job(s)`,
)

/*
  The bound that matters most.

  Grant hears from the Chief of Staff and nobody else
  (`telegram.only_chief_speaks`). A hand-off that announced would break that in
  the loudest possible way — one request becoming two notifications — and it is
  the failure he would notice first.
*/
ok(
  'no handed-off job can message Grant',
  handOffs.every((c) => c.announce === false),
  `${String(handOffs.filter((c) => c.announce !== false).length)} of ${String(handOffs.length)} announcing`,
)

/*
  And the safety property still covers every OTHER child, by the route that
  actually decides it. A pursue child waiting for Grant's approval keeps
  `announce` — correctly, since he is the one who would be answering — so the
  claim worth making about it is not that it stays quiet but that it has not
  spoken, and cannot while it is paused.
*/
ok(
  'and nothing else the request spawned has reached Grant either',
  others.every((c) => Number(c.deliveries ?? 0) === 0),
  others.length === 0
    ? 'no other children'
    : others.map((c) => `${String(c.state)}: ${String(c.deliveries ?? 0)} delivery(s)`).join(', '),
)

ok(
  'the hand-off names who asked for it, so it is a hand-off and not a routing decision',
  handOffs.length > 0 && handOffs.every((c) => String(c.handed_off_by ?? '') !== ''),
  handOffs.map((c) => `${String(c.handed_off_by)} -> ${String(c.addressed_to)}`).join(', '),
)

/*
  The chain terminates by CONSTRUCTION, not merely by the cap.

  A child carries `addressed_to`, so it takes the addressed-directly branch of
  `speaker` and convenes nobody further. The depth trigger would stop it at
  three regardless; this asserts it stops at one, which is the difference
  between a bounded feature and one that merely cannot run away.
*/
const grandchildren = Number(
  (
    await one(`
      select count(*)::int as n from public.jobs
       where parent_job_id in (select job_id from public.jobs where parent_job_id = ${lit(parent)}::uuid)`)
  ).n,
)
ok(
  'the chain terminates at one level',
  grandchildren === 0,
  `${String(grandchildren)} grandchildren`,
)

const childDecisions = await all(`
  select r.delegation_depth::int as depth, coalesce(array_to_string(r.roster, ','), '') as roster
    from public.routing_decisions r
    join public.jobs j on j.job_id = r.job_id
   where j.parent_job_id = ${lit(parent)}::uuid`)
ok(
  'the depth reaches the column that reports it',
  childDecisions.length > 0 && childDecisions.every((d) => Number(d.depth) > 0),
  childDecisions.length === 0
    ? 'no routing decision was recorded for any child'
    : `depths ${childDecisions.map((d) => String(d.depth)).join(', ')}`,
)

/*
  And the second agent actually produced something.

  A child job that runs and writes nothing is delegation in the same nominal
  sense the office already had — #65's complaint was never that no rows
  existed, it was that the rows described work nobody did. The floor is
  deliberately low (a few hundred characters) because this is not a quality
  check; it is the difference between a second agent working and a second job
  existing.
*/
/*
  The outputs of the HAND-OFFS, for the reason stated above: a child that
  stopped to ask Grant has not done the work yet, by design, and judging its
  stub as filler would be asserting against the approval gate.
*/
const produced = await all(`
  select o.output_id::text as id, length(coalesce(o.body, ''))::int as len,
         coalesce(o.body, '') as body, coalesce(j.recipient_agent, '') as by
    from public.outputs o
    join public.jobs j on j.job_id = o.job_id
   where j.parent_job_id = ${lit(parent)}::uuid
     and coalesce(j.pinned_config ->> 'handed_off_by', '') <> ''`)
/*
  A LENGTH FLOOR PENALISES THE HONEST SHORT ANSWER, and it did.

  This check was `len > 200` for every child, and it went red on

      I need the product's cost structure and sales data to model the margin
      impact and draft the announcement email — could you share those?

  133 characters, from the communications director, and it is the office's
  first invariant working: it was handed real work, it looked, the figures are
  not in the records, and it asked for them by name rather than inventing them.
  CLAUDE.md records the same correction twice already — a judge that graded
  compliance marked as POOR an answer that admitted it had not looked, and a
  held-out corpus scored 3/6 against six honest refusals because the
  expectation was a list of ways of saying "I cannot see it". A floor is that
  mistake in arithmetic: *"an invented summary of a document that does not
  exist is long."*

  What this check is actually for stands: #65's complaint was never that no
  rows existed, it was that the rows described work nobody did. So the
  discrimination is against a child that wrote NOTHING or wrote filler, and it
  is stated as two ways of doing real work rather than one:

    - substantive — over the old floor, no further question asked; or
    - a specific ask or absence — it asks, or reports finding nothing, AND it
      names the subject it was handed, so "can you help?" cannot pass.

  The subject words come from `ASK` itself rather than from a list written
  here, so rewording the request cannot leave the check asserting against
  vocabulary the suite no longer uses.
*/
const SUBJECT = [...new Set(ASK.toLowerCase().match(/[a-z]{5,}/g) ?? [])].filter(
  (w) => !['need', 'model', 'that', 'goes', 'with'].includes(w),
)
const asksOrReportsAbsence = (body: string): boolean => {
  const t = body.toLowerCase()
  const naming = SUBJECT.filter((w) => t.includes(w)).length
  const asking = /\?/.test(body) || /\b(?:could|can|would)\s+you\b|\bi need\b/.test(t)
  const absent =
    /\bno(?:thing| record| data| figures)?\b|\bdo(?:n't| not) (?:see|have|hold)\b/.test(t)
  return naming >= 2 && (asking || absent)
}
const shortfall = produced.filter(
  (p) => !(Number(p.len) > 200 || (Number(p.len) >= 60 && asksOrReportsAbsence(String(p.body)))),
)
ok(
  'the second agent produced real work, not merely a second job',
  produced.length > 0 && shortfall.length === 0,
  produced.length === 0
    ? 'the child job wrote no output at all'
    : produced
        .map(
          (p) =>
            `${String(p.by)}: ${String(p.len)} chars (${
              Number(p.len) > 200
                ? 'substantive'
                : asksOrReportsAbsence(String(p.body))
                  ? 'a named ask'
                  : 'FILLER'
            })`,
        )
        .join(', '),
)

/*
  A consultation whose requester is a SPECIALIST.

  `record_consultation` refuses a self-consultation, and the pre-existing
  caller always passes 'chief-of-staff' — so a row whose `requested_by` is
  anybody else can only have come from one specialist reaching for another,
  which is the thing §9's economics table was built to count and had never
  once recorded.
*/
const consults = await all(`
  select by.slug as by, who.slug as who
    from public.consultations c
    join public.staff who on who.staff_id = c.consulted_staff
    left join public.staff by on by.staff_id = c.requested_by
   where c.job_id = ${lit(parent)}::uuid`)
ok(
  'the hand-off is recorded as a consultation between two specialists',
  consults.some((c) => String(c.by ?? '') !== '' && String(c.by) !== 'chief-of-staff'),
  consults.length === 0
    ? 'no consultation recorded'
    : consults.map((c) => `${String(c.by)} -> ${String(c.who)}`).join(', '),
)

/*
  CONTROL: the depth cap still refuses.

  In a transaction that is rolled back, because the assertion is about a
  REFUSAL and there is nothing to keep. CLAUDE.md records what
  `verify:disconnect` cost by wrapping the assertion instead of the call: the
  wrapper cannot know which kind it is until it has already happened.
*/
const cap = await one(`
  select coalesce((value #>> '{}')::int, 3) as m
    from public.system_config where key = 'agents.max_delegation_depth'`)
const refused = await db
  .execute(`
    begin;
    do $$
    declare v_id uuid := ${lit(parent)}::uuid;
    begin
      for i in 1..${String(Number(cap.m ?? 3) + 1)} loop
        v_id := app.enqueue_child(app.job_office(v_id), v_id, 'office.instruction', '{}'::jsonb, interval '0', false);
      end loop;
    end $$;
    rollback;`)
  .then(() => '')
  .catch((e: unknown) => (e as Error).message)
ok(
  'CONTROL: delegation deeper than the configured cap is refused',
  refused.includes('delegation depth'),
  refused === ''
    ? `a chain of ${String(Number(cap.m ?? 3) + 1)} was ACCEPTED — the cap is not enforced`
    : `cap is ${String(cap.m)}; refused`,
)

/*
  Teardown.

  A completed job is TERMINAL and `complete -> cancelled` is refused by
  `enforce_job_transition`, which is right — a finished job did not later get
  cancelled. Only what is still queued is cancelled, and the project is left to
  `check:leaks` because a project holding jobs can never be deleted (ADR-0022).
  These are fixture jobs, so they are excluded from every reader that reports
  to Grant.
*/
await db
  .execute(`
    update public.jobs
       set state = 'cancelled', finished_at = app.now_utc(),
           state_reason = 'verify:collaborates, cancelled in teardown'
     where (job_id = ${lit(parent)}::uuid or parent_job_id = ${lit(parent)}::uuid)
       and state in ('queued', 'retrying', 'paused')`)
  .catch(() => undefined)

// #372: a cancelled job does not close the question its pursuit raised; withdraw them and remove their to-dos.
const questions = await withdrawRunQuestions(db, [parent], 'verify:collaborates')
ok(
  'no open question or to-do of this run is left',
  questions.left === 0,
  `withdrew ${String(questions.withdrawn)}, removed ${String(questions.removed)} to-do(s), ${String(questions.left)} left`,
)

console.log(`\n${String(pass)}/${String(pass + fail)} checks passed`)
if (fail > 0) process.exit(1)
