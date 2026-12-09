/**
 * #515 (migrations 1170, 1171, 1172): a plan's Slack post, Notion page and NotebookLM note are written only after his
 * yes to exactly that content in exactly that place, only in the dashboard project's own attachment, and at most once.
 *
 *   npx tsx scripts/isolated/plan-writes-515.ts <replica-db>
 *
 * The REAL step compiler (`compile`), policy (`mayAct` -> `app.authorize_effect`), blocker writer and answer
 * (`app.hq_answer_blocker`), the REAL delivery path (`app.claim_delivery`, `app.delivery_refusal`, `public.deliveries`)
 * and the REAL Notion writer's ledger (`public.documents`), against an isolated replica. Slack and Notion themselves are
 * stand-ins at the provider seam (`fetch`), which record every request, so "nothing went out" is read from what went
 * out. Office A is the operator office and office B the TEST office.
 *
 *   - the registry rows name the plan executors (red on a clone without 1170 and 1171, green with them);
 *   - the channel and the Notion home are read from the project in the claimed job's office: B's channel, B's database
 *     and a channel of A's project in B's workspace are never chosen;
 *   - nothing is claimed, posted or written before his yes, even at the dial setting that lets work act;
 *   - his yes to the exact words posts them once through `public.deliveries`; the same step again posts nothing;
 *   - changed words re-ask, and write nothing;
 *   - the same for a Notion page, whose second run finds the page the job already wrote;
 *   - the same for a NotebookLM note, claimed in `job_steps` (`app.step_begin`) before the writer is called, whose
 *     second run finds the finished claim; and a write the writer never confirmed leaves the claim open, so the next
 *     run is parked for a person (`park`), never written again.
 */
import {
  compile,
  consentFingerprint,
  NOTEBOOK_OPTIONS,
  NOTEBOOK_UNDO,
  NOTION_OPTIONS,
  SLACK_OPTIONS,
} from '../../src/agents/perform.ts'
import { projectNotebook } from '../../src/agents/plan-note.ts'
import { projectNotionHome } from '../../src/notion/plan-page.ts'
import { projectChannel } from '../../src/slack/plan-post.ts'
import { realTurn } from './fixtures-approvals.ts'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'x515')
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const rows = async (sql: string) => (await db.execute(sql)).rows as Record<string, unknown>[]
const one = async (sql: string) => (await rows(sql))[0] ?? {}
let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail: string) => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} - ${detail}`)
}
const run = Date.now().toString(36)
const tag = run.toUpperCase().replace(/[^A-Z0-9]/g, '')
const WRITER = 'https://notebook-writer.isolated.test/act'
let writerUp = true

// ---- the provider seam: every request to Slack or Notion is recorded and answered by a stand-in ---------------------
const went: { url: string; method: string; body: string }[] = []
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input)
  went.push({ url, method: init?.method ?? 'GET', body: String(init?.body ?? '') })
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 })
  if (url === 'https://slack.com/api/chat.postMessage')
    return json({ ok: true, ts: `1700000000.${String(went.length).padStart(6, '0')}` })
  if (url.startsWith('https://api.notion.com/v1/data_sources/')) {
    return json({ object: 'data_source', properties: { Name: { type: 'title', title: {} } } })
  }
  if (url === 'https://api.notion.com/v1/pages' && init?.method === 'POST') {
    return json({ object: 'page', id: `page-${run}-${String(went.length)}`, url: '' })
  }
  if (url === WRITER && init?.method === 'POST') {
    // The connection dropping after the request left is the ambiguous case: it may or may not have been written.
    if (!writerUp) throw new TypeError('fetch failed: the connection dropped')
    return json({ ok: true, note_id: `note-${run}-${String(went.length)}` })
  }
  return new Response(JSON.stringify({ ok: false, error: 'not_here' }), { status: 404 })
}) as typeof fetch
const posts = () => went.filter((r) => r.url.endsWith('/chat.postMessage')).length
const pages = () => went.filter((r) => r.url.endsWith('/pages') && r.method === 'POST').length
const notes = () => went.filter((r) => r.url === WRITER).length
const claims = async (j: string) =>
  rows(
    `select step, effect_kind, finished_at is not null as finished from public.job_steps
      where job_id = ${lit(j)}::uuid and step like 'plan-note:%'`,
  )

const A = String((await one('select app.operator_office() as o')).o)
const B = String((await one('select app.test_office() as o')).o)
check(
  'two distinct offices to compare',
  A !== 'null' && B !== 'null' && A !== B,
  `A ${A.slice(0, 8)}, B ${B.slice(0, 8)}`,
)

// ---- 1. the registry names the plan executors (1170, 1171) ----------------------------------------------------------
{
  const r = await rows(
    `select tool, delivered_by from public.tool_permissions where tool in ('slack.post', 'notion.write') order by tool`,
  )
  const by = Object.fromEntries(r.map((x) => [String(x.tool), String(x.delivered_by ?? '')]))
  check(
    'slack.post names its plan executor and the delivery path (1170)',
    String(by['slack.post']).includes('src/agents/perform.ts') &&
      String(by['slack.post']).includes('app.claim_delivery'),
    String(by['slack.post']).slice(0, 90),
  )
  check(
    'notion.write names its plan executor (1171)',
    String(by['notion.write']).includes('src/agents/perform.ts'),
    String(by['notion.write']).slice(0, 90),
  )
}

// ---- fixtures: one project in each office, each with its own channel and Notion home ------------------------------
const project = async (office: string, t: string): Promise<string> =>
  String(
    (
      await one(`insert into public.projects (office_id, slug, name, purpose, status)
                 values (${lit(office)}::uuid, ${lit(`p515-${t}-${run}`)}, ${lit(`Proof 515 ${t} ${run}`)}, 'proof', 'paused')
                 returning project_id`)
    ).project_id,
  )
const pA = await project(A, 'a')
const pB = await project(B, 'b')
await db.execute(
  `insert into public.autonomy_settings (office_id, project_id, level, set_by, reason)
   values (${lit(A)}::uuid, ${lit(pA)}::uuid, 'act', 'grant', 'plan-writes-515: the dial lets work act')`,
)
const teamA = `TA${tag}`.padEnd(10, '0').slice(0, 12)
const teamB = `TB${tag}`.padEnd(10, '0').slice(0, 12)
const chanA = `CA${tag}`.padEnd(9, '0').slice(0, 12)
const chanB = `CB${tag}`.padEnd(9, '0').slice(0, 12)
const chanAinB = `CX${tag}`.padEnd(9, '0').slice(0, 12)
await db.execute(
  `insert into public.slack_workspaces (team_id, team_name, bot_user_id, office_id)
   values (${lit(teamA)}, 'proof a', 'U0515BOTA', ${lit(A)}::uuid), (${lit(teamB)}, 'proof b', 'U0515BOTB', ${lit(B)}::uuid)`,
)
await db.execute(
  `insert into public.slack_channel_map (channel_id, team_id, project_id, channel_name, active)
   values (${lit(chanA)}, ${lit(teamA)}, ${lit(pA)}::uuid, 'proof-a', true),
          (${lit(chanB)}, ${lit(teamB)}, ${lit(pB)}::uuid, 'proof-b', true)`,
)
{
  // A channel of A's project in B's workspace cannot even be recorded (0884), so it can never be chosen.
  const crossed = await db
    .execute(
      `insert into public.slack_channel_map (channel_id, team_id, project_id, channel_name, active)
       values (${lit(chanAinB)}, ${lit(teamB)}, ${lit(pA)}::uuid, 'proof-a-in-b', true)`,
    )
    .then(
      () => 'stored',
      (e: unknown) => String((e as Error).message).slice(0, 90),
    )
  check(
    "a channel of A's project in B's workspace is refused by the schema itself",
    crossed !== 'stored',
    crossed,
  )
}
const secret = String(
  (
    await one(
      `insert into vault.secrets (name, secret) values (${lit(`isolated.515.${run}`)}, 'isolated-fake-slack-token') returning id::text as id`,
    )
  ).id,
)
await db.execute(
  `insert into public.slack_app_credentials (office_id, slack_app_id, team_id, app_name, bot_token_ref)
   values (${lit(A)}::uuid, ${lit(`A0${tag}`.slice(0, 11))}, ${lit(teamA)}, 'plan-writes-515', ${lit(secret)}::uuid)`,
)
await db.execute(
  `update public.knowledge_connectors set enabled = true, disabled_reason = null where connector = 'notion'`,
)
await db.execute(
  `insert into public.project_attachments (project_id, connector, external_ref, display_name, role, artifact_kind)
   values (${lit(pA)}::uuid, 'notion', ${lit(`ds-a-${run}`)}, 'Proof A docs', 'home', 'document'),
          (${lit(pB)}::uuid, 'notion', ${lit(`ds-b-${run}`)}, 'Proof B docs', 'home', 'document')`,
)
// Active only once each has somewhere real to read from and write to (ADR-0014).
await db.execute(
  `update public.projects set status = 'active' where project_id in (${lit(pA)}::uuid, ${lit(pB)}::uuid)`,
)
await db.execute(
  `insert into vault.secrets (name, secret) values ('notion.integration_token', 'isolated-fake-notion-token')
   on conflict do nothing`,
)
/*
  Work that came through a production door (a dashboard turn, enqueued the way the adapter enqueues it), so the
  delivery policy lets it act outside: a job inserted by hand is rightly refused as having no known origin. The step's
  project is passed to `compile` as the planner's job passes it; the job's own office is what every read is scoped to.
*/
const job = async (_p: string): Promise<string> =>
  (await realTurn(db, { channel: 'teamhq', text: `plan-writes-515 ${run} ${crypto.randomUUID()}` }))
    .job

// ---- 2. the place is the project's own, in the claimed job's office ------------------------------------------------
{
  const j = await job(pA)
  const mine = await projectChannel(db as never, j, pA)
  check(
    "A's work reads A's project's own channel, in A's own workspace",
    'channelId' in mine && mine.channelId === chanA && mine.teamId === teamA,
    JSON.stringify(mine).slice(0, 120),
  )
  const theirs = await projectChannel(db as never, j, pB)
  check(
    "A's work naming B's project finds no channel (B's channel is not A's to post in)",
    'why' in theirs,
    JSON.stringify(theirs).slice(0, 120),
  )
  const home = await projectNotionHome(db as never, j, pA)
  check(
    "A's work reads A's project's own Notion home",
    'dataSource' in home && home.dataSource === `ds-a-${run}`,
    JSON.stringify(home).slice(0, 120),
  )
  const otherHome = await projectNotionHome(db as never, j, pB)
  check(
    "A's work naming B's project finds no Notion home",
    'why' in otherHome,
    JSON.stringify(otherHome).slice(0, 120),
  )
}

const WORDS = `The venue has moved to the Corn Exchange (${run}).`
const REQUEST = 'tell the project the venue has moved'
const planOf = (capability: string) => ({
  goal: REQUEST,
  steps: [
    {
      id: 's1',
      capability: 'draft.create',
      why: 'write the note',
      needs: [],
      specialist: null,
      audience: 'office',
    },
    {
      id: 's2',
      capability,
      why: capability === 'slack.post' ? 'tell the channel' : `Venue change ${run}`,
      needs: ['s1'],
      specialist: null,
      audience: 'office',
    },
  ],
  unreachable: [],
  refused: [],
  how: 'model',
})
const done = (words: string) => ({
  's1:draft.create': { capability: 'draft.create', found: true, ids: [], saw: words },
})
const stepFor = (j: string, capability: string) =>
  compile(planOf(capability) as never, db as never, j, pA, REQUEST)[1]
const blockerFor = async (j: string, fp: string) =>
  one(
    `select blocker_id::text as id, why_needed, approval_options from public.blockers
      where job_id = ${lit(j)}::uuid and action_fingerprint = ${lit(fp)} order by created_at desc limit 1`,
  )
const answerYes = async (b: string, yes: string) =>
  one(
    `select app.hq_answer_blocker(${lit(A)}::uuid, ${lit(b)}::uuid, ${lit(yes)}, 'grant')::text as r`,
  )
const deliveries = async (j: string) =>
  rows(
    `select target_ref, state::text as state, dedupe_key from public.deliveries where job_id = ${lit(j)}::uuid`,
  )

// ---- 3. slack.post ----------------------------------------------------------------------------------------------------
{
  const j = await job(pA)
  const step = stepFor(j, 'slack.post')
  const first = await step?.run(done(WORDS) as never)
  const fp = await consentFingerprint(
    { step: planOf('slack.post').steps[1] as never, projectId: pA, request: REQUEST },
    { team: teamA, channel: chanA, text: WORDS },
  )
  const b = await blockerFor(j, fp)
  check(
    'slack.post asks first, at the dial setting that lets work act: a question bound to the exact words and channel',
    first?.pause?.reason === 'awaiting_approval' &&
      typeof b.id === 'string' &&
      String(b.why_needed).includes(WORDS) &&
      String(b.why_needed).includes('#proof-a'),
    `${String(first?.pause?.reason)}; blocker ${String(b.id ?? 'none').slice(0, 8)}`,
  )
  check(
    'nothing was claimed or posted before his yes',
    (await deliveries(j)).length === 0 && posts() === 0,
    `deliveries ${String((await deliveries(j)).length)}, posts ${String(posts())}`,
  )
  await answerYes(String(b.id), SLACK_OPTIONS[0])
  const second = await step?.run(done(WORDS) as never)
  const after = await deliveries(j)
  check(
    'his yes to the exact words posts them once, through public.deliveries, to his project’s own channel',
    (second?.outcome as { found?: boolean } | undefined)?.found === true &&
      after.length === 1 &&
      after[0]?.target_ref === chanA &&
      after[0]?.state === 'sent' &&
      posts() === 1 &&
      JSON.parse(went.find((r) => r.url.endsWith('/chat.postMessage'))?.body ?? '{}').text ===
        WORDS,
    `${JSON.stringify(after)} posts ${String(posts())} ${String((second?.outcome as { impediment?: string } | undefined)?.impediment ?? '')}`,
  )
  const third = await step?.run(done(WORDS) as never)
  check(
    'the same step with the same words again posts nothing: the delivery is already sent',
    (third?.outcome as { already?: boolean } | undefined)?.already === true &&
      (await deliveries(j)).length === 1 &&
      posts() === 1,
    `posts ${String(posts())}`,
  )
  const changed = await step?.run(done(`${WORDS} Actually, it has not.`) as never)
  check(
    'changed words re-ask, and nothing more is posted',
    changed?.pause?.reason === 'awaiting_approval' &&
      (await deliveries(j)).length === 1 &&
      posts() === 1,
    `${String(changed?.pause?.reason)}; posts ${String(posts())}`,
  )
}

// ---- 4. notion.write --------------------------------------------------------------------------------------------------
{
  const j = await job(pA)
  const step = stepFor(j, 'notion.write')
  const first = await step?.run(done(WORDS) as never)
  const fp = await consentFingerprint(
    { step: planOf('notion.write').steps[1] as never, projectId: pA, request: REQUEST },
    { database: `ds-a-${run}`, title: `Venue change ${run}`, body: WORDS },
  )
  const b = await blockerFor(j, fp)
  check(
    'notion.write asks first: a question bound to the exact page, naming the database and how to undo it',
    first?.pause?.reason === 'awaiting_approval' &&
      typeof b.id === 'string' &&
      String(b.why_needed).includes(WORDS) &&
      String(b.why_needed).includes('Proof A docs') &&
      String(b.why_needed).includes('trash'),
    `${String(first?.pause?.reason)}; blocker ${String(b.id ?? 'none').slice(0, 8)}`,
  )
  check('nothing reached Notion before his yes', pages() === 0, `pages ${String(pages())}`)
  await answerYes(String(b.id), NOTION_OPTIONS[0])
  const second = await step?.run(done(WORDS) as never)
  const filed = await rows(
    `select external_ref, origin::text as origin from public.documents
      where produced_by_job = ${lit(j)}::uuid and connector = 'notion' and office_id = ${lit(A)}::uuid`,
  )
  const create = went.find((r) => r.url.endsWith('/pages') && r.method === 'POST')
  check(
    'his yes writes one new page into his project’s own database, recorded as the office’s own work',
    (second?.outcome as { found?: boolean } | undefined)?.found === true &&
      pages() === 1 &&
      JSON.parse(create?.body ?? '{}').parent?.data_source_id === `ds-a-${run}` &&
      filed.length === 1 &&
      filed[0]?.origin === 'made',
    `${JSON.stringify(filed)} pages ${String(pages())} ${String((second?.outcome as { impediment?: string } | undefined)?.impediment ?? '')}`,
  )
  const third = await step?.run(done(WORDS) as never)
  check(
    'the same step again finds the page this job wrote and writes nothing more',
    (third?.outcome as { already?: boolean } | undefined)?.already === true && pages() === 1,
    `pages ${String(pages())}`,
  )
  const changed = await step?.run(done(`${WORDS} And parking is free.`) as never)
  check(
    'changed words re-ask, and nothing more is written',
    changed?.pause?.reason === 'awaiting_approval' && pages() === 1,
    `${String(changed?.pause?.reason)}; pages ${String(pages())}`,
  )
  check(
    'no request to Notion edited, moved or archived anything',
    went.every(
      (r) => !(r.url.includes('notion.com') && (r.method === 'PATCH' || r.method === 'DELETE')),
    ),
    went
      .map((r) => `${r.method} ${r.url.replace(/^https:\/\//, '')}`)
      .join(', ')
      .slice(0, 160),
  )
}

// ---- 5. notebook.write (1172) -----------------------------------------------------------------------------------------
{
  const r = await one(
    `select delivered_by from public.tool_permissions where tool = 'notebook.write'`,
  )
  check(
    'notebook.write names its plan executor (1172)',
    String(r.delivered_by ?? '').includes('src/agents/perform.ts'),
    String(r.delivered_by ?? '').slice(0, 90),
  )
  // The writer is a stand-in on this replica: its address is one the provider seam answers, never the real one.
  await db.execute(
    `update public.system_config set value = to_jsonb(${lit(WRITER)}::text) where key = 'notebook.writer_url'`,
  )
  await db.execute(
    `insert into vault.secrets (name, secret)
     values ('notebook.storage_state', 'isolated-fake-jar'), ('notebook.reader_secret', 'isolated-fake-writer-secret')
     on conflict do nothing`,
  )
  await db.execute(
    `insert into public.project_attachments (project_id, connector, external_ref, display_name, role, ref_kind)
     values (${lit(pA)}::uuid, 'notebooklm', ${lit(`nb-a-${run}`)}, 'Proof A notebook', 'source', 'notebook'),
            (${lit(pB)}::uuid, 'notebooklm', ${lit(`nb-b-${run}`)}, 'Proof B notebook', 'source', 'notebook')`,
  )
  const j = await job(pA)
  const mine = await projectNotebook(db as never, j, pA)
  const theirs = await projectNotebook(db as never, j, pB)
  check(
    "A's work reads A's project's own notebook, and naming B's project finds none",
    'id' in mine && mine.id === `nb-a-${run}` && 'why' in theirs,
    `${JSON.stringify(mine)} ${JSON.stringify(theirs)}`.slice(0, 140),
  )
  const step = stepFor(j, 'notebook.write')
  const first = await step?.run(done(WORDS) as never)
  const fp = await consentFingerprint(
    { step: planOf('notebook.write').steps[1] as never, projectId: pA, request: REQUEST },
    { notebook: `nb-a-${run}`, title: `Venue change ${run}`, body: WORDS },
  )
  const b = await blockerFor(j, fp)
  check(
    'notebook.write asks first: a question bound to the exact note, naming the notebook and how to undo it',
    first?.pause?.reason === 'awaiting_approval' &&
      typeof b.id === 'string' &&
      String(b.why_needed).includes(WORDS) &&
      String(b.why_needed).includes('Proof A notebook') &&
      String(b.why_needed).includes(NOTEBOOK_UNDO),
    `${String(first?.pause?.reason)}; blocker ${String(b.id ?? 'none').slice(0, 8)}`,
  )
  check(
    'nothing was claimed in job_steps or sent to NotebookLM before his yes',
    notes() === 0 && (await claims(j)).length === 0,
    `notes ${String(notes())}, claims ${String((await claims(j)).length)}`,
  )
  await answerYes(String(b.id), NOTEBOOK_OPTIONS[0])
  const second = await step?.run(done(WORDS) as never)
  const sent = JSON.parse(went.find((x) => x.url === WRITER)?.body ?? '{}') as {
    action?: string
    args?: Record<string, unknown>
  }
  const after = await claims(j)
  check(
    'his yes writes one new note into his project’s own notebook, claimed and finished in job_steps',
    (second?.outcome as { found?: boolean } | undefined)?.found === true &&
      notes() === 1 &&
      sent.action === 'create_note' &&
      sent.args?.notebook_id === `nb-a-${run}` &&
      sent.args?.content === WORDS &&
      after.length === 1 &&
      after[0]?.effect_kind === 'external' &&
      after[0]?.finished === true,
    `${JSON.stringify(after)} notes ${String(notes())} ${String((second?.outcome as { impediment?: string } | undefined)?.impediment ?? '')}`,
  )
  const third = await step?.run(done(WORDS) as never)
  check(
    'the same step again finds its finished claim and writes nothing more',
    (third?.outcome as { already?: boolean } | undefined)?.already === true && notes() === 1,
    `notes ${String(notes())}`,
  )
  const changed = await step?.run(done(`${WORDS} And bring a coat.`) as never)
  check(
    'changed words re-ask, and nothing more is written',
    changed?.pause?.reason === 'awaiting_approval' && notes() === 1,
    `${String(changed?.pause?.reason)}; notes ${String(notes())}`,
  )

  // A write NotebookLM never answered: the claim stays open, so the next run is parked for a person, never repeated.
  const k = await job(pA)
  const unsure = stepFor(k, 'notebook.write')
  await unsure?.run(done(WORDS) as never)
  const kb = await blockerFor(k, fp)
  await answerYes(String(kb.id), NOTEBOOK_OPTIONS[0])
  writerUp = false
  const lost = await unsure?.run(done(WORDS) as never)
  writerUp = true
  const tried = notes()
  const again = await unsure?.run(done(WORDS) as never)
  const open = await claims(k)
  check(
    'a write NotebookLM did not confirm leaves its claim open, and the next run parks instead of writing again',
    String((lost?.outcome as { impediment?: string } | undefined)?.impediment ?? '').includes(
      'did not say whether',
    ) &&
      open.length === 1 &&
      open[0]?.finished === false &&
      again?.pause?.reason === 'needs_reconciliation' &&
      notes() === tried,
    `${JSON.stringify(open)} ${String(again?.pause?.reason)} notes ${String(notes())}`,
  )
}

console.log(`\n${String(passed)}/${String(passed + failed)} passed`)
process.exit(failed === 0 ? 0 : 1)
