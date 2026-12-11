/**
 * The live test of 11 December 2026, bug 5, through the REAL instruction handler and the REAL plan executor on a replica.
 *
 *   npx tsx scripts/isolated/live-1211-notebook-plan.ts <replica-db>
 *
 * "Create a NotebookLM notebook for this project from the briefing and generate a briefing doc / audio-free report in
 * it, then bring the result back here." The say-back left the notebook out (and read "audio-free" as audio), and it asked
 * for a go-ahead although the project's dial was set to act. Proved here:
 *
 *   A. Dial `act`, his own turn: no question is asked; one `office.execute_plan` starts with the plan, and the reply says
 *      what is being done, notebook first, and that generating still waits for his yes.
 *      CONTROL: the same sentence with the dial at its default (`suggest`) is held for a go-ahead, as before.
 *   B. The executor, started by the dial: makes the notebook and attaches it as the project's home notebook, puts the
 *      briefing in (`notebook.push_document`), and queues the report (`notebook.generate`, which asks before it makes
 *      anything, 0083). No audio is queued.
 *   C. The executor refuses a `by_dial` claim the database does not back: a plan job under a turn that is not a person's,
 *      and one in a project whose dial is not `act`. Nothing is started by either.
 *   D. When the notebook cannot be made (NotebookLM not connected), the plan stops there and says so: no generation is
 *      queued into a notebook that does not exist.
 *
 * The only stand-ins are the model (never reached on these paths) and NotebookLM (a maker that records what it was
 * asked). Replica only; the guard refuses anything else.
 */

import { instructionHandler } from '../../src/handlers/instruction.ts'
import { planHandler } from '../../src/handlers/plan.ts'
import type { Job } from '../../src/jobs/worker.ts'
import type { NotebookMaker } from '../../src/notebook/make-for-project.ts'
import type { ProviderRouter } from '../../src/providers/router.ts'
import { isolated } from './guard.ts'
import { CHAT, realTelegramKey, registerBot } from './real-telegram.ts'

const db = await isolated(process.argv[2] ?? 'post')
let pass = 0
let fail = 0
const check = (what: string, ok: boolean, detail = ''): void => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === '' ? '' : ` - ${detail}`}`)
}
const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string) => (await db.execute(sql)).rows[0] as Record<string, unknown>
const tag = Date.now().toString(36)
const SENTENCE =
  'Create a NotebookLM notebook for this project from the briefing and generate a briefing doc / audio-free report in it, then bring the result back here.'

const stub = {
  complete: async () => ({ content: 'NONE', model: 'live1211/stub' }),
}
const handler = instructionHandler({ db, router: stub as unknown as ProviderRouter })
const asked: string[] = []
const maker = async (): Promise<NotebookMaker> => ({
  notebooks: async () => [],
  createNotebook: async (title: string) => {
    asked.push(title)
    return { id: `nb-${tag}-${String(asked.length)}`, title }
  },
})
const plans = planHandler(db, { notebookMaker: maker })
const unconnected = planHandler(db, { notebookMaker: async () => null })

await registerBot(db)
const office = String((await one(`select app.operator_office()::text as o`)).o)
/** A project with an upload attachment (0067) and no notebook, holding a briefing document, at the given dial. */
const newProject = async (name: string, dial: string | null): Promise<string> => {
  const id = String(
    (
      await one(`with p as (insert into public.projects (slug, name, status, office_id)
          values (${lit(`live1211nb-${tag}-${name.toLowerCase()}`)}, ${lit(`${name} ${tag}`)}, 'active', ${lit(office)}::uuid)
          returning project_id)
        insert into public.project_attachments (project_id, connector, external_ref, display_name, role)
        select project_id, 'upload', ${lit(`live1211nb-${tag}-${name}`)}, ${lit(name)}, 'source' from p
        returning project_id::text as id`)
    ).id,
  )
  const text = `Project briefing ${tag}: home battery storage for solar, prices, products and payback.`
  await db.execute(`
    insert into public.documents (office_id, project_id, title, connector, external_ref, content, content_chars,
                                  content_fingerprint, fetched_at, added_by)
    values (${lit(office)}::uuid, ${lit(id)}::uuid, ${lit(`Project briefing ${tag}`)}, 'upload', ${lit(`brief-${tag}-${id}`)},
            ${lit(text)}, ${String(text.length)}, encode(extensions.digest(${lit(text + id)}, 'sha256'), 'hex'),
            app.now_utc(), 'grant')`)
  if (dial !== null) {
    await db.execute(`insert into public.autonomy_settings (office_id, project_id, level, set_by, reason)
      values (${lit(office)}::uuid, ${lit(id)}::uuid, ${lit(dial)}, 'grant', 'proof')`)
  }
  return id
}
/** A real turn from Grant's chat in `project`, enqueued as the webhook does, carrying `said`. */
const turn = async (project: string, said: string): Promise<Job> => {
  const key = realTelegramKey()
  const cmd = await db.execute(`set local application_name = 'PostgREST 14.5';
    insert into public.inbound_commands (office_id, project_id, origin_channel, origin_ref, actor, instruction, dedupe_key, subject)
    values (${lit(office)}::uuid, ${lit(project)}::uuid, 'telegram', '${CHAT}:${key.split(':').pop() ?? '1'}', '${CHAT}', ${lit(said)}, '${key}', 'grant')
    returning command_id::text as id`)
  const id = String((cmd.rows[0] as { id: string }).id)
  const enq = await db.execute(`set local application_name = 'PostgREST 14.5';
    select public.enqueue_inbound('${id}'::uuid) as v`)
  const v = (enq.rows[0] as { v: unknown }).v
  const jobId = String(((typeof v === 'string' ? JSON.parse(v) : v) as { job_id: string }).job_id)
  await db.execute(`update public.jobs set project_id = ${lit(project)}::uuid,
      pinned_config = jsonb_set(pinned_config, '{instruction}', ${lit(JSON.stringify(said))}::jsonb)
    where job_id = ${lit(jobId)}::uuid`)
  return asJob(jobId, 'office.instruction')
}
const asJob = async (jobId: string, kind: string): Promise<Job> => {
  const j = await one(`select correlation_id::text as c, idempotency_key as k, project_id::text as p
                         from public.jobs where job_id = ${lit(jobId)}::uuid`)
  return {
    jobId,
    kind,
    correlationId: String(j.c),
    projectId: j.p === null ? null : String(j.p),
    idempotencyKey: String(j.k),
    attempt: 1,
    officeId: office,
  } as Job
}
const children = async (jobId: string, kind: string): Promise<Record<string, unknown>[]> =>
  (
    await db.execute(`select job_id::text as id, pinned_config from public.jobs
      where parent_job_id = ${lit(jobId)}::uuid and kind = ${lit(kind)}`)
  ).rows as Record<string, unknown>[]
const questions = async (jobId: string): Promise<number> =>
  Number(
    (await one(`select count(*)::int as n from public.blockers where job_id = ${lit(jobId)}::uuid`))
      .n,
  )
const body = async (h: typeof plans, job: Job): Promise<string> => {
  const out = await h.handle(job, db).catch((e: unknown) => ({ body: `THREW ${String(e)}` }))
  return String((out as { body?: unknown }).body ?? '')
}

/* --- A. the dial decides whether the plan waits ---------------------------------------------------------------- */
const acting = await newProject('Acting', 'act')
const turnA = await turn(acting, SENTENCE)
const saidA = await body(handler, turnA)
const started = await children(turnA.jobId, 'office.execute_plan')
check('A dial act: the plan is started, once', started.length === 1, saidA.slice(0, 200))
check('A and no go-ahead is asked for', (await questions(turnA.jobId)) === 0)
const stepsA = ((
  started[0]?.pinned_config as { plan_steps?: { kind: string; artifact?: string }[] }
)?.plan_steps ?? []) as { kind: string; artifact?: string }[]
check(
  'A the plan makes the notebook first, then the briefing, the report, and brings it back',
  stepsA.map((s) => s.kind).join(',') === 'new_notebook,push_document,generate,bring_back',
  stepsA.map((s) => s.kind).join(','),
)
check(
  'A "audio-free" queues no audio',
  stepsA.filter((s) => s.kind === 'generate').every((s) => s.artifact === 'report'),
  JSON.stringify(stepsA.filter((s) => s.kind === 'generate')),
)
check(
  'A the reply says it has started, notebook first, and that generating still asks',
  /set to act, so I have started/.test(saidA) &&
    /Make a new NotebookLM notebook for this project/.test(saidA) &&
    /I will ask you before I generate anything/.test(saidA),
  saidA.slice(0, 400),
)

const suggesting = await newProject('Suggesting', null)
const turnS = await turn(suggesting, SENTENCE)
const saidS = await body(handler, turnS)
check(
  'A CONTROL: at the default dial nothing is started',
  (await children(turnS.jobId, 'office.execute_plan')).length === 0,
)
check(
  'A CONTROL: and the go-ahead is asked for',
  (await questions(turnS.jobId)) === 1,
  saidS.slice(0, 120),
)
check(
  'A CONTROL: whose say-back still names the notebook',
  /Let me say that back/.test(saidS) &&
    /Make a new NotebookLM notebook for this project/.test(saidS),
  saidS.slice(0, 300),
)

/* --- B. the executor, started by the dial ------------------------------------------------------------------------ */
const planJob = await asJob(String(started[0]?.id), 'office.execute_plan')
const ran = await body(plans, planJob)
check(
  'B the notebook is made, named after the project',
  asked[0] === `Acting ${tag}`,
  `${asked.join(' | ')} :: ${ran.slice(0, 200)}`,
)
const home = await one(`select count(*)::int as n from public.project_attachments
   where project_id = ${lit(acting)}::uuid and connector = 'notebooklm' and enabled and role = 'home'`)
check('B and attached as the project’s home notebook', Number(home.n) === 1)
const pushed = await children(planJob.jobId, 'notebook.push_document')
const briefing = String(
  (
    await one(`select document_id::text as d from public.documents
       where project_id = ${lit(acting)}::uuid and title = ${lit(`Project briefing ${tag}`)}`)
  ).d,
)
check(
  'B the briefing is put into it',
  pushed.length === 1 &&
    (pushed[0]?.pinned_config as { document_id?: string } | undefined)?.document_id === briefing,
  JSON.stringify(pushed.map((p) => p.pinned_config)),
)
const generated = await children(planJob.jobId, 'notebook.generate')
check(
  'B one report is queued, and no audio',
  generated.length === 1 && (generated[0]?.pinned_config as { kind?: string })?.kind === 'report',
  JSON.stringify(generated.map((g) => (g.pinned_config as { kind?: string }).kind)),
)
check(
  'B the reply says what was done, with the notebook',
  /made the notebook/.test(ran) && /comes back into this project/.test(ran),
  ran.slice(0, 300),
)

/* --- C. a by_dial claim the database does not back is refused --------------------------------------------------- */
const forge = async (project: string, parent: string): Promise<Job> => {
  const id = String(
    (
      await one(`select app.enqueue_child(${lit(office)}::uuid, ${lit(parent)}::uuid, 'office.execute_plan',
          jsonb_build_object('plan_steps', ${lit(JSON.stringify(stepsA))}::jsonb, 'by_dial', true),
          interval '0', true, ${lit(project)}::uuid)::text as id`)
    ).id,
  ).replace(/"/g, '')
  return asJob(id, 'office.execute_plan')
}
const dutyParent = String(
  (
    await one(`insert into public.jobs (office_id, kind, requested_by, project_id, idempotency_key, correlation_id)
       values (${lit(office)}::uuid, 'office.instruction', 'duty:proof', ${lit(acting)}::uuid,
               'live1211nb-' || gen_random_uuid(), gen_random_uuid())
       returning job_id::text as id`)
  ).id,
)
const before = asked.length
const notAPerson = await forge(acting, dutyParent)
const saidC1 = await body(plans, notAPerson)
check(
  'C a by_dial plan under a turn that is not a person’s is refused and starts nothing',
  /nothing has been approved/.test(saidC1) &&
    (await children(notAPerson.jobId, 'notebook.generate')).length === 0 &&
    asked.length === before,
  saidC1.slice(0, 200),
)
const notActing = await forge(suggesting, turnS.jobId)
const saidC2 = await body(plans, notActing)
check(
  'C a by_dial plan in a project whose dial is not act is refused and starts nothing',
  /nothing has been approved/.test(saidC2) &&
    (await children(notActing.jobId, 'notebook.generate')).length === 0 &&
    asked.length === before,
  saidC2.slice(0, 200),
)

/* --- D. no notebook, no generation ------------------------------------------------------------------------------ */
const offline = await newProject('Offline', 'act')
const turnD = await turn(offline, SENTENCE)
await body(handler, turnD)
const startedD = await children(turnD.jobId, 'office.execute_plan')
const planD = await asJob(String(startedD[0]?.id), 'office.execute_plan')
const saidD = await body(unconnected, planD)
check(
  'D with NotebookLM not connected the plan stops at the notebook and says so',
  /NotebookLM is not connected/.test(saidD) && /stopped the plan there/.test(saidD),
  saidD.slice(0, 300),
)
check(
  'D and queues no generation into a notebook that does not exist',
  (await children(planD.jobId, 'notebook.generate')).length === 0 &&
    (await children(planD.jobId, 'notebook.push_document')).length === 0,
)

console.log(`\n${String(pass)} passed, ${String(fail)} failed`)
await db.end()
process.exit(fail === 0 ? 0 : 1)
