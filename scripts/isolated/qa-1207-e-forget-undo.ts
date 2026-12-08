/**
 * QA F45, F47 and F49 (handoff of 7 December 2026) on a replica, through the real instruction handler.
 *
 * F45: "I prefer morning meetings." then "Forget that." was answered by the stop reader. It must forget the preference
 * (declining the offer that was made of it) and say so, and must not run the stop.
 * F47 / F49: "Undo the last thing you did." and "Take it back." right after the team made a to-do must take that to-do
 * back, in code, and leave everything older alone. A to-do the person changed since is left and said so; a chat with
 * nothing to undo says that. The stand-in model would claim otherwise, so any pass is the code's.
 *
 * Usage: tsx scripts/isolated/qa-1207-e-forget-undo.ts <db>
 */
import { instructionHandler } from '../../src/handlers/instruction.ts'
import type { Job } from '../../src/jobs/worker.ts'
import { lit, officeSql, scopeOfProject } from './fixtures-jobs.ts'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'forget-undo')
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
    values (${lit(`fu-${run}`)}, ${lit(`Riverside cafe ${run}`)}, 'archived', ${lit(office)}::uuid)
    returning project_id::text as id`)
  ).id,
)
const s = scopeOfProject(pid)

let n = 0
const turn = async (thread: string, said: string, ago = '0 seconds'): Promise<Job> => {
  n += 1
  const cmd =
    await one(`insert into public.inbound_commands (${s.cols}, origin_channel, origin_ref, actor, instruction, dedupe_key, subject, received_at)
    values (${s.vals}, 'teamhq', ${lit(`${thread}${run}:${String(n)}`)}, 'grant', ${lit(said)}, ${lit(`teamhq:fu:${run}.${String(n)}`)}, 'grant',
            app.now_utc() - interval ${lit(ago)})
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
const FALSE =
  'Undoing my last reply that asked for clarification. No task was created or changed. Nothing was still running.'
const handler = instructionHandler({
  db,
  router: { complete: async () => ({ content: FALSE, model: 'isolated/stand-in' }) } as never,
})
const replyOf = async (j: Job): Promise<string> => {
  const out = await handler.handle(j, db).catch((e: unknown) => ({ body: { error: String(e) } }))
  const body = (out as { body?: unknown }).body as Record<string, unknown> | undefined
  const text = String(body?.text ?? body?.answer ?? JSON.stringify(body ?? {}))
  // A plain-text body comes back as a JSON string; read it as the person would.
  return text.startsWith('"') ? String(JSON.parse(text)) : text
}
const taskBy = async (job: Job, title: string) =>
  String(
    (
      await one(`insert into public.tasks (title, added_by, job_id, office_id, project_id)
      values (${lit(title)}, 'grant', ${lit(job.jobId)}::uuid, ${lit(office)}::uuid, ${lit(pid)}::uuid)
      returning task_id::text as id`)
    ).id,
  )
const exists = async (id: string) =>
  Number(
    (await one(`select count(*)::int as c from public.tasks where task_id = ${lit(id)}::uuid`)).c,
  ) === 1

// ---- F45 ---------------------------------------------------------------------------------------------------------
const prefers = `I prefer morning meetings ${run}.`
const offeredReply = await replyOf(await turn('f45', prefers, '30 seconds'))
check(
  'F45 "I prefer ..." is answered in code with the offer, never left to the model (which invented a time live)',
  offeredReply.startsWith('I have not changed anything, but I could make that a standing rule'),
  offeredReply,
)
const offer = await one(
  `select suggestion_id::text as suggestion_id from public.suggestions
    where office_id = ${lit(office)}::uuid and kind = 'standing_rule' and state = 'open' and body = ${lit(prefers)}`,
)
const offered = { suggestion_id: offer?.suggestion_id as string | undefined }
check(
  'F45 setup: the preference was offered in Requests',
  typeof offered.suggestion_id === 'string',
  JSON.stringify(offer ?? null),
)
const forgot = await replyOf(await turn('f45', 'Forget that.'))
check(
  'F45 "Forget that." confirms what was forgotten',
  forgot.startsWith(`Forgotten: you prefer morning meetings ${run}.`),
  forgot,
)
check(
  'F45 and is not answered by the stop reader',
  !/still running|nothing to stop/i.test(forgot),
  forgot,
)
const state = await one(
  `select state from public.suggestions where suggestion_id = ${lit(String(offered.suggestion_id))}::uuid`,
)
check(
  'F45 the offer of it is declined, not left in Requests',
  state.state === 'dismissed',
  String(state.state),
)

// ---- F47 ---------------------------------------------------------------------------------------------------------
const older = await taskBy(
  await turn('f47', 'Add order the coffee beans', '2 days'),
  `Order the coffee beans ${run}`,
)
const made = await turn('f47', 'Add a to-do to book a delivery van for the launch', '40 seconds')
const van = await taskBy(made, `Book a delivery van for the launch ${run}`)
const undone = await replyOf(await turn('f47', 'Undo the last thing you did.'))
check(
  'F47 the reply says the to-do was taken back',
  undone.startsWith('Undone: I took back the to-do “Book a delivery van'),
  undone,
)
check('F47 the to-do is gone', !(await exists(van)))
check('F47 a to-do from an older turn (two days ago) is left alone', await exists(older))
check(
  'F47 the false model sentence never reaches the person',
  !undone.includes('clarification'),
  undone,
)

// ---- F49 ---------------------------------------------------------------------------------------------------------
const studio = await taskBy(
  await turn('f49', 'Add three tasks: book studio', '30 seconds'),
  `three tasks: book studio ${run}`,
)
const back = await replyOf(await turn('f49', 'Take it back.'))
check(
  'F49 "Take it back." takes back the team’s own to-do',
  back.startsWith('Undone:') && !(await exists(studio)),
  back,
)
check(
  'F49 and is not refused as destructive',
  !/destructive|not allowed|isn't allowed/i.test(back),
  back,
)

const edited = await turn('f49b', 'Add chase the caterers', '3 minutes')
const caterers = await taskBy(edited, `Chase the caterers ${run}`)
await db.execute(
  `update public.tasks set created_at = app.now_utc() - interval '3 minutes' where task_id = ${lit(caterers)}::uuid`,
)
await db.execute(
  `update public.tasks set detail = 'call before noon' where task_id = ${lit(caterers)}::uuid`,
)
const kept = await replyOf(await turn('f49b', 'Undo that'))
check(
  'F49 a to-do the person changed since is left and said so',
  kept.startsWith('I did not undo it') && (await exists(caterers)),
  kept,
)

// ---- group C: ask before acting on a thing nobody named -----------------------------------------------------------
const tasksBefore = Number(
  (await one(`select count(*)::int as c from public.tasks where project_id = ${lit(pid)}::uuid`)).c,
)
const usual = await replyOf(await turn('gc1', 'Add the usual.'))
check(
  'group C R27 "Add the usual." is asked about, not filed as a to-do called "the usual"',
  usual.startsWith('Which to-dos do you mean by “the usual”?') &&
    Number(
      (
        await one(
          `select count(*)::int as c from public.tasks where project_id = ${lit(pid)}::uuid`,
        )
      ).c,
    ) === tasksBefore,
  usual,
)
const moveIt = await replyOf(await turn('gc2', 'Move it to the 14th.'))
check(
  'group C R26 "Move it to the 14th." with nothing named before asks which (the to-do editor’s own question), and changes no to-do',
  /which (?:one|task) you mean|which one do you mean/i.test(moveIt) &&
    Number(
      (
        await one(
          `select count(*)::int as c from public.tasks where project_id = ${lit(pid)}::uuid and due_on is not null`,
        )
      ).c,
    ) === 0,
  moveIt,
)
const tellThem = await replyOf(await turn('gc3', 'Tell them no.'))
check(
  'group C R30 "Tell them no." asks who, and the stand-in model’s words never reach the person',
  tellThem.startsWith('Who do you mean by “them”?') && !tellThem.includes('clarification'),
  tellThem,
)

// ---- control -----------------------------------------------------------------------------------------------------
const none = await replyOf(await turn('f47none', 'Undo the last thing you did.'))
check(
  'control: a chat that changed nothing says so',
  none.startsWith('I have not changed anything in this chat'),
  none,
)

console.log(`\n${String(pass)} passed, ${String(fail)} failed`)
process.exit(fail === 0 ? 0 : 1)
