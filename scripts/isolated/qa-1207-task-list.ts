/**
 * QA F13, F26, F64, R73, F56 (handoff of 7 December 2026), through the real instruction handler on a replica, with no
 * model (the router is a stand-in that knows nothing), so only the deterministic readers can act.
 *
 * Each sentence QA sent must file one to-do per item, in the project the turn was asked in, with each item's own date
 * and no filler in any title; and the reply must name every title. A single-task sentence still files one.
 *
 * Usage: tsx scripts/isolated/qa-1207-task-list.ts <db>
 */
import { instructionHandler } from '../../src/handlers/instruction.ts'
import type { Job } from '../../src/jobs/worker.ts'
import { scopeOf } from './fixtures-jobs.ts'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'tasklist')
const run = Date.now().toString(36)
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string) => (await db.execute(sql)).rows[0] as Record<string, unknown>
const rows = async (sql: string) => (await db.execute(sql)).rows as Record<string, unknown>[]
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
    values (${scopeOf('real').vals}, 'teamhq', ${lit(`tl${run}:${String(seq)}`)}, 'grant', ${lit(said)},
            ${lit(`teamhq:tasklist:${run}.${String(seq)}`)}, 'grant') returning command_id::text as id`)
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
const tasksOf = async (job: Job) =>
  rows(`select title, due_on::text as due, project_id::text as project from public.tasks
         where job_id = ${lit(job.jobId)}::uuid order by created_at, title`)

const cases: { what: string; said: string; titles: string[]; dated?: Record<string, string> }[] = [
  {
    what: 'F13 twelve items after a preamble',
    said: "This is a QA test project: fictional data only, please don't learn anything about me from it. Add these 12 to-dos here: book venue; pay deposit by the 28th; hire 2 baristas; order cups; health permit; signage; menu draft; menu final; POS test; insurance; staff rota; opening-day checklist.",
    titles: [
      'Book venue',
      'Pay deposit',
      'Hire 2 baristas',
      'Order cups',
      'Health permit',
      'Signage',
      'Menu draft',
      'Menu final',
      'POS test',
      'Insurance',
      'Staff rota',
      'Opening-day checklist',
    ],
    dated: { 'Pay deposit': '-28' },
  },
  {
    what: 'F26 three separate to-dos',
    said: 'Retest on the new build: please add these as three separate to-dos: Order the coffee beans; Book a cleaner; Print the price list.',
    titles: ['Order the coffee beans', 'Book a cleaner', 'Print the price list'],
  },
  {
    what: 'F64 the v0.192 retest',
    said: 'Retest on v0.192: please add these as three separate to-dos: Buy a cash float; Print loyalty cards; Test the card reader.',
    titles: ['Buy a cash float', 'Print loyalty cards', 'Test the card reader'],
  },
  {
    what: 'R73 three tasks with commas',
    said: 'Add three tasks: book studio, send guest questions and edit trailer.',
    titles: ['Book studio', 'Send guest questions', 'Edit trailer'],
  },
  {
    what: 'F56 these notes after a colon',
    said: 'Turn these notes into action items: venue needs deposit, Sam to recruit 2 baristas, signs due 20th.',
    titles: ['Venue needs deposit', 'Sam to recruit 2 baristas', 'Signs'],
    dated: { Signs: '-20' },
  },
]

for (const c of cases) {
  const { job, reply } = await turn(c.said)
  const got = await tasksOf(job)
  const titles = got.map((t) => String(t.title))
  const want = [...c.titles].sort()
  check(
    `${c.what}: one to-do per item`,
    got.length === c.titles.length,
    `${got.length} filed: ${titles.join(' | ')}`,
  )
  check(
    `${c.what}: each with its own title`,
    JSON.stringify([...titles].sort()) === JSON.stringify(want),
    titles.join(' | '),
  )
  check(
    `${c.what}: no filler in any title`,
    !titles.some((t) => /to-?dos?\b|tasks?\b|action items|these|here:/i.test(t)),
    titles.join(' | '),
  )
  check(
    `${c.what}: all in the project the turn was asked in`,
    got.every((t) => t.project === job.projectId),
  )
  for (const [title, ending] of Object.entries(c.dated ?? {})) {
    const row = got.find((t) => t.title === title)
    check(
      `${c.what}: "${title}" carries its own date`,
      String(row?.due ?? '').endsWith(ending),
      String(row?.due),
    )
  }
  const undated = got.filter((t) => !((t.title as string) in (c.dated ?? {})))
  check(
    `${c.what}: no other item borrowed a date`,
    undated.every((t) => t.due === null),
  )
  check(
    `${c.what}: the reply names every title`,
    c.titles.every((t) => reply.includes(t)) && !/^Added it:/.test(reply),
    reply.slice(0, 200).replace(/\n/g, ' / '),
  )
}

// Control: a single task is still one task, and is not read as a list.
{
  const { job, reply } = await turn('Add a task to ring the plumber')
  const got = await tasksOf(job)
  check(
    'a single task is still one task',
    got.length === 1,
    `${got.length}: ${got.map((t) => t.title).join(' | ')} / ${reply.slice(0, 80)}`,
  )
}

/*
  R75: "Send the progress summary every first of the month" filed the whole sentence as a one-off. It is a repeat of one
  month from the 1st: the title loses the phrase, the row repeats every month, and ticking it off makes the 1st of the
  month after (the SQL trigger adds the interval on the calendar).
*/
const repeating = async (marker: string) =>
  rows(`select task_id::text as id, title, due_on::text as due, repeat_every::text as every,
      to_char(remind_at at time zone app.office_timezone(office_id), 'DD HH24:MI') as at
     from public.tasks where title ilike ${lit(`%${marker}%`)} and state <> 'done' order by due_on nulls first`)
{
  // A reminder series: no due date, a reminder at nine on the 1st, repeating every month.
  const marker = `progress summary ${run}`
  const { reply } = await turn(`Remind me to send the ${marker} every first of the month`)
  const got = await repeating(marker)
  const t = got[0]
  check(
    'R75 one reminder, titled without the repeat',
    got.length === 1 && t?.title === `Send the ${marker}`,
    `${got.length}: ${got.map((x) => x.title).join(' | ')} / ${reply.slice(0, 120)}`,
  )
  check('R75 it repeats every month', t?.every === '1 mon', String(t?.every))
  check('R75 its reminder is at nine on the 1st', t?.at === '01 09:00', String(t?.at))
  check('R75 the reply says it repeats', /every month on the 1st/i.test(reply), reply.slice(0, 160))
}
{
  // A repeating commitment: due on the 15th; ticking it off makes the 15th of the month after.
  const marker = `rent run ${run}`
  const { reply } = await turn(`I need to do the ${marker} on the 15th of every month`)
  const got = await repeating(marker)
  const t = got[0]
  const due = String(t?.due ?? '')
  check(
    'R75 a repeating to-do due on the 15th',
    got.length === 1 && t?.every === '1 mon' && /-15$/.test(due),
    `${got.map((x) => `${x.title} ${x.due} ${x.every}`).join(' | ')} / ${reply.slice(0, 120)}`,
  )
  if (t !== undefined && /-15$/.test(due)) {
    await db.execute(
      `update public.tasks set state = 'done' where task_id = ${lit(String(t.id))}::uuid`,
    )
    const next = await repeating(marker)
    const want = new Date(`${due}T00:00:00Z`)
    want.setUTCMonth(want.getUTCMonth() + 1)
    check(
      'R75 ticking it off makes the 15th of the next month',
      next.length === 1 && next[0]?.due === want.toISOString().slice(0, 10),
      next.map((x) => x.due).join(', '),
    )
  }
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
