/**
 * QA F66, F33, F52 (handoff of 7 December 2026) on a replica: the project brief the team reads holds the Schedule, the
 * contacts with their email and phone, and each task's Card Table column, with the same filters as the page.
 *
 * Then through the real instruction handler, with a stand-in model that answers every call with the two false sentences
 * QA saw ("no record of a ... schedule", "no email on record"): the reply that reaches the person must carry what the
 * store holds instead. Control: the same stand-in on a project with an empty Schedule and no email leaves the reply alone.
 *
 * Usage: tsx scripts/isolated/qa-1207-modules.ts <db>
 */
import { projectWorkSpine, readProjectWork } from '../../src/agents/project-work.ts'
import { instructionHandler } from '../../src/handlers/instruction.ts'
import type { Job } from '../../src/jobs/worker.ts'
import { lit, officeSql, scopeOfProject } from './fixtures-jobs.ts'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'modules')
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
const project = async (name: string): Promise<string> =>
  String(
    (
      await one(`insert into public.projects (slug, name, status, office_id)
      values (${lit(`modules-${run}-${name.toLowerCase().replace(/\W+/g, '-')}`)}, ${lit(name)}, 'archived', ${lit(office)}::uuid)
      returning project_id::text as id`)
    ).id,
  )
const full = await project(`Podcast ${run}`)
const bare = await project(`Bare ${run}`)

const ev = (pid: string, title: string, at: string, extra = '') =>
  db.execute(`insert into public.project_events (office_id, project_id, title, starts_at, ends_at, origin_channel, created_by${extra === '' ? '' : ', deleted_at'})
    values (${lit(office)}::uuid, ${lit(pid)}::uuid, ${lit(title)}, ${at}, ${at} + interval '1 hour', 'teamhq', 'grant'${extra === '' ? '' : `, ${extra}`})`)
await ev(full, 'Record ep 4 with guest', `app.now_utc() + interval '7 days'`)
await ev(full, 'Record ep 5', `app.now_utc() + interval '9 days'`)
await ev(full, 'Old kickoff', `app.now_utc() - interval '10 days'`)
await ev(full, 'Cancelled session', `app.now_utc() + interval '3 days'`, 'app.now_utc()')
const ct = (pid: string, name: string, email: string, archived = false) =>
  db.execute(`insert into public.contacts (project_id, name, role, email${archived ? ', archived_at' : ''})
    values (${lit(pid)}::uuid, ${lit(name)}, 'Producer', ${lit(email)}${archived ? ', app.now_utc()' : ''})`)
await ct(full, 'Dana Fields', 'dana@example.com')
await ct(full, 'Old Contact', 'old@example.com', true)
await ct(full, 'fixture-ghost', 'ghost@example.com')
await ct(bare, 'Dana Fields', '')
await db.execute(`insert into public.tasks (office_id, project_id, title, state, assigned_to_human)
  values (${lit(office)}::uuid, ${lit(full)}::uuid, 'Edit episode 3', 'doing', true)`)

/* --- the read ------------------------------------------------------------- */
const raw = (
  await one(`select app.project_context_brief(${lit(office)}::uuid, ${lit(full)}::uuid) as c`)
).c
const c = (typeof raw === 'string' ? JSON.parse(raw) : raw) as {
  events: { total: number; items: { title: string; time: string | null }[] }
  contacts: { total: number; items: { name: string; email: string | null }[] }
}
const evTitles = c.events.items.map((e) => e.title)
check(
  'F66 the brief holds the two upcoming events',
  c.events.total === 2 && evTitles.join('|') === 'Record ep 4 with guest|Record ep 5',
  JSON.stringify(c.events),
)
check(
  'F66 a deleted event and one long past are left out, as on the page',
  !evTitles.includes('Old kickoff') && !evTitles.includes('Cancelled session'),
)
check(
  'F66 each event has its local time',
  c.events.items.every((e) => /^\d{2}:\d{2}$/.test(String(e.time))),
)
check(
  'F33 the brief holds the contact with its email',
  c.contacts.total === 1 && c.contacts.items[0]?.email === 'dana@example.com',
  JSON.stringify(c.contacts),
)
check(
  'F33 archived and fixture contacts are left out',
  !c.contacts.items.some((x) => x.name === 'Old Contact' || x.name.startsWith('fixture-')),
)

/* --- the brief the model is given ------------------------------------------ */
const job = async (pid: string, said: string): Promise<Job> => {
  const s = scopeOfProject(pid)
  const cmd =
    await one(`insert into public.inbound_commands (${s.cols}, origin_channel, origin_ref, actor, instruction, dedupe_key, subject)
    values (${s.vals}, 'teamhq', ${lit(`mod${run}:${pid.slice(0, 6)}`)}, 'grant', ${lit(said)}, ${lit(`teamhq:modules:${run}.${pid.slice(0, 8)}`)}, 'grant')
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
const asked = 'What is the recording schedule, and how do I reach Dana?'
const fullJob = await job(full, asked)
const briefs = await readProjectWork(db, fullJob.jobId, full, asked, lit)
const spine = projectWorkSpine(briefs)
check(
  'F66 the prompt lists the Schedule',
  /The Schedule of "Podcast/.test(spine) && spine.includes('Record ep 4 with guest'),
  spine.slice(0, 400),
)
check(
  'F33 the prompt lists Dana with her email',
  spine.includes('Dana Fields (Producer): email dana@example.com'),
)
check(
  'F52 the prompt names the task’s Card Table column',
  /Edit episode 3 \(in progress[;)]/.test(spine) && spine.includes('its column on the Card Table'),
  (spine.match(/.*Edit episode 3.*/) ?? [''])[0],
)

/* --- the reply, with a model that says the two false things ---------------- */
const FALSE =
  'I have no record of a detailed recording schedule for this season. Dana is the producer, but there is no email on record for her.'
const handler = instructionHandler({
  db,
  router: { complete: async () => ({ content: FALSE, model: 'isolated/stand-in' }) } as never,
})
const replyOf = async (j: Job): Promise<string> => {
  const out = await handler.handle(j, db).catch((e: unknown) => ({ body: { error: String(e) } }))
  const body = (out as { body?: unknown }).body as Record<string, unknown> | undefined
  return String(body?.text ?? body?.answer ?? JSON.stringify(body ?? {}))
}
const said = await replyOf(fullJob)
check(
  'F66 the reply carries the Schedule instead of "no record"',
  said.includes('Record ep 4 with guest') &&
    !/no record of a detailed recording schedule/.test(said),
  said.slice(0, 300),
)
check(
  'F33 the reply carries Dana’s email instead of "no email on record"',
  said.includes('dana@example.com') && !/no email on record/.test(said),
  said.slice(0, 300),
)
const control = await replyOf(await job(bare, asked))
check(
  'control: an empty Schedule and an empty email leave the false-looking sentences alone',
  /no record of a detailed recording schedule/.test(control) && /no email on record/.test(control),
  control.slice(0, 300),
)

console.log(`\n${String(pass)} passed, ${String(fail)} failed`)
process.exit(fail === 0 ? 0 : 1)
