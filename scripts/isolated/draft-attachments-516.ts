/**
 * #516 (migration 1169): a Gmail draft attaches only its own dashboard project's stored files.
 *
 *   npx tsx scripts/isolated/draft-attachments-516.ts <replica-db>
 *
 * A `gmail.draft` step may now carry files, and which files is the database's answer (app.draft_attachable_files), for
 * the CLAIMED job's office and the job's own project. Asserts canonical rows from the REAL reader and the REAL worker
 * code (`projectFilesForDraft`, `draftAttachments` in src/agents/perform.ts), with office A the operator office and
 * office B the TEST office:
 *
 *   - A's project lists its own stored file, with its size and storage path;
 *   - another project of the SAME office is never listed, even when the request names its file or the job asks for
 *     that project by id (only the job's own project);
 *   - another office's project is never listed, whether the job asks for it by id or that office's own file is named;
 *   - a job of office B asking for A's project gets nothing;
 *   - an archived, superseded, missing or never-stored document is not attachable;
 *   - a job that does not exist is refused (42501), not answered;
 *   - the app role may call it, and `authenticated` may not.
 *
 * And the check is shown able to fail: with the project filter removed from the function on this clone, the other
 * project's file is listed (red); with 1169's body restored it is not (green).
 *
 * Red on a clone without 1169 (no such function). Run on a disposable clone (`create database x template gate_cand`).
 */
import { readFileSync } from 'node:fs'
import {
  draftAttachments,
  type Observation,
  projectFilesForDraft,
} from '../../src/agents/perform.ts'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'x516')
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

const A = String((await one('select app.operator_office() as o')).o)
const B = String((await one('select app.test_office() as o')).o)
check(
  '(setup) two distinct offices to compare',
  A !== 'null' && B !== 'null' && A !== B,
  `A ${A.slice(0, 8)}, B ${B.slice(0, 8)}`,
)

const project = async (office: string, tag: string): Promise<string> =>
  String(
    (
      await one(`insert into public.projects (office_id, slug, name, purpose, status)
                 values (${lit(office)}::uuid, ${lit(`p516-${tag}-${run}`)}, ${lit(`Proof 516 ${tag} ${run}`)}, 'proof', 'paused')
                 returning project_id`)
    ).project_id,
  )
const job = async (office: string, p: string): Promise<string> =>
  String(
    (
      await one(`insert into public.jobs (office_id, kind, requested_by, project_id, idempotency_key, correlation_id)
                 values (${lit(office)}::uuid, 'office.pursue', 'proof-516', ${lit(p)}::uuid, 'p516-' || gen_random_uuid(),
                         gen_random_uuid())
                 returning job_id::text as id`)
    ).id,
  )
const doc = async (
  office: string,
  p: string,
  title: string,
  over: { stored?: boolean; state?: string } = {},
): Promise<string> => {
  // documents_file_is_complete: a stored file has a path, a type and a size above zero, or none of the three.
  const stored = over.stored !== false
  const file = stored
    ? `${lit(`${p}/upload/${run}-${String(title.length)}.pdf`)}, 'application/pdf', 2048`
    : 'null, null, null'
  return String(
    (
      await one(`insert into public.documents (office_id, project_id, title, storage_path, mime_type, byte_size, state)
                 values (${lit(office)}::uuid, ${lit(p)}::uuid, ${lit(title)}, ${file}, ${lit(over.state ?? 'approved')})
                 returning document_id::text as id`)
    ).id,
  )
}

const pA = await project(A, 'a')
const pA2 = await project(A, 'a2')
const pB = await project(B, 'b')
const jA = await job(A, pA)
const jB = await job(B, pB)

const mine = await doc(A, pA, 'Price list 2027.pdf')
const sibling = await doc(A, pA2, 'Floor plan.pdf')
const elsewhere = await doc(B, pB, 'Bank details.pdf')
const archived = await doc(A, pA, 'Old brochure.pdf', { state: 'archived' })
const unstored = await doc(A, pA, 'Notes without a file', { stored: false })
const missing = await doc(A, pA, 'Vanished drawing.pdf')
await db.execute(
  `update public.documents set missing_since = app.now_utc() where document_id = ${lit(missing)}::uuid`,
)
const older = await doc(A, pA, 'Menu draft one.pdf')
const newer = await doc(A, pA, 'Menu draft two.pdf')
await db.execute(
  `update public.documents set superseded_by = ${lit(newer)}::uuid where document_id = ${lit(older)}::uuid`,
)

const listed = async (j: string, p: string): Promise<string[]> =>
  (
    await rows(
      `select document_id::text as id from app.draft_attachable_files(${lit(j)}::uuid, ${lit(p)}::uuid)`,
    )
  ).map((r) => String(r.id))

// ---- the database's answer --------------------------------------------------------------------------------------------
const ownList = await listed(jA, pA)
check(
  "A's job lists A's project's stored file",
  ownList.includes(mine),
  `${String(ownList.length)} listed`,
)
check(
  'and the newer version of a superseded file',
  ownList.includes(newer),
  ownList.includes(newer) ? 'listed' : 'missing',
)
check(
  'another project of the same office is never listed',
  !ownList.includes(sibling),
  ownList.includes(sibling) ? 'LISTED' : 'not listed',
)
check(
  "another office's document is never listed",
  !ownList.includes(elsewhere),
  ownList.includes(elsewhere) ? 'LISTED' : 'not listed',
)
for (const [what, id] of [
  ['an archived document', archived],
  ['a document with no stored file', unstored],
  ['a file gone missing at its source', missing],
  ['a superseded version', older],
] as const) {
  check(
    `${what} is not attachable`,
    !ownList.includes(id),
    ownList.includes(id) ? 'LISTED' : 'not listed',
  )
}
const crossProject = await listed(jA, pB)
check(
  "A's job asking for office B's project by id gets nothing",
  crossProject.length === 0,
  `${String(crossProject.length)} listed`,
)
const crossJob = await listed(jB, pA)
check(
  "a job of office B asking for A's project gets nothing",
  crossJob.length === 0,
  `${String(crossJob.length)} listed`,
)
const sideways = await listed(jA, pA2)
check(
  "A's job asking for a sibling project of its own office by id gets nothing (only the job's own project)",
  sideways.length === 0,
  `${String(sideways.length)} listed`,
)
let refused = ''
try {
  await listed('00000000-0000-0000-0000-000000000516', pA)
} catch (e) {
  refused = String((e as Error).message)
}
check(
  'a job that does not exist is refused, not answered',
  refused.startsWith('42501'),
  refused || 'answered',
)
const grants =
  await one(`select has_function_privilege('ai_team_app', 'app.draft_attachable_files(uuid, uuid)', 'execute') as app,
                                 has_function_privilege('authenticated', 'app.draft_attachable_files(uuid, uuid)', 'execute') as auth`)
check(
  'the app role may call it, and a signed-in browser may not',
  grants.app === true && grants.auth === false,
  `app ${String(grants.app)}, authenticated ${String(grants.auth)}`,
)

// ---- the worker's own code, against this database ---------------------------------------------------------------------
const files = await projectFilesForDraft(db, jA, pA)
const mineRow = files?.find((f) => f.id === mine)
check(
  'the worker reads the file with its project, size and storage path',
  mineRow?.projectId === pA && mineRow.size === 2048 && mineRow.path.startsWith(`${pA}/`),
  JSON.stringify(mineRow ? { project: mineRow.projectId === pA, size: mineRow.size } : null),
)
const step = {
  id: 's3',
  capability: 'gmail.draft',
  why: 'put the reply in my drafts with the files attached',
  needs: ['s1', 's2'],
  specialist: null,
  audience: 'grant' as const,
}
const asked = await draftAttachments({
  db,
  jobId: jA,
  projectId: pA,
  request: 'reply to Ben and attach the price list 2027, the floor plan and the bank details',
  step,
})
const chosen = 'capability' in asked ? [] : asked.files.map((f) => f.id)
check(
  'a request naming its own file and two from elsewhere attaches its own file only',
  chosen.length === 1 && chosen[0] === mine,
  'capability' in asked
    ? String((asked as Observation).impediment)
    : asked.files.map((f) => f.title).join(', ') || 'none',
)
const theirs = await draftAttachments({
  db,
  jobId: jB,
  projectId: pA,
  request: 'reply and attach the price list 2027',
  step,
})
check(
  "office B's job naming A's file attaches nothing",
  !('capability' in theirs) && theirs.files.length === 0,
  'capability' in theirs
    ? String((theirs as Observation).impediment)
    : `${String(theirs.files.length)} attached`,
)

// ---- the check can fail: without the project filter, the sibling project's file is listed -----------------------------
const shipped = (() => {
  const text = readFileSync(
    new URL(
      '../../migrations/1169_a_draft_attaches_only_its_own_projects_files.sql',
      import.meta.url,
    ),
    'utf8',
  )
  const m = /create or replace function app\.draft_attachable_files[\s\S]*?\n\$function\$;/.exec(
    text,
  )
  if (m === null) throw new Error('no app.draft_attachable_files in 1169')
  return m[0]
})()
const sabotage = shipped.replace('\n       and d.project_id = p_project', '')
check(
  '(setup) the sabotage edit landed',
  sabotage !== shipped,
  `${String(shipped.length - sabotage.length)} characters removed`,
)
await db.execute(sabotage)
const broken = await listed(jA, pA)
check(
  'sabotage control: with the project filter removed, the sibling project’s file is listed',
  broken.includes(sibling),
  broken.includes(sibling)
    ? 'listed (the proof sees it)'
    : 'NOT listed: the proof would not notice',
)
await db.execute(shipped)
const restored = await listed(jA, pA)
check(
  'and with 1169’s body restored it is not',
  !restored.includes(sibling) && restored.includes(mine),
  `${String(restored.length)} listed`,
)

console.log(`\n${String(passed)}/${String(passed + failed)} passed`)
await db.end()
process.exitCode = failed > 0 ? 1 : 0
