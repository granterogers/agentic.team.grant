/**
 * QA F59 (handoff of 7 December 2026), through the real instruction handler on a replica, with no model (the router is
 * a stand-in that knows nothing), so only the deterministic readers can act.
 *
 * "The deadline for booking the venue is now the 10th" was answered "Deadline updated to Thursday 10 December" over a
 * row still due on the 17th. Here the same sentence must move the named to-do to the 10th, and the reply must say so
 * in words. Controls: a name that fits no to-do, and a name that fits two, change nothing and say why.
 *
 * Usage: tsx scripts/isolated/qa-1207-f59-deadline.ts <db>
 */
import { whenFor } from '../../src/agents/mine.ts'
import { instructionHandler } from '../../src/handlers/instruction.ts'
import type { Job } from '../../src/jobs/worker.ts'
import { scopeOf } from './fixtures-jobs.ts'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'f59deadline')
const run = Date.now().toString(36).slice(-5)
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string) => (await db.execute(sql)).rows[0] as Record<string, unknown>
let pass = 0
let fail = 0
const check = (what: string, ok: boolean, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === '' ? '' : ` - ${detail}`}`)
}
const handler = instructionHandler({
  db,
  router: { complete: async () => ({ content: '{}', model: 'isolated/stand-in' }) } as never,
})

let seq = 0
const turn = async (said: string): Promise<{ job: Job; reply: string }> => {
  seq += 1
  const cmd = await one(`insert into public.inbound_commands
    (${scopeOf('real').cols}, origin_channel, origin_ref, actor, instruction, dedupe_key, subject)
    values (${scopeOf('real').vals}, 'teamhq', ${lit(`f59${run}:${String(seq)}`)}, 'grant', ${lit(said)},
            ${lit(`teamhq:deadline:${run}.${String(seq)}`)}, 'grant') returning command_id::text as id`)
  const enq = await one(`select app.enqueue_inbound(${lit(String(cmd.id))}::uuid) as v`)
  const v = (typeof enq.v === 'string' ? JSON.parse(enq.v) : enq.v) as { job_id: string }
  const j =
    await one(`select job_id::text as id, kind, correlation_id::text as c, project_id::text as p,
    idempotency_key as k from public.jobs where job_id = ${lit(v.job_id)}::uuid`)
  const job = {
    jobId: String(j.id),
    kind: String(j.kind),
    correlationId: String(j.c),
    projectId: j.p === null ? null : String(j.p),
    idempotencyKey: String(j.k),
    attempt: 1,
  } as Job
  const out = await handler.handle(job, db).catch((e: unknown) => ({ body: { error: String(e) } }))
  const body = (out as { body?: unknown }).body as Record<string, unknown> | undefined
  const reply = String(body?.text ?? body?.answer ?? JSON.stringify(body ?? {}))
  return { job, reply }
}
const dueOf = async (like: string) =>
  (
    await db.execute(`select title, due_on::text as due from public.tasks
     where title ilike ${lit(`%${like}%`)} and state not in ('done', 'cancelled') order by created_at`)
  ).rows as { title: string; due: string | null }[]

/* --- setup: two to-dos, made the way a person makes them ------------------ */
const made = await turn(`Remind me to book the venue ${run} next Thursday`)
const tz = String(
  (await one(`select app.office_timezone(app.job_office(${lit(made.job.jobId)}::uuid)) as tz`)).tz,
)
await turn(`Remind me to book the van ${run} next Thursday`)
const before = await dueOf(`venue ${run}`)
check(
  'setup: the venue to-do exists with a date',
  before.length === 1 && before[0]?.due !== null,
  JSON.stringify(before),
)
const first = String(before[0]?.due ?? '')

/* --- F59: the QA sentence moves the named to-do ---------------------------- */
const want = whenFor('on the 10th', new Date(), tz)
const moved = await turn(`The deadline for booking the venue ${run} is now the 10th.`)
const after = await dueOf(`venue ${run}`)
check(
  'F59 the named to-do is now due on the 10th',
  after[0]?.due === want,
  `${first} -> ${String(after[0]?.due)}, want ${String(want)}`,
)
check('F59 the van to-do is untouched', (await dueOf(`van ${run}`))[0]?.due === first)
check('F59 the reply says it changed', /\bChanged —/.test(moved.reply), moved.reply.slice(0, 200))
check(
  'F59 the reply names the day in words, not as numbers',
  !/\d{4}-\d{2}-\d{2}|\b\d{1,2}\/\d{1,2}\b/.test(moved.reply) &&
    /\b(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day\b/.test(moved.reply),
  moved.reply.slice(0, 200),
)

/* --- controls: a name that fits nothing, a name that fits two ---------------- */
const none = await turn(`The deadline for booking the marquee ${run} is now the 12th.`)
check(
  'control: a name that fits no to-do changes nothing',
  (await dueOf(`venue ${run}`))[0]?.due === want,
)
check(
  'control: and says it could not find it',
  /could not find/i.test(none.reply) && !/\bChanged —/.test(none.reply),
  none.reply.slice(0, 200),
)
const two = await turn(`The deadline for booking the ${run} one is now the 12th.`)
const both = [...(await dueOf(`venue ${run}`)), ...(await dueOf(`van ${run}`))]
check(
  'control: a name that fits two changes neither',
  both.every((t) => t.due !== whenFor('on the 12th', new Date(), tz)),
  JSON.stringify(both),
)
check(
  'control: and does not claim a change',
  !/\bChanged —/.test(two.reply),
  two.reply.slice(0, 200),
)

console.log(`\n${String(pass)} passed, ${String(fail)} failed`)
process.exit(fail === 0 ? 0 : 1)
