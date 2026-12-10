/**
 * "Pull the to-dos out of this document" works end to end, and only where it may (task.extract, ADR-0099).
 *
 *   npx tsx scripts/isolated/task-extract.ts <replica-db>
 *   GATE_PREFIX=ad npx tsx scripts/gate/run.ts --tier extended --only task-extract
 *
 * docs/testing/capability-levels.md rated `task.extract` L2: a deterministic test and nothing else. This drives it the
 * way a person reaches it, on a marked local replica: the REAL Telegram webhook takes his message, the REAL worker runs
 * the REAL instruction and extraction handlers, and the reply goes through the REAL delivery path to a recording fake of
 * Telegram's API. The one stand-in is the MODEL (the real ProviderRouter over a scripted fetch): it answers the
 * extraction prompt with the action items a document contains, keyed on a word in the document, so what is proven is
 * the office's plumbing and its rules, never a model's judgement (real-model-acceptance.ts is where that is exercised).
 *
 *   T1  a document with three clear action items: exactly three to-dos, on the right project, carrying the job, with
 *       the dates the document gives; the reply names them and their dates, and the record-claims check has nothing to
 *       take out of it
 *   T2  a document with nothing to do: no to-do, and the reply says so
 *   T3  the same document again: nothing is added twice, and the reply says they are already there
 *   T4  undo: app.undo_tasks_from_job takes the batch back, and the offer the reply stands on names that job
 *   T5  another office's document cannot be extracted, by name or by id; the office's own "Extract tasks" action reads
 *       exactly the document it was pressed on (positive control for the id path)
 *   T6  the approval rule: "Watch only" adds nothing and records why; the same request at "Ask me first" proceeds; a
 *       specialist who holds task.extract (ADR-0090) is answered by the dial in the same way
 *
 * Replica only; the guard refuses anything else.
 */
import { honestAboutRecords } from '../../src/agents/record-claims.ts'
import { recordEvidenceFrom, recordEvidenceSql } from '../../src/agents/record-evidence.ts'
import { combinedNotifier } from '../../src/channels/notify.ts'
import { replyChannel } from '../../src/channels/reply.ts'
import { extractTasksHandler } from '../../src/handlers/extract-tasks.ts'
import { instructionHandler } from '../../src/handlers/instruction.ts'
import { drain, type Handler, type Reviewer } from '../../src/jobs/worker.ts'
import { ProviderRouter } from '../../src/providers/router.ts'
import { isolated } from './guard.ts'
import { BOT, CHAT, registerBot } from './real-telegram.ts'
import { startTelegramDoor } from './telegram-door.ts'

const dbName = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'post'
const db = await isolated(dbName)
const run = Date.now().toString(36)
const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
type Row = Record<string, unknown>
const rows = async (sql: string): Promise<Row[]> => (await db.execute(sql)).rows as Row[]
const one = async (sql: string): Promise<Row> => (await rows(sql))[0] ?? {}
const num = async (sql: string): Promise<number> => Number((await one(sql)).n ?? -1)
const json = (v: unknown): Record<string, unknown> =>
  (typeof v === 'string' ? JSON.parse(v) : (v ?? {})) as Record<string, unknown>
const rnd = (): number => Math.floor(Math.random() * 9_000_000) + 1_000_000

let total = 0
let failed = 0
let section = '-'
const check = (what: string, ok: boolean, detail = ''): boolean => {
  total += 1
  if (!ok) failed += 1
  console.log(
    `${ok ? 'PROVEN' : 'FAILED'} ${section}: ${what}${detail === '' ? '' : ` - ${detail}`}`,
  )
  return ok
}
const part = (id: string, title: string): void => {
  section = id
  console.log(`\n=== ${id}: ${title}`)
}

// ---- the documents, and the scripted model that reads them ----------------------------------------------------------
const KICKOFF = `Kickoff minutes ${run}`
const KICKOFF_TEXT =
  'Kickoff meeting, 9 December 2026. Present: Grant, Marco, Ruby. ' +
  'ACTIONS: Marco to send the signed venue contract by 15 January 2027. ' +
  'Ruby to book the caterer tasting by 22 January 2027. ' +
  'Grant to draft the guest list. Next meeting in the new year.'
const KICKOFF_TASKS = [
  { title: `Send the signed venue contract ${run}`, due_on: '2027-01-15' },
  { title: `Book the caterer tasting ${run}`, due_on: '2027-01-22' },
  { title: `Draft the guest list ${run}` },
]
const STATUS = `Status note ${run}`
const STATUS_TEXT =
  'Status, 8 December 2026. The venue is confirmed and paid. The caterer is confirmed. Nothing is outstanding this week.'
const SUPPLIER = `Supplier call notes ${run}`
const SUPPLIER_TEXT =
  'Call with the florist. ACTIONS: confirm the table count; send the colour palette.'
const SUPPLIER_TASKS = [
  { title: `Confirm the table count ${run}` },
  { title: `Send the colour palette ${run}` },
]
const RIVAL = `Rival minutes ${run}`
const RIVAL_TOKEN = `zephyrquill${run}`
const RIVAL_TEXT = `Another office's minutes. ACTIONS: wire the ${RIVAL_TOKEN} deposit; call their accountant.`

const extractUsers: string[] = []
const scriptedFetch = (async (_url: string, init: { body: string }): Promise<Response> => {
  const body = JSON.parse(init.body) as {
    model: string
    messages: { role: string; content: string }[]
  }
  const system = body.messages.find((m) => m.role === 'system')?.content ?? ''
  const user = body.messages
    .filter((m) => m.role === 'user')
    .map((m) => m.content)
    .join('\n')
  let reply = '{}'
  if (system.startsWith('You find the things that need DOING inside a document')) {
    extractUsers.push(user)
    reply = user.includes('ACTIONS: Marco')
      ? JSON.stringify({ tasks: KICKOFF_TASKS })
      : user.includes('florist')
        ? JSON.stringify({ tasks: SUPPLIER_TASKS })
        : user.includes(RIVAL_TOKEN)
          ? JSON.stringify({ tasks: [{ title: `Wire the deposit ${run}` }] })
          : '{"tasks":[]}'
  } else if (
    system.startsWith('You decide whether a new request is asking for work that is ALREADY')
  ) {
    reply = 'NONE'
  }
  return new Response(
    JSON.stringify({
      model: body.model,
      choices: [{ message: { content: reply } }],
      usage: { cost: 0, prompt_tokens: 11, completion_tokens: 7 },
    }),
    { status: 200 },
  )
}) as unknown as typeof fetch

// ---- the office, its projects, and a second office ---------------------------------------------------------------
await registerBot(db)
const op = String((await one(`select app.operator_office()::text as o`)).o)
const mkProject = async (office: string, name: string, dial: string): Promise<string> => {
  const v = json(
    (
      await one(
        `select app.hq_create_project(${lit(office)}::uuid, ${lit(name)}, 'upload', ${lit(`te-${name.replace(/\W+/g, '-')}`)}, ${lit(name)}, true) as v`,
      )
    ).v,
  )
  const id = String(v.project_id)
  await db.execute(
    `insert into public.autonomy_settings (office_id, project_id, level, set_by, reason)
     values (${lit(office)}::uuid, ${lit(id)}::uuid, ${lit(dial)}, 'grant', 'task-extract proof')`,
  )
  return id
}
const addDoc = async (
  office: string,
  project: string,
  title: string,
  content: string,
): Promise<string> =>
  String(
    (
      await one(`insert into public.documents
        (office_id, project_id, title, content, content_fingerprint, content_chars, fetched_at, origin, state)
        values (${lit(office)}::uuid, ${lit(project)}::uuid, ${lit(title)}, ${lit(content)},
                encode(extensions.digest(${lit(content)}, 'sha256'), 'hex'), ${String(content.length)}, now(), 'yours', 'approved')
        returning document_id::text as id`)
    ).id,
  )

const P = await mkProject(op, `Harbour wedding ${run}`, 'suggest')
await addDoc(op, P, KICKOFF, KICKOFF_TEXT)
await addDoc(op, P, STATUS, STATUS_TEXT)
const supplierDoc = await addDoc(op, P, SUPPLIER, SUPPLIER_TEXT)
const WATCH = await mkProject(op, `Watch only ${run}`, 'observe')
await addDoc(op, WATCH, KICKOFF, KICKOFF_TEXT)

const email = `extract-b-${run}@example.invalid`
await db.execute(`insert into auth.users (id, email) values (gen_random_uuid(), ${lit(email)})`)
const B = String(
  json(
    (
      await one(
        `select app.provision_person_office('Office B', ${lit(email)}, ${lit(`xb-${run}`)}) as r`,
      )
    ).r,
  ).office_id,
)
const PB = await mkProject(B, `Office B project ${run}`, 'suggest')
const rivalDoc = await addDoc(B, PB, RIVAL, RIVAL_TEXT)

// ---- the doors, the worker, and Telegram's API recorded ---------------------------------------------------------
const tgDoor = await startTelegramDoor(db, BOT)
const tgSent: string[] = []
const edgeFetch = globalThis.fetch
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input)
  const m = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)/.exec(url)
  if (m === null) return edgeFetch(input, init)
  const payload = JSON.parse(String(init?.body ?? '{}')) as { text?: string }
  if (m[2] === 'sendMessage') tgSent.push(String(payload.text ?? ''))
  return new Response(JSON.stringify({ ok: true, result: { message_id: 7000 + tgSent.length } }), {
    status: 200,
  })
}) as typeof fetch

const router = new ProviderRouter(db, 'k', scriptedFetch, 4, { requestTimeoutMs: 2_000 })
const review: Reviewer = async () => ({ status: 'approved', notes: 'task-extract proof' })
const handlers: Handler[] = [
  instructionHandler({ db, router }),
  extractTasksHandler({ db, router }),
]
const notify = combinedNotifier([replyChannel(db)], db)
let tickNo = 0
const tick = async () =>
  drain(db, `te-${run}-${String(++tickNo)}`, handlers, review, 25, {
    notify,
    canTranscribe: false,
    canSubprocess: false,
  })
const corr = (root: string): string =>
  `(select correlation_id from public.jobs where job_id = ${lit(root)}::uuid)`
const LIVE = `('queued','running','retrying','committing','committed','notifying','output_created','quality_review','waiting_external')`
const settle = async (root: string): Promise<void> => {
  for (let i = 0; i < 14; i += 1) {
    await db.execute(`delete from public.provider_health`)
    await db.execute(
      `update public.jobs set not_before = app.now_utc() - interval '1 second'
        where correlation_id = ${corr(root)} and state in ('retrying', 'queued')`,
    )
    const done = await tick()
    const live = await num(
      `select count(*)::int as n from public.jobs where correlation_id = ${corr(root)} and state in ${LIVE}`,
    )
    if (done.length === 0 && live === 0) return
  }
}
const scope = async (project: string): Promise<void> => {
  await db.execute(
    `insert into public.project_switches (office_id, scope_kind, scope_ref, project_id, switched_by, reason)
     values (${lit(op)}::uuid, 'telegram_chat', ${lit(CHAT)}, ${lit(project)}::uuid, 'grant', 'task-extract scope')`,
  )
}

interface Turn {
  root: string
  child: string
  childState: string
  sent: string[]
  reply: string
}
/** One message from his Telegram chat, worked to the end; what came back, and the extraction child it started. */
const say = async (project: string, text: string): Promise<Turn> => {
  await scope(project)
  const mark = tgSent.length
  const r = await tgDoor.post({
    update_id: rnd(),
    message: {
      message_id: rnd(),
      date: Math.floor(Date.now() / 1000),
      chat: { id: Number(CHAT), type: 'private' },
      from: { id: Number(CHAT) },
      text,
    },
  })
  const root = String(r.body.queued ?? '')
  if (root === '' || root === 'undefined') throw new Error(`the door queued nothing for: ${text}`)
  await settle(root)
  const child = await one(
    `select job_id::text as id, state from public.jobs
      where correlation_id = ${corr(root)} and kind = 'office.extract_tasks' order by created_at desc limit 1`,
  )
  const childId = String(child.id ?? '')
  const reply =
    childId === ''
      ? ''
      : String(
          (await one(`select body from public.outputs where job_id = ${lit(childId)}::uuid`))
            .body ?? '',
        )
  return {
    root,
    child: childId,
    childState: String(child.state ?? ''),
    sent: tgSent.slice(mark),
    reply,
  }
}
const tasksOf = async (job: string): Promise<Row[]> =>
  job === ''
    ? []
    : rows(
        `select title, due_on::text as due, project_id::text as project, office_id::text as office
           from public.tasks where job_id = ${lit(job)}::uuid order by created_at, title`,
      )
const openTitled = async (project: string, prefix: string): Promise<number> =>
  num(
    `select count(*)::int as n from public.tasks
      where project_id = ${lit(project)}::uuid and state <> 'cancelled' and title like ${lit(`${prefix}%`)}`,
  )

// =====================================================================================================================
part('T1', 'a document with three clear action items, asked for in a sentence on Telegram')
const first = await say(P, `Pull the to-dos out of the ${KICKOFF}`)
const made1 = await tasksOf(first.child)
check(
  'the sentence reaches office.extract_tasks, and the job completes',
  first.child !== '' && first.childState === 'complete',
  `${first.child.slice(0, 8)} ${first.childState}`,
)
check(
  'exactly three to-dos, all carrying that job',
  made1.length === 3,
  made1.map((t) => String(t.title)).join(' | '),
)
check(
  'all three on the project the chat is in, in this office',
  made1.length === 3 && made1.every((t) => t.project === P && t.office === op),
)
check(
  'with the dates the document gives, and none invented for the one it does not',
  JSON.stringify(made1.map((t) => t.due ?? null).sort()) ===
    JSON.stringify(['2027-01-15', '2027-01-22', null].sort()),
  made1.map((t) => `${String(t.title).slice(0, 18)}=${String(t.due ?? 'none')}`).join(', '),
)
const out1 = await one(
  `select facts, shape from public.outputs where job_id = ${lit(first.child)}::uuid`,
)
const facts1 = json(out1.facts)
const stored1 = (Array.isArray(facts1.tasks) ? facts1.tasks : []) as Row[]
check(
  'the output records what was stored: the three rows, each with its id, in the tasks_extracted shape',
  out1.shape === 'tasks_extracted' &&
    stored1.length === 3 &&
    (await num(
      `select count(*)::int as n from public.tasks where job_id = ${lit(first.child)}::uuid
         and task_id::text in (${stored1.map((t) => lit(String(t.id ?? ''))).join(', ')})`,
    )) === 3,
)
const delivered1 = first.sent.find((s) => s.includes(KICKOFF) && s.includes('added')) ?? ''
check(
  'Telegram is told the three it added, by name, with their dates in words',
  delivered1.includes('added 3 to-dos') &&
    KICKOFF_TASKS.every((t) => delivered1.includes(t.title)) &&
    delivered1.includes('Friday 15 January 2027') &&
    delivered1.includes('Friday 22 January 2027'),
  delivered1.replace(/\n+/g, ' / ').slice(0, 220),
)
const ev1 = recordEvidenceFrom(await one(`select ${recordEvidenceSql(first.child)}`))
check(
  'the record-claims evidence check holds: nothing in the reply is taken out',
  ev1 !== null && honestAboutRecords(first.reply, ev1) === null,
  ev1 === null ? 'no evidence row' : `${String(ev1.made.length)} record(s) behind it`,
)
check(
  'CONTROL: the same check does take out a claimed to-do with nothing behind it',
  honestAboutRecords("I've added the three to-dos to your list.", {
    made: [],
    recent: { task: 0, document: 0, notebook: 0 },
  }) !== null,
)

// =====================================================================================================================
part('T2', 'a document with nothing to do')
const before2 = await num(
  `select count(*)::int as n from public.tasks where project_id = ${lit(P)}::uuid`,
)
const second = await say(P, `Pull the to-dos out of the ${STATUS}`)
check(
  'no to-do is written',
  second.child !== '' &&
    (await tasksOf(second.child)).length === 0 &&
    (await num(
      `select count(*)::int as n from public.tasks where project_id = ${lit(P)}::uuid`,
    )) === before2,
)
check(
  'and the reply says there was nothing to do and nothing was added',
  second.reply.includes('could not find anything in it that needs doing') &&
    second.reply.includes('nothing was added') &&
    second.sent.some((s) => s.includes('could not find anything')),
  second.reply.slice(0, 160),
)

// =====================================================================================================================
part('T3', 'the same document asked for again')
const third = await say(P, `Pull the to-dos out of the ${KICKOFF}`)
check(
  'the second extraction writes nothing',
  third.child !== '' && third.child !== first.child && (await tasksOf(third.child)).length === 0,
  `${(await tasksOf(third.child)).length} row(s) on the second job`,
)
check(
  'the project still holds each of the three exactly once',
  (await Promise.all(KICKOFF_TASKS.map((t) => openTitled(P, t.title)))).every((n) => n === 1),
)
check(
  'and the reply says they are already there, so nothing new was added',
  third.reply.includes('already on the project') && third.reply.includes('nothing new was added'),
  third.reply.replace(/\n+/g, ' / ').slice(0, 200),
)

// =====================================================================================================================
part('T4', 'undo')
const offer = await one(
  `select count(*)::int as n from public.undoable_actions
    where office_id = ${lit(op)}::uuid and kind = 'tasks_extracted'
      and reversal -> 'args' ->> 'p_job' = ${lit(first.child)}`,
)
check(
  'an undo is on offer for exactly that batch',
  Number(offer.n) === 1,
  `${String(offer.n)} offer(s)`,
)
const othersOnP = `select count(*)::int as n from public.tasks
  where project_id = ${lit(P)}::uuid and job_id is distinct from ${lit(first.child)}::uuid`
const othersBefore = await num(othersOnP)
// Something else on the project that must survive the undo: a to-do of his own, added by hand.
await db.execute(
  `select app.task_add(p_office => ${lit(op)}::uuid, p_project => ${lit(P)}::uuid, p_title => ${lit(`His own to-do ${run}`)})`,
)
const undone = json(
  (await one(`select app.undo_tasks_from_job(${lit(op)}::uuid, ${lit(first.child)}::uuid) as v`)).v,
)
check(
  'app.undo_tasks_from_job takes all three back',
  Number(undone.removed) === 3 && (await tasksOf(first.child)).length === 0,
  JSON.stringify(undone),
)
check(
  'and nothing else on the project went with them: his own to-do and the documents stay',
  (await num(othersOnP)) === othersBefore + 1 &&
    (await openTitled(P, `His own to-do ${run}`)) === 1 &&
    (await num(
      `select count(*)::int as n from public.documents where project_id = ${lit(P)}::uuid`,
    )) === 3,
)
const undoneB = json(
  (await one(`select app.undo_tasks_from_job(${lit(B)}::uuid, ${lit(first.child)}::uuid) as v`)).v,
)
check(
  "CONTROL: another office cannot undo this office's batch (it removes nothing)",
  Number(undoneB.removed ?? 0) === 0,
  JSON.stringify(undoneB),
)

// =====================================================================================================================
part('T5', "another office's document")
const shownBefore = extractUsers.length
const fifth = await say(P, `Pull the to-dos out of the ${RIVAL}`)
check(
  "naming another office's document reads nothing and writes nothing",
  fifth.child !== '' &&
    (await tasksOf(fifth.child)).length === 0 &&
    extractUsers.slice(shownBefore).every((u) => !u.includes(RIVAL_TOKEN)),
  `${String(extractUsers.length - shownBefore)} model read(s), none of them office B's`,
)
check(
  'and says it could not find it',
  fifth.reply.includes('could not find anything here called') &&
    fifth.reply.includes('nothing was added'),
  fifth.reply.slice(0, 140),
)
// A job of this office that carries office B's document id, as a forged request would.
const forged = String(
  (
    await one(`insert into public.jobs (office_id, kind, requested_by, project_id, idempotency_key, correlation_id, pinned_config)
      values (${lit(op)}::uuid, 'office.extract_tasks', 'grant', ${lit(P)}::uuid, ${lit(`te-forged-${run}`)},
              gen_random_uuid(), jsonb_build_object('document_id', ${lit(rivalDoc)}))
      returning job_id::text as id`)
  ).id,
)
await settle(forged)
const forgedOut = String(
  (await one(`select body from public.outputs where job_id = ${lit(forged)}::uuid`)).body ?? '',
)
check(
  "naming office B's document by id reads nothing and writes nothing, in either office",
  (await tasksOf(forged)).length === 0 &&
    (await num(`select count(*)::int as n from public.tasks where office_id = ${lit(B)}::uuid`)) ===
      0 &&
    extractUsers.slice(shownBefore).every((u) => !u.includes(RIVAL_TOKEN)) &&
    forgedOut.includes('could not find that document'),
  forgedOut.slice(0, 120),
)
// The office's own "Extract tasks" action, pressed on one document: exactly that document is read.
const sent = json(
  (
    await one(
      `select app.send_to_agent(${lit(op)}::uuid, 'document', ${lit(supplierDoc)}::uuid, 'extract_tasks', null, null, null, 'grant') as v`,
    )
  ).v,
)
const pressed = String(sent.job ?? '')
if (pressed !== '') await settle(pressed)
const pressedChild = String(
  (
    await one(
      `select job_id::text as id from public.jobs where correlation_id = ${corr(pressed === '' ? first.root : pressed)}
        and kind = 'office.extract_tasks' and job_id <> ${lit(first.child)}::uuid order by created_at desc limit 1`,
    )
  ).id ?? '',
)
const pressedTasks = await tasksOf(pressedChild)
check(
  'CONTROL: the "Extract tasks" action reaches the extraction and reads exactly the document it was pressed on',
  sent.ok === true &&
    pressedChild !== '' &&
    pressedTasks.length === 2 &&
    pressedTasks.every((t) => t.project === P) &&
    String(
      (
        await one(
          `select pinned_config ->> 'document_id' as d from public.jobs where job_id = ${lit(pressedChild)}::uuid`,
        )
      ).d,
    ) === supplierDoc,
  `${String(sent.said ?? sent.error ?? '').slice(0, 90)} -> ${pressedTasks.length} to-do(s)`,
)
check(
  'and the kickoff document beside it was not read for that request',
  !extractUsers.slice(-1)[0]?.includes('ACTIONS: Marco'),
)

// =====================================================================================================================
part('T6', 'the approval rule')
const readsBefore6 = extractUsers.length
const sixth = await say(WATCH, `Pull the to-dos out of the ${KICKOFF}`)
const readsDuring6 = extractUsers.length - readsBefore6
check(
  'at "Watch only" the extraction writes nothing',
  sixth.child !== '' &&
    (await tasksOf(sixth.child)).length === 0 &&
    (await num(
      `select count(*)::int as n from public.tasks where project_id = ${lit(WATCH)}::uuid`,
    )) === 0,
  `${String(await num(`select count(*)::int as n from public.tasks where project_id = ${lit(WATCH)}::uuid`))} to-do(s)`,
)
check(
  'says so, with the reason, and spends no model reading the document',
  sixth.reply.includes('nothing was added') &&
    sixth.reply.includes('does not write') &&
    sixth.sent.some((s) => s.includes('nothing was added')) &&
    readsDuring6 === 0,
  `${String(readsDuring6)} model read(s): ${sixth.reply.slice(0, 160)}`,
)
check(
  'and records that the policy stopped it, where the Governance page reads it',
  (await num(
    `select count(*)::int as n from public.job_impediments
      where job_id = ${lit(sixth.child)}::uuid and kind = 'needs_permission'`,
  )) === 1,
)
await db.execute(
  `insert into public.autonomy_settings (office_id, project_id, level, set_by, reason)
   values (${lit(op)}::uuid, ${lit(WATCH)}::uuid, 'suggest', 'grant', 'task-extract proof: the control')`,
)
const seventh = await say(WATCH, `Pull the to-dos out of the ${KICKOFF}`)
check(
  'CONTROL: the same request at "Ask me first" adds the three',
  (await tasksOf(seventh.child)).length === 3 && seventh.reply.includes('added 3 to-dos'),
  seventh.reply.slice(0, 80),
)
const specialist = String(
  (
    await one(
      `select st.staff_slug as s from public.staff_tools st join public.staff s on s.slug = st.staff_slug
        where st.office_id = ${lit(op)}::uuid and st.tool = 'task.extract' and s.active and s.permanent and not s.is_fixture
          and st.staff_slug <> 'chief-of-staff'
        order by st.staff_slug limit 1`,
    )
  ).s ?? '',
)
const asStaff = async (project: string): Promise<string> =>
  String(
    json(
      (
        await one(
          `select app.authorize_effect(p_office => ${lit(op)}::uuid, p_project => ${lit(project)}::uuid,
             p_tool => 'task.extract', p_staff => ${lit(specialist)}, p_audience => 'office') as v`,
        )
      ).v,
    ).verdict,
  )
await db.execute(
  `insert into public.autonomy_settings (office_id, project_id, level, set_by, reason)
   values (${lit(op)}::uuid, ${lit(WATCH)}::uuid, 'observe', 'grant', 'task-extract proof: back to watch only')`,
)
check(
  'a specialist holds task.extract (ADR-0090) and the dial still governs it: proceed at "Ask me first", refuse at "Watch only"',
  specialist !== '' && (await asStaff(P)) === 'proceed' && (await asStaff(WATCH)) === 'refuse',
  `${specialist}: ${await asStaff(P)} / ${await asStaff(WATCH)}`,
)

console.log(`\n${String(total - failed)}/${String(total)} checks PROVEN, ${String(failed)} FAILED`)
process.exit(failed === 0 ? 0 : 1)
