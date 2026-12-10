// biome-ignore-all lint/suspicious/noExplicitAny: SQL results are untyped rows
/**
 * The bulk operations the office actually offers, each driven at size (capability coverage, Projects gap).
 *
 *   npx tsx scripts/isolated/bulk-operations.ts <replica-db>
 *
 * "Bulk" in this product is not one batch endpoint. It is five things, and each is proved here through the REAL database
 * function the page calls, inside one transaction that is rolled back (replica only; the guard refuses anything else):
 *
 *   A. Several to-dos chosen, then "Mark done" (#150): the page sends one `task_state` per row, deliberately, so each row
 *      is its own audited, undoable, independently failable write. 200 rows, with a row from another office and a row
 *      that does not exist in the same batch: those two are refused by name and the other 200 move.
 *   B. Several to-dos chosen, then "Give to" (#150): one `task_update` per row; a name nobody has is refused per row and
 *      changes nothing.
 *   C. Several files dropped at once (app.js acceptDrop, Team HQ's Add): one `document_upload` per file, so one
 *      `record_file_document` per file. 200 files make 200 documents; a retried file is the same document, never two.
 *   D. A whole list reordered at once (`document_order_set`, Team HQ's Docs order): 250 ids in one call; an id from
 *      another office is dropped, and a value that is not an id at all is refused with a sentence rather than an error.
 *   E. Deleting a heavy project for good (`project_purge`, ADR-0077): 250 documents and 220 to-dos removed in one call in
 *      bounded time, the stored file paths handed back for the gateway to remove, and nothing else touched.
 */
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'post')
const results: boolean[] = []
const check = (what: string, ok: boolean, detail = ''): void => {
  results.push(ok)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === '' ? '' : ` - ${detail}`}`)
}
const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string): Promise<any> => (await db.execute(sql)).rows[0] as any
const val = async (sql: string): Promise<any> => {
  const r = await one(sql)
  return r === undefined ? undefined : Object.values(r)[0]
}
const json = (v: unknown): any => (typeof v === 'string' ? JSON.parse(v) : v)
const many = async (sql: string): Promise<string[]> =>
  ((await db.execute(sql)).rows as { v: string }[]).map((r) => String(r.v))
const timed = async <T>(f: () => Promise<T>): Promise<{ v: T; ms: number }> => {
  const t0 = performance.now()
  const v = await f()
  return { v, ms: Math.round(performance.now() - t0) }
}

const offices = (
  await db.execute(`select office_id::text as o from public.offices order by created_at limit 2`)
).rows as { o: string }[]
const office = String(offices[0]?.o)
const other = String(offices[1]?.o)
const O = `${lit(office)}::uuid`
const run = Date.now().toString(36)

await db.execute('begin')
try {
  const mk = async (o: string, name: string): Promise<{ id: string; slug: string }> => {
    const r = json(
      await val(
        `select app.hq_create_project(${lit(o)}::uuid, ${lit(name)}, 'upload', ${lit(`bulk-${run}-${name.toLowerCase().replace(/\W+/g, '-')}`)}, ${lit(name)}, true)`,
      ),
    )
    return { id: String(r.project_id), slug: String(r.slug) }
  }
  const heavy = await mk(office, `Bulk ${run}`)
  const neighbour = await mk(office, `Neighbour ${run}`)
  const theirs = await mk(other, `Theirs ${run}`)
  const P = `${lit(heavy.id)}::uuid`

  await db.execute(
    `insert into public.tasks (office_id, project_id, title, state, assigned_to_human)
     select ${O}, ${P}, format('Bulk to-do %s', g), 'todo', false from generate_series(1, 200) g`,
  )
  await db.execute(
    `insert into public.tasks (office_id, project_id, title, state, assigned_to_human)
     values (${O}, ${lit(neighbour.id)}::uuid, 'Neighbour to-do', 'todo', true),
            (${lit(other)}::uuid, ${lit(theirs.id)}::uuid, 'Their to-do', 'todo', true)`,
  )
  const ids = await many(
    `select task_id::text as v from public.tasks where project_id = ${P} order by title`,
  )
  const theirTask = String(
    await val(`select task_id::text from public.tasks where project_id = ${lit(theirs.id)}::uuid`),
  )
  const outside = async (): Promise<string> =>
    String(
      await val(`select md5(string_agg(t::text, ',' order by t.task_id)) from public.tasks t
                  where t.project_id <> ${P}`),
    )
  const outsideBefore = await outside()

  // ---- A. Mark done, one write per row ------------------------------------------------------------------------------------
  const batch = [...ids.slice(0, 100), theirTask, crypto.randomUUID(), ...ids.slice(100)]
  const answers: any[] = []
  const tick = await timed(async () => {
    for (const id of batch) {
      answers.push(
        json(await val(`select app.hq_task_state(${O}, ${lit(id)}, 'done', null, 'grant')::text`)),
      )
    }
  })
  const moved = answers.filter((a) => a.state === 'done').length
  const refused = answers.filter((a) => typeof a.error === 'string')
  check(
    'A. "Mark done" on 202 chosen rows moves the 200 that are this office\'s, one write each, in bounded time',
    moved === 200 &&
      Number(
        await val(
          `select count(*)::int from public.tasks where project_id = ${P} and state = 'done' and done_at is not null`,
        ),
      ) === 200 &&
      tick.ms < 30_000,
    `${String(moved)} moved in ${String(tick.ms)} ms`,
  )
  check(
    'A. ...the row from another office and the row that does not exist are each refused by name, in their place',
    refused.length === 2 &&
      refused.every((a) => a.error === 'no such task') &&
      answers[100]?.error === 'no such task' &&
      answers[101]?.error === 'no such task',
    refused.map((a) => String(a.error)).join(' | '),
  )
  check(
    'A. ...each moved row offers its own undo, so one row can be taken back without the others',
    answers.filter((a) => a.state === 'done' && typeof a.undo === 'string').length === 200,
  )
  check(
    "A. ...and nothing outside the chosen project moved: not the neighbour's to-do, not the other office's",
    (await outside()) === outsideBefore,
  )

  // ---- B. Give to, one write per row --------------------------------------------------------------------------------------
  const give = []
  for (const id of ids.slice(0, 50)) {
    give.push(
      json(
        await val(
          `select app.hq_task_update(${O}, ${lit(id)}, p_assignee => 'chief-of-staff')::text`,
        ),
      ),
    )
  }
  const nobody = json(
    await val(
      `select app.hq_task_update(${O}, ${lit(ids[60] ?? '')}, p_assignee => 'nobody-by-this-name')::text`,
    ),
  )
  check(
    'B. "Give to" on 50 chosen rows assigns all 50',
    give.every((g) => typeof g.error !== 'string') &&
      Number(
        await val(
          `select count(*)::int from public.tasks t join public.staff s on s.staff_id = t.assignee_staff
            where t.project_id = ${P} and s.slug = 'chief-of-staff'`,
        ),
      ) === 50,
  )
  check(
    'B. ...a name nobody has is refused with a sentence and that row keeps its assignee (none)',
    String(nobody.error ?? '').includes('nobody here is called') &&
      (await val(
        `select assignee_staff is null from public.tasks where task_id = ${lit(ids[60] ?? '')}::uuid`,
      )) === true,
    String(nobody.error ?? ''),
  )

  // ---- C. Several files dropped at once ----------------------------------------------------------------------------------
  const drop = await timed(async () =>
    db.execute(`do $drop$
      declare i int;
      begin
        for i in 1..200 loop
          perform app.record_file_document(${O}, ${P}, format('Dropped %s.pdf', i),
                    format('%s/upload/bulk-%s.pdf', ${lit(heavy.id)}, i), 'application/pdf', 2000 + i,
                    p_added_by => 'sam', p_origin => 'yours');
        end loop;
      end $drop$`),
  )
  const retry = json(
    await val(
      `select app.record_file_document(${O}, ${P}, 'Dropped 7.pdf', ${lit(`${heavy.id}/upload/bulk-7.pdf`)}, 'application/pdf', 2007, p_added_by => 'sam', p_origin => 'yours')::text`,
    ),
  )
  check(
    'C. 200 files dropped at once are 200 documents with 200 distinct stored paths, in bounded time',
    Number(
      await val(
        `select count(distinct storage_path)::int from public.documents where project_id = ${P}`,
      ),
    ) === 200 && drop.ms < 10_000,
    `${String(drop.ms)} ms`,
  )
  check(
    'C. ...and a file sent again is the same document, never a second one',
    retry.already_there === true &&
      Number(await val(`select count(*)::int from public.documents where project_id = ${P}`)) ===
        200,
  )

  // ---- D. the whole list reordered at once ---------------------------------------------------------------------------------
  await db.execute(
    `insert into public.documents (office_id, project_id, title, doc_type, origin, state, added_by, produced_by)
     select ${O}, ${P}, format('Made %s', g), 'report', 'made', 'approved', 'chief-of-staff', 'chief-of-staff'
       from generate_series(1, 50) g`,
  )
  await db.execute(
    `insert into public.documents (office_id, project_id, title, doc_type, origin, state, added_by, produced_by)
     values (${lit(other)}::uuid, ${lit(theirs.id)}::uuid, 'Their report', 'report', 'made', 'approved', 'chief-of-staff', 'chief-of-staff')`,
  )
  const docIds = await many(
    `select document_id::text as v from public.documents where project_id = ${P} order by title desc`,
  )
  const theirDoc = String(
    await val(
      `select document_id::text from public.documents where project_id = ${lit(theirs.id)}::uuid`,
    ),
  )
  const order = await timed(async () =>
    json(
      await val(
        `select app.hq_document_order_set(${O}, ${lit(heavy.slug)}, ${lit(JSON.stringify([...docIds, theirDoc]))}::jsonb)::text`,
      ),
    ),
  )
  const stored = json(
    await val(
      `select doc_ids::text from public.document_orders where project_id = ${P} and owner = app.office_actor(${O})`,
    ),
  ) as string[]
  check(
    'D. 250 documents reordered in one call keep exactly that order, in bounded time',
    order.v.ok === true &&
      order.v.kept === 250 &&
      JSON.stringify(stored) === JSON.stringify(docIds) &&
      order.ms < 2000,
    `kept ${String(order.v.kept)} in ${String(order.ms)} ms`,
  )
  check(
    "D. ...the other office's document in the same list is dropped, not ordered",
    !stored.includes(theirDoc),
  )
  // A savepoint, so a raised error is recorded as the failure it is rather than aborting every check after it.
  let hostile: any
  await db.execute('savepoint hostile_order')
  try {
    hostile = json(
      await val(
        `select app.hq_document_order_set(${O}, ${lit(heavy.slug)}, ${lit(JSON.stringify([docIds[0], 'not-an-id', 42, null]))}::jsonb)::text`,
      ),
    )
    await db.execute('release savepoint hostile_order')
  } catch (error) {
    await db.execute('rollback to savepoint hostile_order')
    hostile = { raised: String((error as Error).message).slice(0, 100) }
  }
  check(
    'D. ...a list holding values that are not ids keeps the real ids and ignores the rest, rather than failing the save',
    hostile.ok === true && hostile.kept === 1,
    JSON.stringify(hostile),
  )

  // ---- E. a heavy project deleted for good, in one call ------------------------------------------------------------------
  await db.execute(
    `insert into public.tasks (office_id, project_id, title, state, assigned_to_human)
     select ${O}, ${P}, format('More %s', g), 'todo', true from generate_series(1, 20) g`,
  )
  const plan = json(await val(`select app.hq_project_purge_plan(${O}, ${lit(heavy.slug)})::text`))
  const keptBefore = await outside()
  const theirDocsBefore = Number(
    await val(`select count(*)::int from public.documents where office_id = ${lit(other)}::uuid`),
  )
  // In the office a purge is its own request, after the rows it removes were committed. Inside this one transaction the
  // deferred checks (ADR-0014) are run now, as a commit would run them, so the purge meets the state it would meet.
  await db.execute('set constraints all immediate')
  const purge = await timed(async () =>
    json(
      await val(
        `select app.hq_project_purge(${O}, ${lit(heavy.slug)}, ${lit(`Bulk ${run}`)})::text`,
      ),
    ),
  )
  check(
    'E. the plan counts the heavy project before anything goes: 250 documents and 220 to-dos',
    Number(plan.counts?.documents) === 250 && Number(plan.counts?.tasks) === 220,
    JSON.stringify(plan.counts ?? plan).slice(0, 160),
  )
  check(
    'E. purging it removes the project, its 250 documents and 220 to-dos in one call, in bounded time',
    purge.v.ok === true &&
      Number(await val(`select count(*)::int from public.projects where project_id = ${P}`)) ===
        0 &&
      Number(await val(`select count(*)::int from public.documents where project_id = ${P}`)) ===
        0 &&
      Number(await val(`select count(*)::int from public.tasks where project_id = ${P}`)) === 0 &&
      purge.ms < 10_000,
    `${String(purge.ms)} ms`,
  )
  check(
    'E. ...and hands back all 200 stored file paths for the gateway to remove from storage',
    Array.isArray(purge.v.stored_files) &&
      purge.v.stored_files.length === 200 &&
      new Set(purge.v.stored_files).size === 200,
    `${String(purge.v.stored_files?.length)} path(s)`,
  )
  check(
    "E. ...while the neighbour project and the other office's to-dos and documents are untouched",
    (await outside()) === keptBefore &&
      Number(
        await val(
          `select count(*)::int from public.documents where office_id = ${lit(other)}::uuid`,
        ),
      ) === theirDocsBefore,
  )
} finally {
  await db.execute('rollback')
  await db.end()
}

const failed = results.filter((ok) => !ok).length
console.log(`\n${String(results.length - failed)}/${String(results.length)} ok`)
process.exitCode = failed === 0 ? 0 : 1
