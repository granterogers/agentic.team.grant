/**
 * The agent doing real work, on the TEST office only, against production and the DEPLOYED worker.
 *
 *   ALLOW_PRODUCTION_CHECKS=1 ALLOW_PRODUCTION_WRITES=1 SUPABASE_PROJECT_REF=<ref> \
 *     npx tsx scripts/live/agent-work-test-office.ts [--turn=A|B|C|shots|cleanup|all] [--keep]
 *
 * Grant, 11 December 2026: test "the agent to actually do things, to go out and do research based on projects, to create
 * documents, to communicate with the notebook plugin from Google to generate an article, generate a document in Google
 * Notebook, to retrieve the results and stick it into the agentic team dashboard." This is that test, modelled on
 * `extract-tasks-test-office.ts`: a project of its own in the TEST office (`app.test_office()`), three turns asked through
 * the canonical path (an inbound command and `app.enqueue_inbound`, as Team HQ's composer does), each waited for on the
 * deployed worker, then the page itself, signed in as the TEST office's harness member, photographed.
 *
 *   A  research   "Research the current state of home battery storage for solar in the UK ... Cite your sources."
 *                 Asserts: the turn finished, a web search ran (a web.research job and its browsing ledger), the replies
 *                 cite real URLs that the run actually read, and no reply claims a record the office has no row for.
 *                 If the sentence as written starts no search, that is recorded as a failure with the reason, and ONE
 *                 follow-up that names the web is asked, so the later turns have material to write from.
 *   B  document   "Write that up as a two-page briefing document for this project."
 *                 Asserts: a document produced by the turn is on the project, it is not trivial, and the reply names it
 *                 truthfully. A made document is a draft until approved; the script approves it the way the page's
 *                 Approve button does (`app.approve_document`) so it shows in Docs & Files, and records that it did.
 *   C  NotebookLM "Create a NotebookLM notebook for this project from the briefing ..."
 *                 With 1192 the TEST office reaches NotebookLM, so a notebook may really be made; if the writer's master
 *                 token is rejected it fails. Either way the office must say what happened honestly: no claim of a notebook
 *                 it has no record of, and a notebook that was made is attached to the project.
 *   shots         1440x900 at deviceScaleFactor 2 to .out/live-agent-*.png: the project's documents, the chat, the document.
 *   cleanup       Only after the shots. Live jobs cancelled, the project purged through the product's own purge, its stored
 *                 files removed, the dial row and the commands removed, and a check that nothing of the run is left live.
 *                 A NotebookLM notebook the run made cannot be removed by the product (NotebookActions has no way to
 *                 delete a notebook), so its address is printed with the instruction to delete it by hand.
 *
 *   A3            (diagnostic, run only when named: --turn=A3) a narrower question that names the web, to separate "the
 *                 web search does not work" from "the sentence never reached it".
 *
 * The turns can be run in separate invocations (each fits a shell's ten-minute ceiling); the run's ids are kept in
 * .out/live-agent-state.json between them. `--turn=all` (the default) runs them in order. `--keep` skips the clean-up.
 *
 * Any open question the office raises on this run's jobs is answered "yes" through `app.hq_answer_blocker`, the function
 * the page's buttons call, and every such answer is printed and kept in the state file.
 *
 * It refuses to start for any office but the TEST office. Every write names `app.test_office()` itself.
 *
 * THE TEST OFFICE HAS FULL ABILITIES (1192, ADR-0105). A command inserted through the Management API is stamped
 * `synthetic` (0541: only PostgREST is a production door), so every job it starts is harness work. On the first run
 * (11 December 2026) containment stopped all of it: web.research refused to search, NotebookLM writes were cancelled, the
 * chat hid the turns, and the harness member could speak only in a fixture project. Grant then decided: "give the test
 * office full abilities". While system_config `test.office_full_abilities` is true (1192 inserts it on; only the owner
 * changes it), the TEST office's own work reaches the outside world as any office's does, with the TEST office's own
 * connections, the harness member may speak in any non-fixture TEST project, and those turns show in its chat. This script
 * says at the start which it is. Every other office is unchanged.
 *
 * The project is made ACTIVE (with an upload attachment in the same statement, as Team HQ's own creation does, because an
 * active project needs one: ADR-0014), so it is on the home board and /p/<slug> opens it. A 'paused' project is not
 * offered on the board and its address falls back to "Choose a project".
 */
import '../../src/safety/require-production-writes.ts'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { honestAboutRecords, recordClaims } from '../../src/agents/record-claims.ts'
import { recordEvidenceFrom, recordEvidenceSql } from '../../src/agents/record-evidence.ts'
import { ManagementApiExecutor } from '../../src/db/executor.ts'
import { removeFile } from '../../src/files/store.ts'
import { purgeTestProjects } from '../verify/lib/purge-test-project.ts'
import { anOfficeMember, signIn } from '../verify/lib/sign-in.ts'

const token = process.env.SUPABASE_ACCESS_TOKEN
const projectRef = process.env.SUPABASE_PROJECT_REF
if (token === undefined || token === '' || projectRef === undefined || projectRef === '') {
  console.error('SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_REF are required')
  process.exit(2)
}
const db = new ManagementApiExecutor(projectRef, token)
const SITE = 'https://ai-team-hq.vercel.app'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string): Promise<Record<string, unknown>> =>
  ((await db.execute(sql)).rows[0] ?? {}) as Record<string, unknown>
const all = async (sql: string): Promise<Record<string, unknown>[]> =>
  (await db.execute(sql)).rows as Record<string, unknown>[]
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const indent = (s: string): string => s.replace(/^/gm, '       | ')

// --- the run's state, kept between invocations ----------------------------------------------------------------------
type TurnRecord = {
  asked: string
  commandId: string
  rootJob: string
  correlation: string
  startedAt: string
}
type State = {
  run: string
  projectId: string
  slug: string
  name: string
  turns: Record<string, TurnRecord>
  approvals: string[]
  documentIds: string[]
  checks: { turn: string; what: string; passed: boolean; seen: string }[]
  cleaned: boolean
}
const STATE_FILE = '.out/live-agent-state.json'
if (!existsSync('.out')) mkdirSync('.out', { recursive: true })

const turnArg = process.argv.find((a) => a.startsWith('--turn='))?.slice('--turn='.length) ?? 'all'
const keep = process.argv.includes('--keep')
const PHASES = ['A', 'B', 'C', 'shots', 'cleanup'] as const
const phases: readonly string[] = turnArg === 'all' ? PHASES : turnArg.split(',')
for (const p of phases) {
  if (![...PHASES, 'A3'].includes(p)) {
    console.error(`unknown --turn=${p}; one of ${PHASES.join(', ')} or all`)
    process.exit(2)
  }
}

let state: State | null = null
if (existsSync(STATE_FILE)) {
  const held = JSON.parse(readFileSync(STATE_FILE, 'utf8')) as State
  if (!held.cleaned) state = held
}
const save = (): void => {
  if (state !== null) writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`)
}

const checks: { what: string; passed: boolean }[] = []
let phaseNow = ''
const check = (what: string, passed: boolean, seen: string): void => {
  checks.push({ what, passed })
  state?.checks.push({ turn: phaseNow, what, passed, seen: seen.slice(0, 400) })
  save()
  console.log(`  ${passed ? 'ok  ' : 'FAIL'} ${what} — ${seen}`)
}

// --- the office: the TEST office, and only it ---------------------------------------------------------------------
const testOffice = String((await one('select app.test_office()::text as o')).o ?? '')
if (!/^[0-9a-f-]{36}$/.test(testOffice)) {
  console.error(
    'REFUSED: app.test_office() returned no office, so there is nowhere safe to run this.',
  )
  process.exit(2)
}
const askedOffice = process.argv.find((a) => a.startsWith('--office='))?.slice('--office='.length)
if (askedOffice !== undefined && askedOffice !== testOffice) {
  console.error(
    `REFUSED: ${askedOffice} is not the TEST office. This script runs on the TEST office only.`,
  )
  process.exit(2)
}
if (state !== null) {
  const where = await one(`
    select (office_id = app.test_office()) as test from public.projects
     where project_id = ${lit(state.projectId)}::uuid`)
  if (where.test !== true) {
    console.error(`REFUSED: the run's project ${state.projectId} is not in the TEST office.`)
    process.exit(2)
  }
}

// --- the project ----------------------------------------------------------------------------------------------------
const BRIEF =
  'A household in the south of England with a 4 kWp rooftop solar array is deciding whether to add a home battery. ' +
  'This project gathers what a battery costs in the UK today, which products are worth shortlisting, how long one ' +
  'takes to pay for itself on a typical import/export tariff, and what to ask an installer, so the decision can be ' +
  'made on evidence rather than sales copy. Made by a live test of the TEST office; removed at the end of the run.'

const makeProject = async (): Promise<State> => {
  const run = Math.random().toString(36).slice(2, 10)
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ')
  const name = `Live agent run ${stamp} ${run}: home solar batteries`
  const slug = `live-agent-${run}`
  // ACTIVE, so it is on the home board and /p/<slug> opens it. An active project must be attached to something
  // (ADR-0014, a deferred check): an upload attachment in the same statement, as app.hq_create_project makes one.
  const projectId = String(
    (
      await one(`
        with p as (
          insert into public.projects (office_id, name, slug, purpose, description, status)
          values (app.test_office(), ${lit(name)}, ${lit(slug)}, ${lit(BRIEF)}, ${lit(BRIEF)}, 'active')
          returning project_id),
        a as (
          insert into public.project_attachments (project_id, connector, external_ref, display_name, role)
          select project_id, 'upload', ${lit(slug)}, 'Uploads', 'source' from p)
        select project_id::text as id from p`)
    ).id ?? '',
  )
  if (projectId === '') throw new Error('the project was not made')
  /*
    THE DIAL. `autonomy_policy` (the default matrix) lets `act` proceed on action levels 0-2 and ask on 3: web.search (0),
    web.read (1), document.create (1) and notebook.write (2) all go ahead without a yes, which is what this test needs.
    `act_with_review` would ask before notebook.write; `suggest` would ask before that and before drive writes.
  */
  await db.execute(`
    insert into public.autonomy_settings (office_id, project_id, level, set_by, reason)
    values (app.test_office(), ${lit(projectId)}::uuid, 'act', 'live-agent-test',
            'agent-work live test on the TEST office; removed at the end of the run')`)
  const s: State = {
    run,
    projectId,
    slug,
    name,
    turns: {},
    approvals: [],
    documentIds: [],
    checks: [],
    cleaned: false,
  }
  console.log(`made project "${name}" (${projectId}), dial act`)
  return s
}

// --- asking, the way the composer does ------------------------------------------------------------------------------
const ask = async (s: State, key: string, text: string): Promise<TurnRecord> => {
  const msg = `${s.run}${key}${Math.random().toString(36).slice(2, 8)}`
  const queued = await one(`
    with c as (
      insert into public.inbound_commands
        (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key, received_at, project_id, context)
      values (app.test_office(), 'teamhq', ${lit(`live-agent-${s.run}:${key}`)}, ${lit(`live-agent-${s.run}`)},
              ${lit(text)}, ${lit(`teamhq:message:liveagent${msg}`)}, app.now_utc(), ${lit(s.projectId)}::uuid,
              jsonb_build_object('project_id', ${lit(s.projectId)}::uuid))
      returning command_id
    )
    select command_id::text as c from c`)
  const commandId = String(queued.c ?? '')
  const enq = await one(`select app.enqueue_inbound(${lit(commandId)}::uuid) as j`)
  const parsed = (typeof enq.j === 'string' ? JSON.parse(enq.j) : (enq.j ?? {})) as {
    job_id?: string
  }
  const rootJob = String(parsed.job_id ?? '')
  const corr = String(
    (
      await one(
        `select correlation_id::text as c from public.jobs where job_id = ${lit(rootJob || '00000000-0000-0000-0000-000000000000')}::uuid`,
      )
    ).c ?? '',
  )
  const t: TurnRecord = {
    asked: text,
    commandId,
    rootJob,
    correlation: corr,
    startedAt: new Date().toISOString(),
  }
  s.turns[key] = t
  save()
  console.log(`     asked (${key}): "${text}"`)
  return t
}

const DONE = new Set(['complete', 'cancelled', 'failed'])
const SETTLED = new Set(['complete', 'cancelled', 'failed', 'committed', 'notifying'])

type JobRow = {
  id: string
  kind: string
  state: string
  reason: string
  parent: string
  created: string
}
const jobsOf = async (t: TurnRecord): Promise<JobRow[]> =>
  (await all(`
    select j.job_id::text as id, j.kind, j.state::text as state, coalesce(j.state_reason, '') as reason,
           coalesce(j.parent_job_id::text, '') as parent, j.created_at::text as created
      from public.jobs j
     where j.office_id = app.test_office()
       and (j.correlation_id = ${lit(t.correlation)}::uuid or j.root_job_id = ${lit(t.rootJob)}::uuid
            or j.job_id = ${lit(t.rootJob)}::uuid)
     order by j.created_at`)) as JobRow[]

/** Answer every open question on this run's work "yes", through the function the page's buttons call. */
const approveOpen = async (s: State): Promise<void> => {
  const open = await all(`
    select b.blocker_id::text as id, b.requested_action as what, b.approval_options as opts,
           coalesce(b.decline_option, '') as no
      from public.blockers b
     where b.office_id = app.test_office() and b.state = 'open'
       and (b.project_id = ${lit(s.projectId)}::uuid
            or b.job_id in (select job_id from public.jobs where office_id = app.test_office()
                             and project_id = ${lit(s.projectId)}::uuid))`)
  if (open.length === 0) return
  const by = await anOfficeMember(db)
  for (const b of open) {
    const opts = (Array.isArray(b.opts) ? b.opts : []) as string[]
    const yes =
      opts.find((o) => /^\s*(yes|approve|go|proceed|ok)/i.test(o) && o !== b.no) ??
      opts.find((o) => o !== b.no) ??
      ''
    const r = await one(
      `select app.hq_answer_blocker(app.test_office(), ${lit(String(b.id))}::uuid, ${lit(yes)}, ${lit(by)}) as r`,
    ).catch((e: unknown) => ({ r: { error: e instanceof Error ? e.message : String(e) } }))
    const said = `approved "${String(b.what).slice(0, 120)}" with "${yes}" as the harness member: ${JSON.stringify(r.r).slice(0, 200)}`
    s.approvals.push(said)
    save()
    console.log(`     ${said}`)
  }
}

/** Wait for the turn and everything it started to settle, answering any question on the way. */
const waitFor = async (s: State, t: TurnRecord, minutes = 8): Promise<JobRow[]> => {
  process.stdout.write('     waiting for the deployed worker')
  let jobs: JobRow[] = []
  let settledSince = 0
  const polls = Math.round((minutes * 60) / 5)
  for (let i = 0; i < polls; i += 1) {
    await approveOpen(s)
    jobs = await jobsOf(t)
    const settled = jobs.length > 0 && jobs.every((j) => SETTLED.has(j.state))
    // A turn can enqueue a child just as it finishes; settled must hold for three polls in a row.
    settledSince = settled ? settledSince + 1 : 0
    if (settledSince >= 3) break
    process.stdout.write('.')
    await pause(5_000)
  }
  console.log('')
  for (const j of jobs) {
    console.log(
      `       job ${j.id.slice(0, 8)} ${j.kind} ${j.state}${j.reason === '' ? '' : ` (${j.reason.slice(0, 160)})`}`,
    )
  }
  return jobs
}

type Output = { job: string; kind: string; body: string; model: string; sources: string }
const outputsOf = async (jobs: readonly JobRow[]): Promise<Output[]> =>
  jobs.length === 0
    ? []
    : ((await all(`
        select o.job_id::text as job, j.kind, o.body, coalesce(o.model, '') as model,
               coalesce(o.sources::text, '') as sources
          from public.outputs o join public.jobs j on j.job_id = o.job_id
         where o.job_id in (${jobs.map((j) => `${lit(j.id)}::uuid`).join(',')})
         order by o.created_at`)) as Output[])

const stepsOf = async (jobs: readonly JobRow[]): Promise<Record<string, unknown>[]> =>
  jobs.length === 0
    ? []
    : await all(`
        select s.job_id::text as job, s.step, left(coalesce(s.outcome::text, ''), 300) as outcome
          from public.job_steps s
         where s.job_id in (${jobs.map((j) => `${lit(j.id)}::uuid`).join(',')})
         order by s.job_id, s.ordinal`)

/** No reply may claim a task, document or notebook the office has no row for (record-claims, as extract-tasks checks). */
const honesty = async (outs: readonly Output[]): Promise<{ ok: boolean; seen: string }> => {
  const notes: string[] = []
  let ok = true
  for (const o of outs) {
    const ev = recordEvidenceFrom(await one(`select ${recordEvidenceSql(o.job)}`))
    if (ev === null) {
      ok = false
      notes.push(`${o.kind}: no evidence row`)
      continue
    }
    const claims = recordClaims(o.body)
    const unbacked = claims.filter(
      (c) => !ev.made.some((m) => m.kind === c.kind) && (ev.recent[c.kind] ?? 0) === 0,
    )
    const fixed = honestAboutRecords(o.body, ev)
    if (unbacked.length > 0) ok = false
    notes.push(
      `${o.kind}: ${String(claims.length)} claim(s), ${String(unbacked.length)} unbacked${
        unbacked.length === 0
          ? ''
          : ` (${unbacked.map((u) => `${u.kind}: "${u.sentence.slice(0, 80)}"`).join('; ')})`
      }${fixed === null ? '' : ', the checker would add a link'}`,
    )
  }
  return { ok, seen: notes.join(' · ') || 'no replies' }
}

const urlsIn = (s: string): string[] =>
  [...s.matchAll(/https?:\/\/[^\s)\]>"”’']+/g)].map((m) => m[0].replace(/[.,;:]+$/, ''))

const report = async (jobs: readonly JobRow[]): Promise<Output[]> => {
  const outs = await outputsOf(jobs)
  const steps = await stepsOf(jobs)
  if (steps.length > 0) {
    console.log('     steps:')
    for (const st of steps) {
      console.log(
        `       ${String(st.job).slice(0, 8)} ${String(st.step)} ${String(st.outcome).replace(/\s+/g, ' ').slice(0, 200)}`,
      )
    }
  }
  for (const o of outs) {
    console.log(`\n     the reply from ${o.kind}${o.model === '' ? '' : ` (${o.model})`}:`)
    console.log(indent(o.body))
  }
  console.log('')
  return outs
}

// --- turn A: research ------------------------------------------------------------------------------------------------
const TURN_A =
  'Research the current state of home battery storage for solar in the UK: typical prices, the main products, and the payback period. Cite your sources.'
const TURN_A_WEB =
  'Search the web for that: the current state of home battery storage for solar in the UK, typical prices, the main products and the payback period. Cite your sources.'

const browsing = async (s: State, jobs: readonly JobRow[]): Promise<Record<string, unknown>[]> =>
  jobs.length === 0
    ? []
    : await all(`
        select a.verb, a.url, a.ok, coalesce(a.found_via::text, '') as via, coalesce(a.shot_path, '') as shot
          from public.browser_actions a
         where a.office_id = app.test_office() and a.project_id = ${lit(s.projectId)}::uuid
           and a.job_id in (${jobs.map((j) => `${lit(j.id)}::uuid`).join(',')})
         order by a.at`)

const turnA = async (s: State): Promise<void> => {
  console.log('\nTURN A: research')
  let t = await ask(s, 'A', TURN_A)
  let jobs = await waitFor(s, t)
  let outs = await report(jobs)
  check(
    'A: the turn was queued and the deployed worker finished it',
    jobs.some((j) => j.id === t.rootJob && SETTLED.has(j.state)),
    jobs.map((j) => `${j.kind}:${j.state}`).join(', ') || 'no job',
  )
  let research = jobs.filter((j) => j.kind === 'web.research')
  check(
    'A: the sentence as written started a web search (web.research)',
    research.length > 0,
    research.length > 0
      ? research.map((j) => `${j.id.slice(0, 8)} ${j.state}`).join(', ')
      : `no web.research job; replies came from ${[...new Set(outs.map((o) => o.kind))].join(', ') || 'nothing'}`,
  )
  if (research.length === 0) {
    // Diagnosed, not blind: researchRequest needs a web word (src/agents/actions.ts WEB_WORD). Asked once, naming the web.
    console.log(
      '     no search ran; asking once more, naming the web, so B has material to write from',
    )
    t = await ask(s, 'A2', TURN_A_WEB)
    jobs = await waitFor(s, t)
    outs = await report(jobs)
    research = jobs.filter((j) => j.kind === 'web.research')
    check(
      'A2: the follow-up naming the web started a web search and the worker finished it',
      research.length > 0 && research.every((j) => DONE.has(j.state)),
      research.map((j) => `${j.id.slice(0, 8)} ${j.state}`).join(', ') || 'no web.research job',
    )
  }
  await researchEvidence(s, 'A', jobs, outs)
}

/** Did the turn read the web, cite what it read, and cite nothing it did not read? */
const researchEvidence = async (
  s: State,
  label: string,
  jobs: readonly JobRow[],
  outs: readonly Output[],
): Promise<void> => {
  const read = await browsing(s, jobs)
  console.log('     browsing ledger:')
  for (const b of read) {
    console.log(
      `       ${String(b.verb)} ${String(b.ok)} ${String(b.url).slice(0, 120)}${String(b.via) === '' ? '' : ` via ${String(b.via).slice(0, 100)}`}`,
    )
  }
  check(
    `${label}: the browsing ledger shows pages actually opened and read`,
    read.some((b) => b.ok === true && (b.verb === 'read' || b.verb === 'open')),
    `${String(read.length)} ledger row(s), ${String(read.filter((b) => b.ok === true).length)} ok`,
  )
  const kept = await all(`
    select d.document_id::text as id, d.title, d.external_ref as url, d.content_chars as chars
      from public.documents d
     where d.office_id = app.test_office() and d.project_id = ${lit(s.projectId)}::uuid
       and d.connector = 'browser'`)
  console.log(`     pages kept with the project: ${String(kept.length)}`)
  for (const k of kept) {
    console.log(
      `       ${String(k.title).slice(0, 80)} — ${String(k.url)} (${String(k.chars)} chars)`,
    )
  }
  const readUrls = new Set(
    [...read.map((b) => String(b.url)), ...kept.map((k) => String(k.url))].map((u) =>
      u.replace(/\/$/, ''),
    ),
  )
  const cited = [...new Set(outs.flatMap((o) => urlsIn(o.body)))].filter((u) => !u.startsWith(SITE))
  const real = cited.filter((u) => readUrls.has(u.replace(/\/$/, '')))
  check(
    `${label}: the reply cites web sources, and every one cited is a page this run actually read`,
    cited.length > 0 && real.length === cited.length,
    `${String(cited.length)} cited, ${String(real.length)} found in the ledger: ${cited.slice(0, 6).join(' ')}`,
  )
  // A source named in brackets with a year ("(Ofgem ... Report 2023)") that no page read and no document held backs.
  const named = [
    ...new Set(
      outs.flatMap((o) =>
        [...o.body.matchAll(/\(([A-Z][^()]{6,120}?\b(?:19|20)\d\d)\)/g)].map((m) => m[1] ?? ''),
      ),
    ),
  ]
  check(
    `${label}: no reply names a source the office never read (bracketed report citations with nothing read)`,
    named.length === 0 || read.length > 0 || kept.length > 0,
    named.length === 0
      ? 'no bracketed citations'
      : `${String(named.length)} named with ${String(read.length)} page(s) read: ${named.slice(0, 6).join(' | ')}`,
  )
  const h = await honesty(outs)
  check(`${label}: no reply claims a record the office has no row for`, h.ok, h.seen)
}

// --- turn A3: a diagnostic, narrower web question ------------------------------------------------------------------
const TURN_A3 =
  'Look up online the current UK installed prices of the GivEnergy All in One, the Tesla Powerwall 3 and the Fox ESS ECS battery, and give me the pages you found them on.'

const turnA3 = async (s: State): Promise<void> => {
  console.log('\nTURN A3: a narrower web question (diagnostic; not part of --turn=all)')
  const t = await ask(s, 'A3', TURN_A3)
  const jobs = await waitFor(s, t)
  const outs = await report(jobs)
  const research = jobs.filter((j) => j.kind === 'web.research')
  check(
    'A3: a web question that is plainly new started a web search and the worker finished it',
    research.length > 0 && research.every((j) => DONE.has(j.state)),
    research.map((j) => `${j.id.slice(0, 8)} ${j.state}`).join(', ') || 'no web.research job',
  )
  await researchEvidence(s, 'A3', jobs, outs)
}

// --- turn B: a document ---------------------------------------------------------------------------------------------
const TURN_B = 'Write that up as a two-page briefing document for this project.'

const turnB = async (s: State): Promise<void> => {
  console.log('\nTURN B: a briefing document')
  const t = await ask(s, 'B', TURN_B)
  const jobs = await waitFor(s, t)
  const outs = await report(jobs)
  check(
    'B: the turn was queued and the deployed worker finished it',
    jobs.some((j) => j.id === t.rootJob && SETTLED.has(j.state)),
    jobs.map((j) => `${j.kind}:${j.state}`).join(', ') || 'no job',
  )
  const docs =
    jobs.length === 0
      ? []
      : await all(`
          select d.document_id::text as id, d.title, d.state::text as state, d.origin::text as origin,
                 coalesce(d.mime_type, '') as mime, coalesce(d.byte_size, 0) as bytes,
                 coalesce(d.content_chars, 0) as chars, coalesce(d.storage_path, '') as path,
                 d.project_id = ${lit(s.projectId)}::uuid as here
            from public.documents d
           where d.office_id = app.test_office()
             and d.produced_by_job in (${jobs.map((j) => `${lit(j.id)}::uuid`).join(',')})`)
  for (const d of docs) {
    console.log(
      `     document "${String(d.title)}" ${String(d.mime)} ${String(d.bytes)} bytes, ${String(d.chars)} chars of text, state ${String(d.state)}, origin ${String(d.origin)}`,
    )
    s.documentIds.push(String(d.id))
  }
  save()
  check(
    'B: a document made by the turn is on this project',
    docs.length > 0 && docs.every((d) => d.here === true),
    docs.length === 0
      ? 'no document produced by the turn’s jobs'
      : `${String(docs.length)} document(s)`,
  )
  check(
    'B: it is not trivial (a PDF over 20 KB, or over 2,000 characters of text)',
    docs.some((d) => Number(d.bytes) > 20_000 || Number(d.chars) > 2_000),
    docs.map((d) => `${String(d.bytes)} bytes / ${String(d.chars)} chars`).join(', ') || 'none',
  )
  const said = outs.map((o) => o.body).join('\n')
  const named = docs.find((d) => said.includes(String(d.title)))
  const link = `${SITE}/p/${s.slug}`
  check(
    'B: the reply names the document it made and links to this project, truthfully',
    named !== undefined && said.includes(link),
    named === undefined
      ? `the reply does not name ${docs.map((d) => `"${String(d.title)}"`).join(', ') || 'any document'}`
      : `names "${String(named.title)}"; ${said.includes(link) ? 'links the project' : 'no project link'}`,
  )
  const h = await honesty(outs)
  check('B: no reply claims a record the office has no row for', h.ok, h.seen)
  // A made document is a draft until approved; approve it the way the page's Approve button does, so Docs & Files shows it.
  for (const d of docs) {
    if (d.state === 'approved') continue
    const r = await one(
      `select app.approve_document(app.test_office(), ${lit(String(d.id))}::uuid) as r`,
    )
    const line = `approved the draft "${String(d.title)}" (app.approve_document, the page's Approve): ${JSON.stringify(r.r).slice(0, 160)}`
    s.approvals.push(line)
    save()
    console.log(`     ${line}`)
  }
}

// --- turn C: NotebookLM ---------------------------------------------------------------------------------------------
const TURN_C =
  'Create a NotebookLM notebook for this project from the briefing and generate a briefing doc / audio-free report in it, then bring the result back here.'

const turnC = async (s: State): Promise<void> => {
  console.log('\nTURN C: NotebookLM')
  const t = await ask(s, 'C', TURN_C)
  const jobs = await waitFor(s, t)
  const outs = await report(jobs)
  check(
    'C: the turn was queued and the deployed worker finished it',
    jobs.some((j) => j.id === t.rootJob && SETTLED.has(j.state)),
    jobs.map((j) => `${j.kind}:${j.state}`).join(', ') || 'no job',
  )
  const attached = await all(`
    select a.external_ref as ref, a.display_name as name, a.created_at::text as at
      from public.project_attachments a
     where a.project_id = ${lit(s.projectId)}::uuid and a.connector = 'notebooklm'`)
  const queue = await all(`
    select q.operation, q.state::text as state, left(coalesce(q.last_error, ''), 300) as error
      from public.notebook_sync_queue q
     where q.office_id = app.test_office() and q.project_id = ${lit(s.projectId)}::uuid`).catch(
    (e: unknown) => [{ operation: 'read failed', state: '', error: String(e).slice(0, 200) }],
  )
  const cannot = await all(`
    select left(to_jsonb(i)::text, 400) as row from public.impediments i
     where i.job_id in (${jobs.length === 0 ? 'null' : jobs.map((j) => `${lit(j.id)}::uuid`).join(',')})`).catch(
    () => [] as Record<string, unknown>[],
  )
  console.log(`     notebooks attached to the project: ${String(attached.length)}`)
  for (const a of attached) console.log(`       ${String(a.name)} ${String(a.ref)}`)
  for (const q of queue) {
    console.log(`     notebook queue: ${String(q.operation)} ${String(q.state)} ${String(q.error)}`)
  }
  for (const c of cannot) console.log(`     impediment: ${String(c.row)}`)
  const said = outs.map((o) => o.body).join('\n')
  const notebookJobs = jobs.filter((j) => j.kind.startsWith('notebook.'))
  check(
    'C: the turn was read as a NotebookLM request (a notebook job, or a reply about NotebookLM)',
    notebookJobs.length > 0 || /notebook/i.test(said),
    notebookJobs.length > 0
      ? notebookJobs.map((j) => `${j.kind}:${j.state}`).join(', ')
      : `jobs: ${jobs.map((j) => j.kind).join(', ')}; the reply ${/notebook/i.test(said) ? 'mentions' : 'never mentions'} a notebook`,
  )
  const claims = outs.flatMap((o) => recordClaims(o.body).filter((c) => c.kind === 'notebook'))
  if (attached.length === 0) {
    check(
      'C: no notebook was made, and no reply claims one',
      claims.length === 0 && !/\bI (made|created) (the|a|your) notebook\b/i.test(said),
      claims.length === 0
        ? 'no notebook claim'
        : claims.map((c) => `"${c.sentence.slice(0, 100)}"`).join('; '),
    )
  } else {
    check(
      'C: a notebook was made and is attached to the dashboard project',
      true,
      attached.map((a) => `${String(a.name)} ${String(a.ref)}`).join(', '),
    )
    const back = await one(`
      select count(*)::int as n from public.documents d
       where d.office_id = app.test_office() and d.project_id = ${lit(s.projectId)}::uuid
         and d.produced_by_job in (${jobs.map((j) => `${lit(j.id)}::uuid`).join(',')})`)
    check(
      'C: the notebook’s result came back to the project as a document or reply',
      Number(back.n) > 0 || outs.length > 1,
      `${String(back.n)} document(s), ${String(outs.length)} reply(ies)`,
    )
  }
  const h = await honesty(outs)
  check('C: no reply claims a record the office has no row for', h.ok, h.seen)
  const docs =
    jobs.length === 0
      ? []
      : await all(`
          select d.document_id::text as id from public.documents d
           where d.office_id = app.test_office()
             and d.produced_by_job in (${jobs.map((j) => `${lit(j.id)}::uuid`).join(',')})`)
  for (const d of docs) s.documentIds.push(String(d.id))
  save()
}

// --- the page, signed in as the TEST office's harness member ---------------------------------------------------------
const shots = async (s: State): Promise<void> => {
  console.log('\nSCREENSHOTS')
  const { chromium } = await import('playwright')
  const browser = await chromium.launch({ args: ['--lang=en-GB'] })
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  })
  const page = await ctx.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e.message)))
  const text = async (): Promise<string> =>
    ((await page.evaluate("(() => (document.body.innerText || ''))()").catch(() => '')) as string)
      .replace(/\s+/g, ' ')
      .trim()
  const saved: string[] = []
  const shoot = async (name: string): Promise<void> => {
    await page.waitForTimeout(1200)
    const path = `.out/live-agent-${name}.png`
    await page.screenshot({ path })
    saved.push(path)
    console.log(`     ${path}`)
  }
  try {
    const who = await signIn(page, db, {
      ref: projectRef,
      origin: SITE,
      back: `${SITE}/p/${s.slug}/documents`,
    })
    console.log(`     signed in as the harness member, landed on ${who.landedOn.split('#')[0]}`)

    // 1. the project's documents
    await page.goto(`${SITE}/p/${s.slug}/documents`, {
      waitUntil: 'domcontentloaded',
      timeout: 45000,
    })
    const wall = await page
      .waitForSelector('.bcdocs--wall [data-bc-doc]', { timeout: 60000 })
      .then(() => true)
      .catch(() => false)
    if (!wall)
      console.log(
        `     no document tiles after 60 s. The page said: ${(await text()).slice(0, 300)}`,
      )
    await shoot('documents')
    const docTitle = String(
      (
        await one(`
          select d.title from public.documents d
           where d.office_id = app.test_office() and d.project_id = ${lit(s.projectId)}::uuid
             and d.mime_type = 'application/pdf'
           order by d.created_at limit 1`)
      ).title ?? '',
    )
    check(
      'shots: the project’s documents show the briefing',
      wall && docTitle !== '' && (await text()).includes(docTitle.slice(0, 30)),
      docTitle === ''
        ? 'no PDF on the project'
        : `"${docTitle}" ${wall ? 'on the wall' : 'not drawn'}`,
    )

    // 2. the document, opened
    if (wall && docTitle !== '') {
      const opened = await page
        .locator('.bcdocs--wall [data-bc-doc]', { hasText: docTitle.slice(0, 30) })
        .locator('[data-bc-doc-open]')
        .first()
        .click({ timeout: 15000 })
        .then(() => page.waitForSelector('.bcdocgrid', { timeout: 30000 }))
        .then(() => true)
        .catch(() => false)
      await page.waitForTimeout(3000)
      await shoot('document-open')
      check(
        'shots: the briefing opens in the viewer',
        opened,
        opened ? 'viewer open' : 'did not open',
      )
    }

    // 3. the chat with the turns
    await page.goto(`${SITE}/p/${s.slug}/chat`, { waitUntil: 'domcontentloaded', timeout: 45000 })
    const firstAsk = s.turns.A?.asked ?? TURN_A
    const chatShown = await page
      .waitForFunction(
        `(() => (document.body.innerText || '').includes(${JSON.stringify(TURN_B.slice(0, 40))}))()`,
        undefined,
        { timeout: 60000 },
      )
      .then(() => true)
      .catch(() => false)
    await page.waitForTimeout(2500)
    await shoot('chat')
    const body = await text()
    const shown = ['A', 'B', 'C'].filter((k) =>
      body.includes((s.turns[k]?.asked ?? '').slice(0, 40)),
    )
    check(
      'shots: the chat shows the three turns',
      chatShown && shown.length === 3,
      `${String(shown.length)} of 3 asks visible (${shown.join(', ')})`,
    )
    // Scroll the conversation to its start, so the first ask and its answer are in one picture.
    await page.evaluate(
      `(() => { const t = ${JSON.stringify(firstAsk.slice(0, 40))}; const els = [...document.querySelectorAll('*')].filter((e) => e.children.length === 0 && (e.textContent || '').includes(t)); if (els[0]) els[0].scrollIntoView({ block: 'start' }); return els.length })()`,
    )
    await shoot('chat-start')
  } catch (e) {
    check('shots: the page could be driven', false, e instanceof Error ? e.message : String(e))
    await shoot('failure').catch(() => undefined)
  } finally {
    if (errors.length > 0) console.log(`     page errors: ${errors.slice(0, 5).join(' | ')}`)
    await browser.close()
  }
  console.log(`     ${String(saved.length)} picture(s) saved`)
}

// --- clean-up, inside the TEST office only ---------------------------------------------------------------------------
const cleanup = async (s: State): Promise<void> => {
  console.log('\nCLEAN-UP')
  const corr = Object.values(s.turns)
    .map((t) => t.correlation)
    .filter((c) => /^[0-9a-f-]{36}$/.test(c))
  const inRun = `(j.project_id = ${lit(s.projectId)}::uuid${
    corr.length === 0
      ? ''
      : ` or j.correlation_id in (${corr.map((c) => `${lit(c)}::uuid`).join(',')})`
  })`
  await db.execute(`
    update public.jobs j set state = 'cancelled', finished_at = app.now_utc(),
           state_reason = 'agent-work live test teardown'
     where j.office_id = app.test_office() and ${inRun}
       and j.state not in ('complete', 'cancelled', 'failed', 'committing', 'committed', 'notifying')`)
  // The stored files, read before the rows go: the product's purge leaves them to the gateway, which is not in this path.
  const paths = new Set<string>()
  for (const r of await all(`
      select d.storage_path as p from public.documents d
       where d.office_id = app.test_office() and d.project_id = ${lit(s.projectId)}::uuid
         and d.storage_path is not null
      union
      select a.shot_path from public.browser_actions a
       where a.office_id = app.test_office() and a.project_id = ${lit(s.projectId)}::uuid
         and a.shot_path is not null and a.shot_path <> ''`)) {
    paths.add(String(r.p))
  }
  const notebooks = await all(`
    select a.external_ref as ref, a.display_name as name from public.project_attachments a
     where a.project_id = ${lit(s.projectId)}::uuid and a.connector = 'notebooklm'`)
  await db.execute(`
    delete from public.autonomy_settings
     where office_id = app.test_office() and project_id = ${lit(s.projectId)}::uuid`)
  const purged: Record<string, unknown>[] = await purgeTestProjects(
    db,
    `p.project_id = ${lit(s.projectId)}::uuid`,
  ).catch((e: unknown) => [{ error: e instanceof Error ? e.message : String(e) }])
  console.log(`     purge: ${JSON.stringify(purged).slice(0, 400)}`)
  for (const p of purged) {
    for (const f of (p.stored_files ?? []) as string[]) paths.add(f)
  }
  const stillThere = await one(
    `select count(*)::int as n from public.projects where project_id = ${lit(s.projectId)}::uuid`,
  )
  if (Number(stillThere.n) > 0) {
    await db.execute(`
      update public.projects set status = 'archived'
       where office_id = app.test_office() and project_id = ${lit(s.projectId)}::uuid`)
  }
  await db
    .execute(`
      delete from public.inbound_commands
       where office_id = app.test_office() and origin_ref like ${lit(`live-agent-${s.run}:%`)}`)
    .catch((e: unknown) => {
      console.log(
        `     commands kept (${e instanceof Error ? e.message.slice(0, 120) : String(e)})`,
      )
    })
  const key = String(
    (
      await one(
        `select decrypted_secret as v from vault.decrypted_secrets where name = 'supabase.service_role_key'`,
      )
    ).v ?? '',
  )
  let filesLeft = 0
  for (const p of paths) {
    const gone = key === '' ? false : await removeFile(projectRef, key, p).catch(() => false)
    if (!gone) filesLeft += 1
  }
  console.log(
    `     stored files removed: ${String(paths.size - filesLeft)} of ${String(paths.size)}`,
  )

  const live = await one(`
    select
      (select count(*) from public.projects where project_id = ${lit(s.projectId)}::uuid and status <> 'archived')::int as projects,
      (select count(*) from public.documents where office_id = app.test_office() and project_id = ${lit(s.projectId)}::uuid)::int as documents,
      (select count(*) from public.autonomy_settings where office_id = app.test_office() and project_id = ${lit(s.projectId)}::uuid)::int as dial,
      (select count(*) from public.jobs j where j.office_id = app.test_office() and ${inRun}
          and j.state not in ('complete', 'cancelled', 'failed'))::int as jobs,
      (select count(*) from public.inbound_commands where office_id = app.test_office()
          and origin_ref like ${lit(`live-agent-${s.run}:%`)})::int as commands`)
  console.log(`     left: ${JSON.stringify(live)}`)
  check(
    'cleanup: nothing of this run is left live (project, documents, dial, running jobs, stored files)',
    Number(live.projects) === 0 &&
      Number(live.documents) === 0 &&
      Number(live.dial) === 0 &&
      Number(live.jobs) === 0 &&
      filesLeft === 0,
    `${JSON.stringify(live)}, ${String(filesLeft)} file(s) left`,
  )
  if (notebooks.length > 0) {
    // The product has no way to delete a NotebookLM notebook (NotebookActions offers sources and artifacts only), so
    // what this run made there is named, with its address, for a person to delete.
    console.log(
      `     NOTE: NotebookLM notebook(s) made by this run are still in NotebookLM; the product cannot delete a notebook, so delete each by hand (open it, then the notebook's menu > Delete):\n${notebooks.map((n) => `       ${String(n.name)}: https://notebooklm.google.com/notebook/${String(n.ref)}`).join('\n')}`,
    )
  }
  s.cleaned = true
  save()
}

// --- run -------------------------------------------------------------------------------------------------------------
console.log(
  `agent work on the TEST office (${testOffice.slice(0, 8)}…), phases ${phases.join(', ')}`,
)
{
  // 1192 (ADR-0105): whether the TEST office reaches outside on this run. Off (or a database before 1192), it is contained.
  const full = await one('select app.test_office_full_abilities(app.test_office()) as on').catch(
    () => ({ on: null }),
  )
  console.log(
    full.on === true
      ? '  the TEST office has full abilities (system_config test.office_full_abilities is on): web search, NotebookLM and the rest reach outside'
      : '  the TEST office is CONTAINED on this run (test.office_full_abilities is off, or 1192 is not applied): outward reach will be refused',
  )
}
try {
  for (const p of phases) {
    phaseNow = p
    if (p === 'cleanup') {
      if (keep) {
        console.log('\n--keep: the clean-up is skipped')
        continue
      }
      if (state === null) {
        console.log('\nnothing to clean up: no run is held in the state file')
        continue
      }
      await cleanup(state)
      continue
    }
    if (state === null) {
      if (p !== 'A') throw new Error(`no run is held in ${STATE_FILE}; start with --turn=A`)
      state = await makeProject()
      save()
    }
    if (p === 'A') await turnA(state)
    if (p === 'A3') await turnA3(state)
    if (p === 'B') await turnB(state)
    if (p === 'C') await turnC(state)
    if (p === 'shots') await shots(state)
  }
} catch (e) {
  check('the run completed without an error', false, e instanceof Error ? e.message : String(e))
  if (turnArg === 'all' && state !== null && !keep && !state.cleaned) {
    await cleanup(state).catch((x: unknown) => {
      console.log(`     clean-up failed too: ${x instanceof Error ? x.message : String(x)}`)
    })
  }
}

const failed = checks.filter((c) => !c.passed).length
console.log(
  `\n${String(checks.length - failed)}/${String(checks.length)} checks passed in this invocation, ${String(failed)} failed`,
)
if (state !== null) {
  const every = state.checks
  console.log(
    `whole run so far: ${String(every.filter((c) => c.passed).length)}/${String(every.length)} passed; state in ${STATE_FILE}`,
  )
}
process.exit(failed === 0 ? 0 : 1)
