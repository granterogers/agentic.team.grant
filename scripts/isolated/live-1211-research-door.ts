/**
 * The live test of 11 December 2026, bugs 1, 2, 3 and 6, through the REAL instruction handler on a replica.
 *
 *   npx tsx scripts/isolated/live-1211-research-door.ts <replica-db>
 *
 * Grant asked for agents that "go out and do research based on projects, create documents ... retrieve the results into
 * the dashboard". The live run found four of the failures this proves fixed, each where it crosses the database:
 *
 *   1. "Research the current state of home battery storage for solar in the UK ... Cite your sources." started no web
 *      search and was split across the team. Now it enqueues `web.research` and convenes nobody. CONTROL: "Research
 *      what our documents say about ..." starts no search.
 *   2. A reply citing "(Ofgem Domestic Battery Storage Report 2023)" on a turn that read nothing reached the person.
 *      Now the citation is taken out and one honest sentence added. CONTROL: the same reply on a turn that READ an Ofgem
 *      page keeps its citation.
 *   3. "Search the web for that", after the team had answered in prose, was answered "You asked me that a moment ago"
 *      and no search ran, although the matcher (scripted here to say "the same work") matched it. Now it searches.
 *      CONTROL: a team request the matcher calls the same team work is still answered from the finished result.
 *   6. "Write that up as a two-page briefing document for this project" after a web search: the job carries the search
 *      (`research_job`) and the report is given exactly its kept pages, with their addresses. CONTROL: in a project
 *      whose only "material" is a team answer in the chat, the file is refused as before and no job starts.
 *
 * The only stand-in is the model (scripted per prompt). Replica only; the guard refuses anything else.
 */

import { NOT_READ_SENTENCE } from '../../src/agents/source-claims.ts'
import { researchPages } from '../../src/artifacts/research-material.ts'
import { instructionHandler } from '../../src/handlers/instruction.ts'
import type { Job } from '../../src/jobs/worker.ts'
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
const MATCHER = 'You decide whether a new request is asking for work that is ALREADY underway.'
const PATH = [
  'running',
  'output_created',
  'quality_review',
  'committing',
  'committed',
  'notifying',
  'complete',
]

/** What every other model call answers: the live specialists' reply, with its invented citation. */
const CITED = `Typical installed prices for a 10 kWh battery run from £4,000 to £7,000 (Ofgem Domestic Battery Storage Report 2023). Payback is usually 8 to 12 years.`
let matcherSays = 'NONE'
const stub = {
  complete: async (req: { messages: { role: string; content: string }[] }) => {
    const system = req.messages[0]?.content ?? ''
    if (system.startsWith(MATCHER)) return { content: matcherSays, model: 'live1211/stub' }
    return { content: CITED, model: 'live1211/stub' }
  },
}
const handler = instructionHandler({ db, router: stub as unknown as ProviderRouter })

await registerBot(db)
const office = String((await one(`select app.operator_office()::text as o`)).o)
const newProject = async (name: string): Promise<string> =>
  String(
    (
      await one(`with p as (insert into public.projects (slug, name, status, office_id)
          values (${lit(`live1211-${tag}-${name.toLowerCase().replace(/\W+/g, '-')}`)}, ${lit(`${name} ${tag}`)}, 'active', ${lit(office)}::uuid)
          returning project_id)
        insert into public.project_attachments (project_id, connector, external_ref, display_name, role)
        select project_id, 'upload', ${lit(`live1211-${tag}-${name}`)}, ${lit(name)}, 'source' from p
        returning project_id::text as id`)
    ).id,
  )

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
  const j = await one(
    `select correlation_id::text as c, idempotency_key as k from public.jobs where job_id = ${lit(jobId)}::uuid`,
  )
  return {
    jobId,
    kind: 'office.instruction',
    correlationId: String(j.c),
    projectId: project,
    idempotencyKey: String(j.k),
    attempt: 1,
    officeId: office,
  } as Job
}
const reply = async (job: Job): Promise<string> => {
  const out = await handler.handle(job, db).catch((e: unknown) => ({ body: `THREW ${String(e)}` }))
  return String((out as { body?: unknown }).body ?? '')
}
const children = async (job: Job, kind: string): Promise<Record<string, unknown>[]> =>
  (
    await db.execute(`select job_id::text as id, pinned_config from public.jobs
      where parent_job_id = ${lit(job.jobId)}::uuid and kind = ${lit(kind)}`)
  ).rows as Record<string, unknown>[]
/** A finished piece of earlier work under `parent`, driven through the legal transitions, with what it answered. */
const finished = async (
  parent: Job,
  kind: string,
  about: string,
  answer: string,
): Promise<string> => {
  const made =
    await one(`select app.enqueue_child(${lit(office)}::uuid, ${lit(parent.jobId)}::uuid, ${lit(kind)},
      jsonb_build_object('instruction', ${lit(about)}, 'question', ${lit(about)}, 'addressed_to', 'research-director',
                         'handed_off_by', 'chief-of-staff', 'origin_channel', 'telegram', 'command_id', ''),
      interval '0', false)::text as id`)
  const id = String(made.id).replace(/"/g, '')
  for (const to of PATH)
    await db.execute(`update public.jobs set state = '${to}' where job_id = ${lit(id)}::uuid`)
  await db.execute(
    `update public.jobs set finished_at = coalesce(finished_at, app.now_utc()) where job_id = ${lit(id)}::uuid`,
  )
  await db.execute(`insert into public.outputs (job_id, body, confidence, evidence)
    values (${lit(id)}::uuid, ${lit(answer)}, 'medium', 'inferred')`)
  return id
}

const LIVE =
  'Research the current state of home battery storage for solar in the UK: typical prices, the main products, and the payback period. Cite your sources.'

/* --- 1. research about the outside world goes to the web, and the team is not convened ------------------------- */
{
  const p = await newProject('Batteries')
  const j = await turn(p, LIVE)
  const said = await reply(j)
  const web = await children(j, 'web.research')
  check('1 the live research sentence starts a web search', web.length === 1, said.slice(0, 160))
  check(
    '1 and searches for what he asked',
    String((web[0]?.pinned_config as { question?: string } | undefined)?.question ?? '').includes(
      'home battery storage',
    ),
  )
  check(
    '1 nobody on the team is convened to answer it from memory',
    (await children(j, 'office.instruction')).length === 0,
  )
  check(
    '1 the reply says it is looking it up on the web',
    /Looking that up on the web/.test(said),
    said.slice(0, 160),
  )
  const c = await turn(p, `Research what our documents say about battery storage ${tag}.`)
  await reply(c)
  check(
    '1 CONTROL: research into our own documents starts no web search',
    (await children(c, 'web.research')).length === 0,
  )
}

/* --- 2. a citation is said only when the turn read the source ------------------------------------------------- */
{
  const p = await newProject('Citations')
  const j = await turn(p, `What do home batteries cost ${tag}?`)
  const said = await reply(j)
  check('2 an invented citation does not reach the person', !/Ofgem/.test(said), said.slice(0, 200))
  check(
    '2 and one honest sentence says so',
    said.split(NOT_READ_SENTENCE).length === 2,
    said.slice(-200),
  )
  check('2 the answer itself is kept', /£4,000 to £7,000/.test(said))
  const read = await newProject('Read')
  const text = `Ofgem guidance on home battery storage ${tag}: a 10 kWh home battery typically costs between four and seven thousand pounds installed.`
  await db.execute(`select app.record_browser_page(${lit(office)}::uuid, ${lit(read)}::uuid,
      'https://www.ofgem.gov.uk/batteries-${tag}', ${lit(`Ofgem home battery storage ${tag}`)}, ${lit(text)}, null)`)
  const k = await turn(read, `What does Ofgem say home battery storage costs ${tag}?`)
  const kept = await reply(k)
  check(
    '2 CONTROL: the same citation on a turn that read the Ofgem page is kept',
    /\(Ofgem Domestic Battery Storage Report 2023\)/.test(kept),
    kept.slice(0, 200),
  )
  check('2 CONTROL: and no honest sentence is added', !kept.includes(NOT_READ_SENTENCE))
}

/* --- 3. a request that names the web is never suppressed as a repeat --------------------------------------------- */
{
  const p = await newProject('Repeat')
  const first = await turn(p, LIVE)
  const teamSaid = `The team view ${tag}: batteries cost about £5,000.`
  await finished(first, 'office.instruction', LIVE, teamSaid)
  matcherSays = '1'
  const j = await turn(p, 'Search the web for that')
  const said = await reply(j)
  check(
    '3 "Search the web for that" starts a web search although the matcher called it the same work',
    (await children(j, 'web.research')).length === 1,
    said.slice(0, 200),
  )
  check(
    '3 and is not answered "you asked me that a moment ago"',
    !/asked me that a moment ago/.test(said) && !said.includes(teamSaid),
  )
  const c = await turn(p, `Get the team to go over the battery storage question again ${tag}`)
  const again = await reply(c)
  check(
    '3 CONTROL: team work the matcher calls the same team work is answered from its result',
    again.includes(teamSaid),
    again.slice(0, 200),
  )
  check('3 CONTROL: and starts no search', (await children(c, 'web.research')).length === 0)
  matcherSays = 'NONE'
}

/* --- 6. "write that up" after a web search writes from the pages it kept ---------------------------------------- */
{
  const p = await newProject('Briefing')
  const first = await turn(p, LIVE)
  const search = await finished(first, 'web.research', LIVE, 'I looked into it and kept 2 pages.')
  for (const [n, url] of [
    ['1', 'https://www.example.org/batteries'],
    ['2', 'https://www.example.net/payback'],
  ]) {
    const r =
      await one(`select app.record_browser_page(${lit(office)}::uuid, ${lit(p)}::uuid, ${lit(`${url}-${tag}`)},
        ${lit(`Battery page ${n} ${tag}`)}, ${lit(`Home battery storage page ${n}: prices, products and payback. ${'Detail. '.repeat(20)}`)},
        ${lit(search)}::uuid) as r`)
    check(
      `6 setup: page ${n} kept`,
      JSON.stringify(r.r).includes('document_id'),
      JSON.stringify(r.r),
    )
  }
  const j = await turn(p, 'Write that up as a two-page briefing document for this project.')
  const said = await reply(j)
  const report = await children(j, 'artifact.report')
  check(
    '6 the write-up is started, not refused',
    report.length === 1 && !/would be invented/.test(said),
    said.slice(0, 200),
  )
  check(
    '6 the report job carries the web search it is written from',
    (report[0]?.pinned_config as { research_job?: string } | undefined)?.research_job === search,
    JSON.stringify(report[0]?.pinned_config ?? {}).slice(0, 300),
  )
  check(
    '6 the reply says it writes from the pages the search kept',
    /2 web pages the search kept/.test(said),
    said.slice(0, 200),
  )
  const pages = await researchPages(db, String(report[0]?.id ?? j.jobId), p, search)
  check(
    '6 the report is handed exactly the two kept pages',
    pages.length === 2,
    String(pages.length),
  )
  const urls = (
    await db.execute(
      `select external_ref as u from public.documents where document_id = any (array[${pages.map((x) => `${lit(x)}::uuid`).join(',') || 'null::uuid'}])`,
    )
  ).rows.map((r) => String((r as { u: string }).u))
  check(
    '6 with their addresses, which the sources page cites',
    urls.every((u) => u.startsWith('https://www.example.')) && urls.length === 2,
    urls.join(' '),
  )
  const other = await newProject('Elsewhere')
  check(
    '6 another project never gets this search as "that"',
    (await researchPages(db, j.jobId, other, search)).length === 0,
  )

  const q = await newProject('Chat only')
  const chat = await turn(q, LIVE)
  await finished(
    chat,
    'office.instruction',
    LIVE,
    `The team view ${tag}: about £5,000 (Ofgem 2023).`,
  )
  const c = await turn(q, 'Write that up as a two-page briefing document for this project.')
  const refused = await reply(c)
  check(
    '6 CONTROL: with only an unsourced team answer, the file is refused as before',
    /would be invented/.test(refused),
    refused.slice(0, 200),
  )
  check('6 CONTROL: and no report job starts', (await children(c, 'artifact.report')).length === 0)
}

console.log(`\n${String(pass)} passed, ${String(fail)} failed`)
await db.end()
process.exit(fail === 0 ? 0 : 1)
