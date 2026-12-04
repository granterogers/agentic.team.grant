/**
 * #386: `notebook.add_source` and `notebook.push_document` go through `governEffect` (app.authorize_effect), on the replica.
 *
 *   npx tsx scripts/isolated/r386-notebook-writes.ts <replica-db>
 *
 * The REAL handlers and the REAL policy run against the replica; only the notebook service is a stand-in that COUNTS the
 * writes asked of it. For each door:
 *
 *   - his own direct request writes once, without a question (the boundary: a person's turn below level 3 proceeds);
 *   - a turn that is not his (a duty) ASKS, naming the link or the document and the notebook, and writes nothing;
 *   - his yes to that question starts a child that writes exactly that, once; a retry writes nothing more;
 *   - his No is remembered: the same write from such a turn later is refused quietly and asks nothing.
 */
import { notebookHandlers } from '../../src/handlers/notebook.ts'
import type { Job } from '../../src/jobs/worker.ts'
import { isolated } from './guard.ts'
import { realParent } from './real-telegram.ts'

const db = await isolated(process.argv[2] ?? 'r386writes')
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
const writes: Record<string, number> = { add_url: 0, add_text: 0 }
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input)
  if (url !== WRITER)
    throw new Error(`REFUSED: only the stand-in notebook may be reached, not ${url}`)
  const body = JSON.parse(String(init?.body ?? '{}')) as { action: string }
  writes[body.action] = (writes[body.action] ?? 0) + 1
  return new Response(
    JSON.stringify({ ok: true, source_id: `src-${run}-${String(writes[body.action])}` }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )
}) as typeof fetch

await db.execute(`insert into vault.secrets (name, secret) values ('notebook.storage_state', 'isolated-jar')
                  on conflict (name) do update set secret = excluded.secret`)
await db.execute(`insert into vault.secrets (name, secret) values ('notebook.reader_secret', 'isolated-reader')
                  on conflict (name) do update set secret = excluded.secret`)
await db.execute(`insert into public.system_config (key, value, description) values ('notebook.writer_url', to_jsonb(${lit(WRITER)}::text), 'isolated stand-in for the notebook writer')
                  on conflict (key) do update set value = excluded.value`)
await db.execute('delete from public.notebook_refusals')
await db.execute('delete from public.notebook_spend')

// ---- fixtures ------------------------------------------------------------------------------------------
const name = `Writes ${run}`
const project = String(
  json(
    (
      await one(
        `select app.hq_create_project(app.operator_office(), ${lit(name)}, 'notebooklm', ${lit(`nb-386w-${run}`)}, ${lit(name)}, true) as v`,
      )
    ).v,
  ).project_id,
)
await db.execute(`update public.project_attachments set role = 'home', artifact_kind = 'artifact'
                   where project_id = ${lit(project)}::uuid and connector = 'notebooklm'`)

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
const hisRequest = async (kind: string, config: Record<string, unknown>): Promise<Job> => {
  const hangOn = await realParent(db)
  const hung = await one(
    `select app.enqueue_child(app.job_office(${lit(hangOn)}::uuid), ${lit(hangOn)}::uuid, ${lit(kind)}, ${lit(JSON.stringify(config))}::jsonb, interval '0', true, ${lit(project)}::uuid)::text as id`,
  )
  return asJob(String(hung.id).match(/[0-9a-f-]{36}/)?.[0] as string)
}
const dutyRequest = async (kind: string, config: Record<string, unknown>): Promise<Job> => {
  const r =
    await one(`insert into public.jobs (office_id, kind, requested_by, project_id, idempotency_key, correlation_id, pinned_config)
      values ((select pj.office_id from public.projects pj where pj.project_id = ${lit(project)}::uuid), ${lit(kind)}, 'duty:r386-writes', ${lit(project)}::uuid, 'r386w-' || gen_random_uuid(), gen_random_uuid(),
              ${lit(JSON.stringify(config))}::jsonb)
      returning job_id::text as id`)
  return asJob(String(r.id))
}
const handlers = notebookHandlers(db)
const handler = (kind: string) => {
  const h = handlers.find((x) => x.kind === kind)
  if (h === undefined) throw new Error(`no ${kind} handler`)
  return h
}
const questionOf = async (job: string) =>
  ((await one(
    `select blocker_id::text as id, requested_action as q, state::text as s
       from public.blockers where job_id = ${lit(job)}::uuid order by created_at desc limit 1`,
  )) ?? {}) as Record<string, unknown>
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
const childOf = async (parent: string, kind: string) =>
  (
    await one(
      `select job_id::text as id from public.jobs where parent_job_id = ${lit(parent)}::uuid and kind = ${lit(kind)} order by created_at desc limit 1`,
    )
  )?.id as string | undefined

const newDocument = async (title: string, content: string): Promise<string> =>
  String(
    (
      await one(`insert into public.documents (office_id, project_id, title, content, content_fingerprint, fetched_at)
        values ((select office_id from public.projects where project_id = ${lit(project)}::uuid), ${lit(project)}::uuid,
                ${lit(title)}, ${lit(content)}, encode(sha256(convert_to(${lit(content)}, 'UTF8')), 'hex'), app.now_utc())
        returning document_id::text as id`)
    ).id,
  )
const document = await newDocument(`Brief ${run}`, 'The whole brief, word for word.')

const DOORS = [
  {
    kind: 'notebook.add_source',
    action: 'add_url',
    config: (n: string) => ({ url: `https://example.com/r386-${n}-${run}`, kind: 'web' }),
    names: (n: string) => `https://example.com/r386-${n}-${run}`,
    yes: 'Yes, add it',
  },
  {
    kind: 'notebook.push_document',
    action: 'add_text',
    config: () => ({ document_id: document }),
    names: () => `Brief ${run}`,
    yes: 'Yes, push it',
  },
] as const

for (const door of DOORS) {
  const h = handler(door.kind)
  // A document is one write target: his own push and the duty's are the same action, so the duty case uses a second
  // document; a link differs per case already.
  let dutyConfig: Record<string, unknown> = door.config('duty')
  if (door.kind === 'notebook.push_document') {
    dutyConfig = { document_id: await newDocument(`Second brief ${run}`, 'Another brief.') }
  }

  // ---- his own request writes once, without asking ----
  const mine = await hisRequest(door.kind, door.config('mine'))
  const w0 = writes[door.action] ?? 0
  await h.handle(mine, db)
  check(
    `${door.kind}: his own request writes once, without a question`,
    (writes[door.action] ?? 0) === w0 + 1 && (await questions(mine.jobId)) === 0,
    `${String((writes[door.action] ?? 0) - w0)} write(s)`,
  )

  // ---- a turn that is not his asks, and writes nothing ----
  const duty = await dutyRequest(door.kind, dutyConfig)
  const w1 = writes[door.action] ?? 0
  const held = await h.handle(duty, db)
  const q = await questionOf(duty.jobId)
  check(
    `${door.kind}: a turn that is not his ASKS, naming what and where, and writes nothing`,
    (writes[door.action] ?? 0) === w1 &&
      q.s === 'open' &&
      String(q.q).includes(name) &&
      (door.kind === 'notebook.add_source'
        ? String(q.q).includes(String(dutyConfig.url))
        : String(q.q).includes(`Second brief ${run}`)) &&
      /asked you first/.test(held.body),
    `${String(q.q).slice(0, 110)}`,
  )
  const heldAgain = await h.handle(duty, db)
  check(
    `${door.kind}: running it again asks nothing new`,
    (writes[door.action] ?? 0) === w1 &&
      (await questions(duty.jobId)) === 1 &&
      /already asked/.test(heldAgain.body),
    heldAgain.body.slice(0, 80),
  )

  // ---- his yes starts exactly that, once ----
  await answer(String(q.id), door.yes)
  const cid = await childOf(duty.jobId, door.kind)
  const child = await asJob(String(cid))
  await h.handle(child, db)
  await h.handle(child, db)
  check(
    `${door.kind}: his yes starts a child that writes exactly once (a retry writes nothing more)`,
    cid !== undefined && (writes[door.action] ?? 0) === w1 + 1,
    `${String((writes[door.action] ?? 0) - w1)} write(s)`,
  )

  // ---- his No is remembered ----
  const duty2Config =
    door.kind === 'notebook.add_source' ? door.config('declined') : { document_id: document }
  const asking = await dutyRequest(door.kind, duty2Config)
  await h.handle(asking, db)
  const q2 = await questionOf(asking.jobId)
  await answer(String(q2.id), 'No, leave it')
  const later = await dutyRequest(door.kind, duty2Config)
  const w2 = writes[door.action] ?? 0
  const refused = await h.handle(later, db)
  check(
    `${door.kind}: after his No, the same write from a turn that is not his is REFUSED and asks nothing`,
    (writes[door.action] ?? 0) === w2 &&
      (await questions(later.jobId)) === 0 &&
      /I did not/.test(refused.body) &&
      /You said no to this/.test(refused.body),
    refused.body.slice(0, 110),
  )
}

globalThis.fetch = realFetch
const failed = results.filter((r) => !r.ok).length
console.log(`\n${String(results.length - failed)}/${String(results.length)} passed`)
await db.end()
process.exitCode = failed === 0 ? 0 : 1
