/**
 * #375 item 6 (migration 1141): a to-do you remove is not drawn as one you finished.
 *
 *   npx tsx scripts/isolated/removed-todo-375.ts <replica-db>
 *
 * "Remove task" writes state 'cancelled' through app.hq_task_state. app.studio_tasks returned that row, and the page
 * counts cancelled as finished with, so a removed to-do came back under Done with a tick (the Wellness sample showed 20).
 *
 * Asserts canonical rows from the REAL reader (app.studio_tasks) after the REAL writer (app.hq_task_state): a removed
 * to-do is not in the list; a finished one still is, as done (control); an open one still is (control); putting the
 * removed one back (the same writer, state 'todo') returns it; the row was never deleted. And the check is shown able to
 * fail: with 1097's body restored on this clone the removed to-do is listed again, and with 1141's restored it goes.
 *
 * Run on a disposable clone (`create database x template gate_cand`).
 */
import { readFileSync } from 'node:fs'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'x375')
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string) => (await db.execute(sql)).rows[0] as Record<string, unknown>
const results: { ok: boolean }[] = []
const check = (what: string, ok: boolean, detail: string) => {
  results.push({ ok })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} - ${detail}`)
}
type Row = { id: string; title: string; state_raw: string }
const list = async (projectId: string): Promise<Row[]> =>
  ((await one(`select app.studio_tasks(${lit(projectId)}::uuid) as t`)).t ?? []) as Row[]
const titles = (rows: Row[]) => rows.map((r) => `${r.title}:${r.state_raw}`).join(' | ') || '(none)'
const has = (rows: Row[], id: string) => rows.some((r) => String(r.id) === id)

/* The function's body as a migration file defines it, so the sabotage restores exactly what shipped. */
const bodyFrom = (file: string): string => {
  const text = readFileSync(new URL(`../../migrations/${file}`, import.meta.url), 'utf8')
  const m = /create or replace function app\.studio_tasks[\s\S]*?\n\$function\$;/i.exec(text)
  if (m === null) throw new Error(`no app.studio_tasks in ${file}`)
  return m[0]
}

// The operator's office, and its owner as the one who decides: hq_task_state refuses an answer from somebody the office
// does not know (1136), as authority.ts shows.
const office = String((await one('select app.operator_office() as o')).o)
const made = (
  await one(`select app.hq_create_project(${lit(office)}::uuid, 'Garden makeover', 'notion',
                        ${lit(`ref${Date.now().toString(36)}`)}, null, true, null) as r`)
).r as { project_id?: string }
if (typeof made?.project_id !== 'string')
  throw new Error(`hq_create_project refused: ${JSON.stringify(made)}`)
const project = made.project_id

const task = async (title: string): Promise<string> =>
  String(
    (
      await one(`insert into public.tasks (title, office_id, project_id)
                 values (${lit(title)}, ${lit(office)}::uuid, ${lit(project)}::uuid) returning task_id`)
    ).task_id,
  )
const setState = async (id: string, state: string): Promise<Record<string, unknown>> =>
  (
    await one(
      `select app.hq_task_state(${lit(office)}::uuid, ${lit(id)}, ${lit(state)}, null, 'grant') as r`,
    )
  ).r as Record<string, unknown>

const open = await task('Buy compost')
const finished = await task('Measure the beds')
const removed = await task('Order the wrong seeds')

const before = await list(project)
check(
  '(setup) all three to-dos are listed before anything changes',
  [open, finished, removed].every((id) => has(before, id)),
  titles(before),
)

const finishedAnswer = await setState(finished, 'done')
const removedAnswer = await setState(removed, 'cancelled')
const stored = String(
  (await one(`select state from public.tasks where task_id = ${lit(removed)}::uuid`)).state,
)
check(
  '(setup) the real writer accepted both changes',
  stored === 'cancelled' &&
    finishedAnswer?.error === undefined &&
    removedAnswer?.error === undefined,
  `removed is stored as ${stored}; answers ${JSON.stringify(finishedAnswer)} / ${JSON.stringify(removedAnswer)}`,
)

const after = await list(project)
check('a removed to-do is not in the project’s list', !has(after, removed), titles(after))
check(
  'a finished to-do is still listed, as done (control)',
  after.some((r) => String(r.id) === finished && r.state_raw === 'done'),
  titles(after),
)
check('an open to-do is still listed (control)', has(after, open), titles(after))
check(
  'nothing in the list is cancelled',
  !after.some((r) => r.state_raw === 'cancelled'),
  titles(after),
)
const kept = Number(
  (await one(`select count(*)::int as n from public.tasks where task_id = ${lit(removed)}::uuid`))
    .n,
)
check('the removed row is kept, not deleted', kept === 1, `${String(kept)} row(s)`)

await setState(removed, 'todo')
const back = await list(project)
check('putting it back with the same writer lists it again', has(back, removed), titles(back))

// ---- the check can fail: 1097's body draws the removed to-do again ----------------------------------------------------
await setState(removed, 'cancelled')
await db.execute(bodyFrom('1097_a_task_list_reads_the_office_clock_once.sql'))
const sabotaged = await list(project)
check(
  'sabotage control: with 1097’s reader restored, the removed to-do is listed again',
  has(sabotaged, removed),
  titles(sabotaged),
)
await db.execute(bodyFrom('1141_a_removed_todo_is_not_a_done_one.sql'))
const restored = await list(project)
check(
  'and with 1141’s restored it goes',
  !has(restored, removed) && has(restored, finished),
  titles(restored),
)

const failed = results.filter((r) => !r.ok).length
console.log(`\n${String(results.length - failed)}/${String(results.length)} passed`)
await db.end()
process.exitCode = failed > 0 ? 1 : 0
