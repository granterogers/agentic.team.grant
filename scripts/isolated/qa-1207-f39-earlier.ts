/**
 * QA F39 (handoff of 7 December 2026) on a replica, through the real instruction handler.
 *
 * "What did I tell you about email approvals today?" was answered "I have no record of what you told me about email
 * approvals today", with "No, draft only. Don't send anything." six messages up the same project chat. With a stand-in
 * model that says exactly that, the reply that reaches the person must quote the earlier turn, with its time, from the
 * chat's own record (migration 1153 and `said-earlier.ts`). Control: the same question in a thread where nothing was said
 * earlier never invents a quote.
 *
 * Usage: tsx scripts/isolated/qa-1207-f39-earlier.ts <db>
 */
import { instructionHandler } from '../../src/handlers/instruction.ts'
import type { Job } from '../../src/jobs/worker.ts'
import { lit, officeSql, scopeOfProject } from './fixtures-jobs.ts'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'earlier')
const run = Date.now().toString(36).slice(-5)
const one = async (sql: string) => (await db.execute(sql)).rows[0] as Record<string, unknown>
let pass = 0
let fail = 0
const check = (what: string, ok: boolean, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === '' ? '' : ` - ${detail}`}`)
}
const office = String((await one(`select ${officeSql('real')}::text as o`)).o)
const pid = String(
  (
    await one(`insert into public.projects (slug, name, status, office_id)
    values (${lit(`earlier-${run}`)}, ${lit(`Bakery bid ${run}`)}, 'archived', ${lit(office)}::uuid)
    returning project_id::text as id`)
  ).id,
)
const s = scopeOfProject(pid)
const EARLIER = "No, draft only. Don't send anything."

// Earlier today in this thread: twenty minutes ago, or just after the office's midnight if the day is younger than that.
await db.execute(`insert into public.inbound_commands (${s.cols}, origin_channel, origin_ref, actor, instruction, dedupe_key, subject, received_at)
  values (${s.vals}, 'teamhq', ${lit(`e39${run}:a`)}, 'grant', ${lit(EARLIER)}, ${lit(`teamhq:earlier:${run}.a`)}, 'grant',
    greatest(app.now_utc() - interval '20 minutes',
             (date_trunc('day', app.now_utc() at time zone coalesce(app.office_timezone(${lit(office)}::uuid), 'UTC'))
                at time zone coalesce(app.office_timezone(${lit(office)}::uuid), 'UTC')) + interval '1 second'))`)

const job = async (thread: string, key: string, said: string): Promise<Job> => {
  const cmd =
    await one(`insert into public.inbound_commands (${s.cols}, origin_channel, origin_ref, actor, instruction, dedupe_key, subject)
    values (${s.vals}, 'teamhq', ${lit(`${thread}:${key}`)}, 'grant', ${lit(said)}, ${lit(`teamhq:earlier:${run}.${key}`)}, 'grant')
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

const FALSE = 'I have no record of what you told me about email approvals today.'
const handler = instructionHandler({
  db,
  router: { complete: async () => ({ content: FALSE, model: 'isolated/stand-in' }) } as never,
})
const replyOf = async (j: Job): Promise<string> => {
  const out = await handler.handle(j, db).catch((e: unknown) => ({ body: { error: String(e) } }))
  const body = (out as { body?: unknown }).body as Record<string, unknown> | undefined
  return String(body?.text ?? body?.answer ?? JSON.stringify(body ?? {}))
}

const asked = 'What did I tell you about email approvals today?'
const said = await replyOf(await job(`e39${run}`, 'b', asked))
check(
  'F39 the reply quotes what was said earlier in this chat',
  said.includes(EARLIER.replace("'", "'")) || said.includes("No, draft only. Don't send anything."),
  said.slice(0, 300),
)
check('F39 with its local time', /\d{2}:\d{2}: \\?"No, draft only/.test(said), said.slice(0, 300))
check(
  'F39 once, not once per place it was read from',
  said.split('No, draft only').length === 2,
  said.slice(0, 300),
)
check(
  'F39 a question about what was said is not a request to send (no "Shall I send it?")',
  !/Shall I send it\?/.test(said),
  said.slice(-120),
)
check('F39 and the false "no record" sentence is gone', !said.includes(FALSE), said.slice(0, 300))
check('F39 it says where the answer came from', /from this chat's own record/.test(said))

const control = await replyOf(await job(`c39${run}`, 'c', asked))
check(
  'control: a thread with nothing said earlier never invents a quote',
  !control.includes('draft only'),
  control.slice(0, 300),
)

console.log(`\n${String(pass)} passed, ${String(fail)} failed`)
process.exit(fail === 0 ? 0 : 1)
