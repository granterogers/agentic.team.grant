/**
 * #365 (migration 1139): a turn cancelled without his asking, and with no reason given, owes him a word.
 *
 *   npx tsx scripts/isolated/cancelled-owes-a-word-365.ts <replica-db>
 *
 * On 13 September a dashboard turn went queued -> cancelled fifteen seconds after he asked, with no reason and no
 * stop request, and the office said nothing. 1024's sweep (`app.jobs_owing_a_word`, drained every tick) spoke only for
 * `failed`.
 *
 * Every case drives the REAL `drain` (real sweeps, real SQL) with a recording notifier, and asserts canonical rows: how
 * many times the notifier was reached for the job, and how many code-composed notices were stored against it. It
 * never asserts the wording.
 *
 * Told: a real root turn cancelled by a bare update, no reason, no stop request (the #365 shape), once and only once.
 * Silent, each a control of equal weight: a stop he asked for through app.request_stop; the handed-on work a stop in
 * conversation (app.stop_conversation_work) cancels, which is always a child step; a cancel that states a reason
 * (every suite teardown and purge does); a child step; a test turn; a cancellation older than the sweep's window.
 * And the sweep is shown able to fail: with the old failed-only body of app.jobs_owing_a_word restored on this clone,
 * the #365 turn is not listed; with 1139's restored, it is.
 *
 * Run on a disposable clone (`create database x template gate_cand`): the worker commits as it goes.
 */
import { apology } from '../../src/jobs/lastword.ts'
import { drain, type Handler, type Reviewer } from '../../src/jobs/worker.ts'
import { isolated } from './guard.ts'
import { realParent } from './real-telegram.ts'

const db = await isolated(process.argv[2] ?? 'x365')
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string) => (await db.execute(sql)).rows[0] as Record<string, unknown>
const results: { ok: boolean }[] = []
const check = (what: string, ok: boolean, detail: string) => {
  results.push({ ok })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} - ${detail}`)
}
const review: Reviewer = async () => ({ status: 'approved', notes: 'isolated proof' })
const dormant: Handler = {
  kind: 'office.instruction',
  reach: 'internal',
  handle: async () => {
    throw new Error('isolated: nothing here should be dequeued')
  },
}
const notices = async (id: string) =>
  Number(
    (
      await one(
        `select count(*)::int as n from public.outputs
          where job_id = ${lit(id)}::uuid and body in (${lit(apology(false))}, ${lit(apology(true))})`,
      )
    ).n,
  )
/**
 * Quiet the queue so a tick is about the jobs this proof made. It states a reason, as every deliberate canceller must:
 * a bare cancel is exactly what this proof says owes a word.
 */
const clear = () =>
  db.execute(
    `update public.jobs set state = 'cancelled', state_reason = 'isolated proof: quiet the queue'
      where state in ('paused', 'queued', 'retrying', 'running')`,
  )
/** One tick of the real worker, sweeps and deliveries only (nothing is dequeued). */
const tick = async (told: string[]) => {
  await drain(db, `cancel365-${Date.now().toString(36)}`, [dormant], review, 0, {
    canTranscribe: false,
    canSubprocess: false,
    notify: async (job, output) => {
      told.push(job.jobId)
      void output
      return { note: 'stub' } as never
    },
  })
}
const bareCancel = (id: string) =>
  db.execute(`update public.jobs set state = 'cancelled' where job_id = ${lit(id)}::uuid`)
const listed = async (id: string) =>
  Number(
    (
      await one(
        `select count(*)::int as n from app.jobs_owing_a_word(1000) w where w.job_id = ${lit(id)}::uuid`,
      )
    ).n,
  ) === 1
const times = (told: string[], id: string) => told.filter((t) => t === id).length

await clear()

// ---- told: the #365 shape -------------------------------------------------------------------------------------------
const unasked = await realParent(db)
await bareCancel(unasked)
{
  const row = await one(
    `select state::text as s, stop_requested_at is null and stop_requested_by is null as unasked,
            coalesce(btrim(state_reason), '') = '' as no_reason, parent_job_id is null as root,
            app.harness_job(job_id) as harness
       from public.jobs where job_id = ${lit(unasked)}::uuid`,
  )
  check(
    'the #365 turn: a real root turn, cancelled, nobody asked, no reason',
    row.s === 'cancelled' &&
      row.unasked === true &&
      row.no_reason === true &&
      row.root === true &&
      row.harness === false,
    JSON.stringify(row),
  )
  check('the sweep lists it', await listed(unasked), 'app.jobs_owing_a_word')
  const told: string[] = []
  await tick(told)
  check(
    'the person who asked is told, once',
    times(told, unasked) === 1 && (await notices(unasked)) === 1,
    `${times(told, unasked)} send(s), ${await notices(unasked)} stored notice(s)`,
  )
  await tick(told)
  await tick(told)
  check(
    'later ticks never repeat it',
    times(told, unasked) === 1 && (await notices(unasked)) === 1 && !(await listed(unasked)),
    `${times(told, unasked)} send(s), ${await notices(unasked)} stored`,
  )
}

// ---- silent: he asked for the stop (app.request_stop) ---------------------------------------------------------------
const stopped = await realParent(db)
await one(`select app.request_stop(app.operator_office(), ${lit(stopped)}::uuid, 'grant') as v`)

/** A child step handed on from a real turn, through the same door the office uses. */
const childOf = async (root: string) =>
  String(
    (
      await one(
        `select app.enqueue_child(app.job_office(${lit(root)}::uuid), ${lit(root)}::uuid, 'notebook.generate',
                '{"kind":"slides","instructions":"x"}'::jsonb)::text as c`,
      )
    ).c,
  )

// ---- silent: a stop asked for in conversation (app.stop_conversation_work) ------------------------------------------
// It cancels the work a turn handed on, never the turn: so what it cancels is always a child, and owes nothing.
const talking = await realParent(db)
const handedOn = await childOf(talking)
const talkingCommand = String(
  (
    await one(
      `select pinned_config ->> 'command_id' as c from public.jobs where job_id = ${lit(talking)}::uuid`,
    )
  ).c,
)
const stoppedInConversation = await one(
  `select app.stop_conversation_work(app.operator_office(), ${lit(talkingCommand)}::uuid) as v`,
)
{
  const row = await one(
    `select (select state::text from public.jobs where job_id = ${lit(handedOn)}::uuid) as child,
            (select state::text from public.jobs where job_id = ${lit(talking)}::uuid) as turn`,
  )
  check(
    'a stop in conversation cancels the handed-on work and leaves the turn',
    row.child === 'cancelled' && row.turn !== 'cancelled',
    `${JSON.stringify(row)}; ${JSON.stringify(stoppedInConversation.v)}`,
  )
}

// ---- silent: a cancel that states its reason (every teardown and purge does) ----------------------------------------
const reasoned = await realParent(db)
await db.execute(
  `update public.jobs set state = 'cancelled', state_reason = 'verify-boundary teardown'
    where job_id = ${lit(reasoned)}::uuid`,
)

// ---- silent: a child step (its parent answers for it) ---------------------------------------------------------------
const parent = await realParent(db)
const child = await childOf(parent)
await bareCancel(child)

// ---- silent: a test turn (and, further down, a cancellation older than the sweep's window) --------------------------
// Through a production door with a declared harness label, as a suite's turn arrives.
const fixture = await (async () => {
  const key = `teamhq:verify_cancelled:${Date.now().toString(36)}.1`
  const cmd = await one(`set local application_name = 'PostgREST 14.5';
    insert into public.inbound_commands (office_id, project_id, origin_channel, origin_ref, actor, instruction, dedupe_key, subject)
    values (app.operator_office(), app.unnamed_project(app.operator_office()), 'teamhq', ${lit(`verify-cancel365:${Date.now()}`)}, 'verify-cancel365', 'a test turn', ${lit(key)}, 'verify-cancel365')
    returning command_id::text as id`)
  const enq = await one(
    `set local application_name = 'PostgREST 14.5'; select public.enqueue_inbound(${lit(String(cmd.id))}::uuid) as v`,
  )
  return ((typeof enq.v === 'string' ? JSON.parse(enq.v) : enq.v) as { job_id: string }).job_id
})()
check(
  'control: the test turn is recognised as harness traffic',
  (await one(`select app.harness_job(${lit(fixture)}::uuid) as h`)).h === true,
  'app.harness_job',
)
await bareCancel(fixture)

{
  const told: string[] = []
  await tick(told)
  await tick(told)
  const silent: [string, string][] = [
    ['a stop he asked for (request_stop)', stopped],
    ['the work a stop in conversation cancelled', handedOn],
    ['a cancel that states a reason', reasoned],
    ['a child step', child],
    ['a test turn', fixture],
  ]
  for (const [what, id] of silent) {
    const st = String(
      (await one(`select state::text as s from public.jobs where job_id = ${lit(id)}::uuid`)).s,
    )
    check(
      `silent: ${what}`,
      st === 'cancelled' &&
        !(await listed(id)) &&
        times(told, id) === 0 &&
        (await notices(id)) === 0,
      `${st}; ${times(told, id)} send(s), ${await notices(id)} stored`,
    )
  }
  const owed = Number(
    (await one(`select count(*)::int as n from app.owed_a_word(${lit(child)}::uuid)`)).n,
  )
  check('the child is owed nothing at all, whatever the window', owed === 0, `${owed} row(s)`)
}

// ---- the sweep can fail: the old failed-only body ------------------------------------------------------------------
const second = await realParent(db)
await bareCancel(second)
check('control: a second #365 turn is listed under 1139', await listed(second), 'listed')
// The window still bounds it (job_state_transitions is append-only, so a cancellation is aged by narrowing the window):
// applying 1139 apologises for nothing that ended before it.
{
  const n = Number(
    (
      await one(
        `select count(*)::int as n from app.jobs_owing_a_word(1000, interval '1 microsecond') w
          where w.job_id = ${lit(second)}::uuid`,
      )
    ).n,
  )
  check('silent: a cancellation older than the window', n === 0, `${n} listed`)
}
await db.execute('begin')
await db.execute(`create or replace function app.jobs_owing_a_word(p_limit integer default 20, p_window interval default '00:30:00'::interval)
 returns table(job_id uuid, correlation_id uuid, project_id uuid, kind text, office_id uuid)
 language sql stable security definer set search_path to '' as $f$
  select j.job_id, j.correlation_id, j.project_id, j.kind::text, j.office_id from public.jobs j
   where j.state = 'failed'
     and exists (select 1 from public.offices o where o.office_id = j.office_id and o.state = 'active')
     and exists (select 1 from public.job_state_transitions t where t.job_id = j.job_id and t.to_state = 'failed' and t.occurred_at > now() - p_window)
     and coalesce((j.pinned_config ->> 'last_word_told')::boolean, false) = false
     and coalesce((j.pinned_config ->> 'last_word_tries')::integer, 0) < 3
     and exists (select 1 from app.owed_a_word(j.job_id))
     and not app.harness_job(j.job_id)
   order by j.updated_at limit greatest(p_limit, 0) $f$`)
const sabotaged = await listed(second)
await db.execute('rollback')
check(
  'sabotage: with the old failed-only sweep, the #365 turn is not listed (the check can fail)',
  !sabotaged,
  String(sabotaged),
)
check('restored: it is listed again', await listed(second), 'listed')

const failed = results.filter((r) => !r.ok).length
console.log(`\n${String(results.length - failed)}/${String(results.length)} passed`)
await db.end()
process.exitCode = failed === 0 ? 0 : 1
