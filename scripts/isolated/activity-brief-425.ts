/**
 * #425 (b) on a replica, through the real instruction handler: the team reads its own Activity history when asked what
 * happened, and only its own.
 *
 * With the ledger switched on in the replica, events are recorded through the product's own writer (app.record_activity)
 * in a project, in a second project, office-wide, eleven days ago, and in ANOTHER office; and a suite's (synthetic)
 * Telegram message is left in the project. A stand-in model records every prompt. Then:
 *   - asked "what happened on <project> this week?" in that project, the prompt carries the brief with that project's
 *     event and none of the others (not the other project's, not the office-wide one, not the old one, not the other
 *     office's, not the suite's message);
 *   - asked "what has the team been doing?" outside any project, the brief is office-wide: all three of this office's
 *     recent events, still not the old one, the other office's or the suite's;
 *   - CONTROL: a question about something else carries no brief;
 *   - CONTROL: with the ledger switched off, the same question carries no brief (the read says enabled false).
 *
 * Usage: tsx scripts/isolated/activity-brief-425.ts <db>
 */
import { instructionHandler } from '../../src/handlers/instruction.ts'
import type { Job } from '../../src/jobs/worker.ts'
import { lit, officeSql, scopeOf, scopeOfProject } from './fixtures-jobs.ts'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'activity425')
const run = Date.now().toString(36).slice(-5)
const one = async (sql: string) => (await db.execute(sql)).rows[0] as Record<string, unknown>
let pass = 0
let fail = 0
const check = (what: string, ok: boolean, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === '' ? '' : ` - ${detail}`}`)
}

const ledger = async (on: boolean) => {
  await db.execute(
    `update public.system_config set value = ${on ? "'true'" : "'false'"}::jsonb where key = 'activity.ledger_enabled'`,
  )
  await db.execute(`insert into public.system_config (key, value, description)
    values ('activity.ledger_offices', '{"version": 1, "mode": "all"}'::jsonb, 'replica proof #425')
    on conflict (key) do update set value = excluded.value`)
}
await ledger(true)

const office = String((await one(`select ${officeSql('real')}::text as o`)).o)
const other = String((await one(`select ${officeSql('test')}::text as o`)).o)
// The product's own door (an active project needs an attachment, ADR-0014), as the Activity seed makes them.
const project = async (name: string, slug: string): Promise<string> => {
  const r = await one(
    `select app.hq_create_project(${lit(office)}::uuid, ${lit(name)}, 'upload', ${lit(slug)}, ${lit(name)}, true) as v`,
  )
  const v = (typeof r.v === 'string' ? JSON.parse(r.v) : r.v) as { project_id: string }
  return String(v.project_id)
}
const RIVER = `Riverside zz${run}`
const pid = await project(RIVER, `riverside-zz${run}`)
const qid = await project(`Harbour zz${run}`, `harbour-zz${run}`)

// Recent ones minutes old, so that on a clone other proofs have also written to, they are still among the newest twenty.
const record = async (o: string, marker: string, projectId: string | null, hoursAgo: number) =>
  db.execute(`select app.record_activity(
      p_office => ${lit(o)}::uuid, p_event_type => 'budget.threshold_reached',
      p_idempotency_key => ${lit(`zz425:${run}:${marker}`)}, p_actor_kind => 'system', p_actor => 'office',
      p_summary => ${lit(`${marker} ${run}`)},
      p_project_id => ${projectId === null ? 'null' : `${lit(projectId)}::uuid`},
      p_occurred_at => app.now_utc() - make_interval(mins => ${String(Math.round(hoursAgo * 60))}))`)
await record(office, 'ZZ425-HERE', pid, 0.05)
await record(office, 'ZZ425-OTHERPROJECT', qid, 0.05)
await record(office, 'ZZ425-OFFICEWIDE', null, 0.1)
await record(office, 'ZZ425-OLD', pid, 11 * 24)
await record(other, 'ZZ425-FOREIGN', null, 0.05)
// A suite's message in the project: synthetic, so never activity.
const sp = scopeOfProject(pid)
await db.execute(`insert into public.inbound_commands (${sp.cols}, origin_channel, origin_ref, actor, instruction, dedupe_key, synthetic, received_at)
  values (${sp.vals}, 'telegram', ${lit(`zz425${run}:s`)}, 'grant', 'suite turn', ${lit(`verify:zz_activity:${run}`)}, true, app.now_utc() - interval '3 hours')`)

const job = async (
  cols: { cols: string; vals: string },
  key: string,
  said: string,
): Promise<Job> => {
  const cmd =
    await one(`insert into public.inbound_commands (${cols.cols}, origin_channel, origin_ref, actor, instruction, dedupe_key, subject)
    values (${cols.vals}, 'teamhq', ${lit(`a425${run}${key}:1`)}, 'grant', ${lit(said)}, ${lit(`teamhq:activity:${run}.${key}`)}, 'grant')
    returning command_id::text as id`)
  const enq = await one(`select app.enqueue_inbound(${lit(String(cmd.id))}::uuid) as v`)
  const v = (typeof enq.v === 'string' ? JSON.parse(enq.v) : enq.v) as { job_id: string }
  const j =
    await one(`select job_id::text as id, kind, correlation_id::text as c, project_id::text as p, idempotency_key as k
    from public.jobs where job_id = ${lit(v.job_id)}::uuid`)
  return {
    jobId: String(j.id),
    kind: String(j.kind),
    correlationId: String(j.c),
    projectId: j.p === null ? null : String(j.p),
    idempotencyKey: String(j.k),
    attempt: 1,
  } as Job
}

let prompts: string[] = []
const handler = instructionHandler({
  db,
  router: {
    complete: async (request: { messages?: { content?: unknown }[] }) => {
      for (const m of request.messages ?? []) prompts.push(String(m.content ?? ''))
      return { content: 'Here is what happened.', model: 'isolated/stand-in' }
    },
  } as never,
})
const brief = async (where: { cols: string; vals: string }, key: string, said: string) => {
  prompts = []
  await handler.handle(await job(where, key, said), db).catch((e: unknown) => {
    console.log(`  (handler: ${String(e).slice(0, 160)})`)
  })
  return (
    prompts.find(
      (p) =>
        p.startsWith('What the team has done') || p.startsWith("The office's Activity history"),
    ) ?? ''
  )
}

// 1. In the project, naming it.
const here = await brief(sp, 'a', `What happened on ${RIVER} this week?`)
check(
  'the project question carries the Activity brief',
  here !== '',
  `${String(prompts.length)} prompt parts`,
)
check('narrowed to the project', here.includes(`on the project "${RIVER}"`), here.slice(0, 160))
check("with that project's event", here.includes('ZZ425-HERE'), here.slice(0, 400))
check(
  "and none of the other project's, the office-wide one or the eleven-day-old one",
  !here.includes('ZZ425-OTHERPROJECT') &&
    !here.includes('ZZ425-OFFICEWIDE') &&
    !here.includes('ZZ425-OLD'),
)
const foreignSeen = String(
  (
    await one(
      `select app.activity_read(p_office => ${lit(other)}::uuid, p_since => app.now_utc() - interval '7 days')::text as v`,
    )
  ).v,
)
check(
  "never another office's (which its own office's read does show: the witness)",
  !here.includes('ZZ425-FOREIGN') && foreignSeen.includes('ZZ425-FOREIGN'),
)
check("never a suite's message", !/Telegram/.test(here), here.slice(0, 400))

// 2. Outside any project: the whole office.
const wide = await brief(scopeOf('real'), 'b', 'What has the team been doing?')
check(
  'outside a project the brief is office-wide',
  wide.includes('across the office'),
  wide.slice(0, 160),
)
check(
  "with all three of this office's recent events",
  wide.includes('ZZ425-HERE') &&
    wide.includes('ZZ425-OTHERPROJECT') &&
    wide.includes('ZZ425-OFFICEWIDE'),
  wide.slice(0, 600),
)
check(
  "and still not the old one, another office's or a suite's",
  !wide.includes('ZZ425-OLD') && !wide.includes('ZZ425-FOREIGN') && !/Telegram/.test(wide),
)

// 3. Control: another kind of question.
const lease = await brief(sp, 'c', 'What is the break clause in the lease?')
check(
  'control: a question about something else carries no brief',
  lease === '' && prompts.length > 0,
  lease.slice(0, 120),
)

// 4. Control: the ledger off.
await ledger(false)
const off = await brief(sp, 'd', `What happened on ${RIVER} this week?`)
check(
  'control: with the ledger off, no brief (the turn is answered as before)',
  off === '' && prompts.length > 0,
  off.slice(0, 120),
)

console.log(`\n${String(pass)} passed, ${String(fail)} failed`)
process.exit(fail === 0 ? 0 : 1)
