/**
 * #386: a notebook generation is decided by the one boundary, `app.authorize_effect`, on the replica.
 *
 *   npx tsx scripts/isolated/r386-generate-boundary.ts <replica-db>
 *
 * The REAL `notebook.generate` handler and the REAL policy run against the replica; only the notebook service is a
 * stand-in that COUNTS what was asked of it, so "what happened outside the office" is a number read back.
 *
 *   - a turn nobody asked for asks, naming the kind, the notebook and the instructions, and generates nothing;
 *   - his No is remembered: the same request from a turn that is not his is refused and asked nothing;
 *   - his own direct request is not silenced by that No: it asks again, and generates nothing until he answers;
 *   - his yes to exactly this starts exactly one generation, and a retry starts none;
 *   - a dial set to act, and a standing yes for notebook.write, still ask first (0083);
 *   - a dial set to observe refuses without asking.
 *
 * Positive controls: the honest yes generates, so the refusals are the gate's and not a handler that does nothing.
 */
import { notebookHandlers } from '../../src/handlers/notebook.ts'
import type { Job } from '../../src/jobs/worker.ts'
import { isolated } from './guard.ts'
import { realParent } from './real-telegram.ts'

const db = await isolated(process.argv[2] ?? 'r386generate')
const run = Date.now().toString(36)
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string) => (await db.execute(sql)).rows[0] as Record<string, unknown>
const count = async (sql: string) => Number((await one(sql)).c)
const json = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v) as Record<string, unknown>
const results: { ok: boolean }[] = []
const check = (what: string, ok: boolean, detail: string) => {
  results.push({ ok })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} - ${detail}`)
}

// ---- the notebook service, as a counter ----------------------------------------------------
const WRITER = 'http://notebook.invalid/act'
let generated = 0
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input)
  if (url !== WRITER)
    throw new Error(`REFUSED: only the stand-in notebook may be reached, not ${url}`)
  const body = JSON.parse(String(init?.body ?? '{}')) as { action: string }
  const reply = (v: unknown) =>
    new Response(JSON.stringify(v), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  if (body.action === 'artifacts') return reply({ ok: true, artifacts: [] })
  if (body.action === 'generate') {
    generated += 1
    return reply({ ok: true, task_id: `task-${run}-${String(generated)}`, state: 'started' })
  }
  return reply({ ok: true })
}) as typeof fetch

await db.execute(`insert into vault.secrets (name, secret) values ('notebook.storage_state', 'isolated-jar')
                  on conflict (name) do update set secret = excluded.secret`)
await db.execute(`insert into vault.secrets (name, secret) values ('notebook.reader_secret', 'isolated-reader')
                  on conflict (name) do update set secret = excluded.secret`)
await db.execute(`insert into public.system_config (key, value, description) values ('notebook.writer_url', to_jsonb(${lit(WRITER)}::text), 'isolated stand-in for the notebook writer')
                  on conflict (key) do update set value = excluded.value`)
// The allowance meter is not under test here: a fresh window for every case.
const freshMeter = async () => {
  await db.execute('delete from public.notebook_refusals')
  await db.execute('delete from public.notebook_spend')
}

// ---- fixtures ------------------------------------------------------------------------------------------
const projectWithNotebook = async (label: string): Promise<string> => {
  const name = `Boundary ${label} ${run}`
  const made = json(
    (
      await one(
        `select app.hq_create_project(app.operator_office(), ${lit(name)}, 'notebooklm', ${lit(`nb-386-${label}-${run}`)}, ${lit(name)}, true) as v`,
      )
    ).v,
  )
  const id = String(made.project_id)
  await db.execute(`update public.project_attachments set role = 'home', artifact_kind = 'artifact'
                     where project_id = ${lit(id)}::uuid and connector = 'notebooklm'`)
  return id
}
const dial = async (project: string, level: string) =>
  db.execute(
    `insert into public.autonomy_settings (office_id, project_id, level, set_by, reason) values (app.operator_office(), ${lit(project)}::uuid, ${lit(level)}, 'grant', 'r386 proof')`,
  )

const asJob = async (id: string): Promise<Job> => {
  const r = await one(
    `select kind, correlation_id::text as cid, project_id::text as p, idempotency_key as k from public.jobs where job_id = ${lit(id)}::uuid`,
  )
  return {
    jobId: id,
    kind: String(r.kind),
    correlationId: String(r.cid),
    projectId: String(r.p),
    idempotencyKey: String(r.k),
    attempt: 1,
  }
}
/** His own turn: a child of a real adapter turn, as the product makes it. */
const hisRequest = async (p: string, config: Record<string, unknown>): Promise<Job> => {
  const hangOn = await realParent(db)
  const hung = await one(
    `select app.enqueue_child(app.job_office(${lit(hangOn)}::uuid), ${lit(hangOn)}::uuid, 'notebook.generate', ${lit(JSON.stringify(config))}::jsonb, interval '0', true, ${lit(p)}::uuid)::text as id`,
  )
  return asJob(String(hung.id).match(/[0-9a-f-]{36}/)?.[0] as string)
}
/** A turn nobody asked for: a duty's own job. */
const dutyRequest = async (p: string, config: Record<string, unknown>): Promise<Job> => {
  const r =
    await one(`insert into public.jobs (office_id, kind, requested_by, project_id, idempotency_key, correlation_id, pinned_config)
      values ((select pj.office_id from public.projects pj where pj.project_id = ${lit(p)}::uuid), 'notebook.generate', 'duty:r386-duty', ${lit(p)}::uuid, 'r386-' || gen_random_uuid(), gen_random_uuid(),
              ${lit(JSON.stringify(config))}::jsonb)
      returning job_id::text as id`)
  return asJob(String(r.id))
}
const generate = notebookHandlers(db).find((h) => h.kind === 'notebook.generate')
if (generate === undefined) throw new Error('no notebook.generate handler')
const questionOf = async (job: string) =>
  (await one(
    `select blocker_id::text as id, action_fingerprint as fp, requested_action as q, state::text as s
       from public.blockers where job_id = ${lit(job)}::uuid order by created_at desc limit 1`,
  )) ?? {}
const questions = async (job: string) =>
  count(`select count(*)::int as c from public.blockers where job_id = ${lit(job)}::uuid`)
const answer = async (id: string, option: string) =>
  json(
    (
      await one(
        `select app.hq_answer_blocker((select b.office_id from public.blockers b where b.blocker_id = ${lit(id)}::uuid), ${lit(id)}::uuid, ${lit(option)}, 'grant') as r`,
      )
    ).r,
  )
const childOf = async (parent: string) =>
  (
    await one(
      `select job_id::text as id from public.jobs where parent_job_id = ${lit(parent)}::uuid and kind = 'notebook.generate' order by created_at desc limit 1`,
    )
  )?.id as string | undefined

// ---- 1. a turn nobody asked for asks, naming exactly what, and generates nothing ------------------------
const project = await projectWithNotebook('main')
const request = { kind: 'slides', instructions: `A deck on the boundary ${run}` }
await freshMeter()
const duty = await dutyRequest(project, request)
const g0 = generated
const asked = await generate.handle(duty, db)
const q1 = await questionOf(duty.jobId)
check(
  'a turn nobody asked for ASKS and generates nothing',
  generated === g0 && /Shall I make it/.test(asked.body) && q1.s === 'open',
  `${asked.body.slice(0, 50)} / ${String(q1.s)}`,
)
check(
  'the question names the kind, the notebook and the instructions, and carries their fingerprint',
  /slide deck/.test(String(q1.q)) &&
    String(q1.q).includes(`Boundary main ${run}`) &&
    String(q1.q).includes(request.instructions) &&
    String(q1.fp).length === 64,
  String(q1.q).slice(0, 140),
)

// ---- 2. his No is remembered for a turn that is not his ----------------------------------------------------
await answer(String(q1.id), 'Not now')
const duty2 = await dutyRequest(project, request)
const refusedOut = await generate.handle(duty2, db)
check(
  'the same request from a turn that is not his, after his No, is REFUSED and asks nothing',
  generated === g0 &&
    /I did not make/.test(refusedOut.body) &&
    /You said no to this/.test(refusedOut.body) &&
    (await questions(duty2.jobId)) === 0,
  refusedOut.body.slice(0, 120),
)
check(
  'CONTROL: a DIFFERENT request from the same duty is not covered by that No - it asks',
  await (async () => {
    const other = await dutyRequest(project, {
      ...request,
      instructions: `${request.instructions}!`,
    })
    const out = await generate.handle(other, db)
    return generated === g0 && /Shall I make it/.test(out.body)
  })(),
  'asked',
)

// ---- 3. his own direct request is not silenced by an earlier No --------------------------------------------
const mine = await hisRequest(project, request)
const mineOut = await generate.handle(mine, db)
const q2 = await questionOf(mine.jobId)
check(
  'his own request for the same thing ASKS again (a No on an earlier turn does not silence him) and generates nothing',
  generated === g0 && /Shall I make it/.test(mineOut.body) && q2.s === 'open' && q2.fp === q1.fp,
  `${mineOut.body.slice(0, 40)} / ${String(q2.s)}`,
)

// ---- 4. his yes to exactly this starts exactly one ---------------------------------------------------------
await answer(String(q2.id), 'Go ahead')
const cid = await childOf(mine.jobId)
const child = await asJob(String(cid))
const out = await generate.handle(child, db)
check(
  'his yes to exactly this starts exactly ONE generation',
  generated === g0 + 1 && /away/.test(out.body),
  `${String(generated - g0)} generation(s): ${out.body.slice(0, 50)}`,
)
const again = await generate.handle(child, db)
check(
  'a retry of the approved job starts none',
  generated === g0 + 1 && /already under way/.test(again.body),
  again.body.slice(0, 60),
)
check(
  'and the approved job raised no question of its own',
  (await questions(child.jobId)) === 0,
  String(await questions(child.jobId)),
)

// ---- 5. a dial set to act, and a standing yes, still ask (0083) ---------------------------------------------
{
  const pAct = await projectWithNotebook('act')
  await dial(pAct, 'act')
  await freshMeter()
  const j = await hisRequest(pAct, { kind: 'audio', instructions: `act ${run}` })
  const before = generated
  const o = await generate.handle(j, db)
  check(
    'with the dial at act, a generation still ASKS first and generates nothing',
    generated === before && /Shall I make it/.test(o.body),
    o.body.slice(0, 50),
  )
  const q = await questionOf(j.jobId)
  await answer(String(q.id), 'Go ahead')
  const c = await asJob(String(await childOf(j.jobId)))
  const co = await generate.handle(c, db)
  check(
    'and at act his yes to exactly this generates once',
    generated === before + 1 && /away/.test(co.body),
    co.body.slice(0, 50),
  )
}
{
  const pStanding = await projectWithNotebook('standing')
  const granted = json(
    (
      await one(
        `select app.grant_standing(app.operator_office(), 'notebook.write', ${lit(pStanding)}::uuid, 'r386 proof: from now on', 'grant', null) as v`,
      )
    ).v,
  )
  await freshMeter()
  const j = await dutyRequest(pStanding, { kind: 'audio', instructions: `standing ${run}` })
  const before = generated
  const o = await generate.handle(j, db)
  check(
    'a standing yes for notebook.write does not skip the question: it ASKS and generates nothing',
    generated === before && /Shall I make it/.test(o.body) && granted.error === undefined,
    `${o.body.slice(0, 40)} / grant ${JSON.stringify(granted).slice(0, 60)}`,
  )
}

// ---- 6. a dial set to observe refuses without asking ---------------------------------------------------------
{
  const pObserve = await projectWithNotebook('observe')
  await dial(pObserve, 'observe')
  const j = await hisRequest(pObserve, { kind: 'audio', instructions: `observe ${run}` })
  const before = generated
  const o = await generate.handle(j, db)
  check(
    'with the dial at observe, his request is REFUSED and nothing is asked',
    generated === before && /I did not make/.test(o.body) && (await questions(j.jobId)) === 0,
    o.body.slice(0, 80),
  )
}

globalThis.fetch = realFetch
const failed = results.filter((r) => !r.ok).length
console.log(`\n${String(results.length - failed)}/${String(results.length)} passed`)
await db.end()
process.exitCode = failed === 0 ? 0 : 1
