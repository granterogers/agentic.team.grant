// biome-ignore-all lint/suspicious/noExplicitAny: SQL results are untyped rows
/**
 * Archiving a project that holds a lot, and bringing it back (capability coverage, Projects gap; ADR-0022, ADR-0098).
 *
 *   npx tsx scripts/isolated/heavy-project-archive.ts <replica-db>
 *
 * A project with 250 documents (150 files a person dropped, each read for search; 50 from a connected source; 50 the team
 * made), 50 links, 220 to-dos (200 the team's, 20 the person's own), two open questions and an automation is archived
 * and then unarchived through the REAL functions (`app.archive_project`, `app.unarchive_project`), inside one transaction
 * that is rolled back. Replica only; the guard refuses anything else.
 *
 * What archiving is designed to mean (ADR-0022: archive is how a project ends, and nothing is lost; ADR-0098 lists each
 * reader), and what is asserted:
 *   1. it succeeds in bounded time, and touches the project row alone: every document, link and to-do row is byte-for-byte
 *      what it was, still attached to the project;
 *   2. the Docs screen still lists every document of the archived project, in bounded time;
 *   3. the project leaves the project list and appears among the archived ones; a to-do cannot be added to it;
 *   4. search still finds what it holds (the corpus is kept, ADR-0013);
 *   5. Activity records the archive once, and the project's history is still readable;
 *   6. its open questions leave "waiting on you" (1131), its to-dos leave the team's list (0280) and the person's own
 *      to-dos on it leave My Tasks (1158) and its counts (1183); a personal to-do with no project stays;
 *   7. unarchiving restores all of it, records that it came back (1183), and leaves the automation off, saying so;
 *   8. another office is untouched throughout, and cannot archive this office's project by its slug.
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
const timed = async <T>(f: () => Promise<T>): Promise<{ v: T; ms: number }> => {
  const t0 = performance.now()
  const v = await f()
  return { v, ms: Math.round(performance.now() - t0) }
}

const DOCS_FILES = 150
const DOCS_SOURCE = 50
const DOCS_MADE = 50
const DOCS = DOCS_FILES + DOCS_SOURCE + DOCS_MADE
const LINKS = 50
const TEAM_TASKS = 200
const MY_TASKS = 20
// Bounds generous enough for a loaded laptop, tight enough that a per-row loop over 250 documents would show.
const WRITE_MS = 2000
const READ_MS = 5000

const offices = (
  await db.execute(`select office_id::text as o from public.offices order by created_at limit 2`)
).rows as { o: string }[]
const office = String(offices[0]?.o)
const other = String(offices[1]?.o)
const run = Date.now().toString(36)

await db.execute('begin')
try {
  // The other office holds a project of its own, so "untouched" has something to be untouched.
  const theirs = json(
    await val(
      `select app.hq_create_project(${lit(other)}::uuid, ${lit(`Theirs ${run}`)}, 'upload', ${lit(`theirs-${run}`)}, 'Theirs', true)`,
    ),
  )
  await db.execute(
    `insert into public.tasks (office_id, project_id, title, state, assigned_to_human, due_on)
     values (${lit(other)}::uuid, ${lit(String(theirs.project_id))}::uuid, 'Their to-do', 'todo', true, current_date)`,
  )
  const fingerprint = async (o: string): Promise<string> =>
    String(
      await val(`select md5(concat_ws('|',
        (select string_agg(p::text, ',' order by p.project_id) from public.projects p where p.office_id = ${lit(o)}::uuid),
        (select string_agg(t::text, ',' order by t.task_id) from public.tasks t where t.office_id = ${lit(o)}::uuid),
        (select string_agg(d::text, ',' order by d.document_id) from public.documents d where d.office_id = ${lit(o)}::uuid),
        (select string_agg(b::text, ',' order by b.blocker_id) from public.blockers b where b.office_id = ${lit(o)}::uuid),
        (select count(*)::text from public.events e where e.office_id = ${lit(o)}::uuid)))`),
    )
  const theirsBefore = await fingerprint(other)

  // ---- the heavy project --------------------------------------------------------------------------------------------
  const made = json(
    await val(
      `select app.hq_create_project(${lit(office)}::uuid, ${lit(`Heavy ${run}`)}, 'upload', ${lit(`heavy-${run}`)}, 'Heavy', true)`,
    ),
  )
  const project = String(made.project_id)
  const slug = String(made.slug)
  const P = `${lit(project)}::uuid`
  const O = `${lit(office)}::uuid`

  await db.execute(`do $seed$
    declare r jsonb; i int;
    begin
      for i in 1..${DOCS_FILES} loop
        r := app.record_file_document(${O}, ${P}, format('Dropped file %s.pdf', i),
               format('%s/upload/heavy-%s.pdf', ${lit(project)}, i), 'application/pdf', 1000 + i,
               p_added_by => 'sam', p_origin => 'yours');
        perform app.index_file_text(${O}, (r->>'document_id')::uuid,
               format('Dropped file number %s mentions the word zanzibarite%s and nothing else.', i, i));
      end loop;
    end $seed$`)
  await db.execute(
    `insert into public.documents (office_id, project_id, title, doc_type, connector, external_ref, origin, state, added_by)
     select ${O}, ${P}, format('Drive doc %s', g), 'google-doc', 'drive', format('drive-file-${run}-%s', g), 'source', 'approved', 'sync'
       from generate_series(1, ${DOCS_SOURCE}) g`,
  )
  await db.execute(
    `insert into public.documents (office_id, project_id, title, doc_type, origin, state, added_by, produced_by)
     select ${O}, ${P}, format('Team report %s', g), 'report', 'made', 'approved', 'chief-of-staff', 'chief-of-staff'
       from generate_series(1, ${DOCS_MADE}) g`,
  )
  for (let i = 1; i <= LINKS; i += 1) {
    await db.execute(
      `select app.add_project_reference(${O}, ${lit(slug)}, ${lit(`https://example.com/heavy/${run}/${String(i)}`)}, ${lit(`Link ${String(i)}`)})`,
    )
  }
  await db.execute(
    `insert into public.tasks (office_id, project_id, title, state, done_at, assigned_to_human, due_on)
     select ${O}, ${P}, format('Team to-do %s', g), case when g % 4 = 0 then 'done' else 'todo' end,
            case when g % 4 = 0 then now() end, false, current_date + g
       from generate_series(1, ${TEAM_TASKS}) g`,
  )
  await db.execute(
    `insert into public.tasks (office_id, project_id, title, state, assigned_to_human, due_on)
     select ${O}, ${P}, format('Heavy own to-do %s', g), 'todo', true, current_date - (g % 3)
       from generate_series(1, ${MY_TASKS}) g`,
  )
  await db.execute(
    `insert into public.tasks (office_id, project_id, title, state, assigned_to_human, due_on)
     values (${O}, null, ${lit(`Personal errand ${run}`)}, 'todo', true, current_date)`,
  )
  await db.execute(
    `insert into public.blockers (office_id, project_id, requested_action, why_needed, consequences_of_delay, approval_options, originating_agent, work_can_continue)
     select ${O}, ${P}, format('Heavy question %s ${run}', g), 'a test question', 'none', array['yes','no'], 'chief-of-staff', true
       from generate_series(1, 2) g`,
  )
  await db.execute(
    `insert into public.blockers (office_id, project_id, requested_action, why_needed, consequences_of_delay, approval_options, originating_agent, work_can_continue)
     values (${O}, null, ${lit(`Office-wide question ${run}`)}, 'a test question', 'none', array['yes','no'], 'chief-of-staff', true)`,
  )
  const auto = json(
    await val(
      `select app.create_automation(${O}, ${lit(slug)}, 'Check the heavy project every single day', 1440, null, null, 'grant')`,
    ),
  )
  // The Activity reader answers only where the ledger is switched on for the office (inside this rolled-back transaction).
  await db.execute(
    `update public.system_config set value = 'true'::jsonb where key = 'activity.ledger_enabled'`,
  )
  await db.execute(
    `insert into public.system_config (key, value, description) values ('activity.ledger_offices', '{"version": 1, "mode": "all"}'::jsonb, 'proof')
     on conflict (key) do update set value = excluded.value`,
  )

  const counts = async () =>
    one(`select
      (select count(*)::int from public.documents where project_id = ${P} and office_id = ${O}) as docs,
      (select count(*)::int from public.documents where project_id = ${P} and content is not null) as indexed,
      (select count(*)::int from public.project_references where project_id = ${P}) as links,
      (select count(*)::int from public.tasks where project_id = ${P}) as tasks`)
  const rows = async (): Promise<string> =>
    String(
      await val(`select md5(concat_ws('|',
        (select string_agg(d::text, ',' order by d.document_id) from public.documents d where d.project_id = ${P}),
        (select string_agg(t::text, ',' order by t.task_id) from public.tasks t where t.project_id = ${P}),
        (select string_agg(r::text, ',' order by r.reference_id) from public.project_references r where r.project_id = ${P})))`),
    )
  const docsScreen = async () =>
    timed(async () =>
      json(await val(`select app.hq_project_documents(${O}, ${lit(slug)}, false)::text`)),
    )
  const listed = async (): Promise<boolean> =>
    (json(await val(`select app.hq_projects(${O})::text`)) as any[]).some((p) => p.slug === slug)
  const recoverable = async (): Promise<boolean> =>
    (json(await val(`select app.recoverable_projects(${O}, 500)::text`)) as any[]).some(
      (p) => p.slug === slug,
    )
  const waiting = async (): Promise<number> =>
    Number(
      await val(
        `select count(*)::int from public.needs_me n join public.blockers b using (blocker_id)
          where b.office_id = ${O} and (b.project_id = ${P} or b.requested_action = ${lit(`Office-wide question ${run}`)})`,
      ),
    )
  const myTasks = async (bucket: string): Promise<string[]> =>
    (json(await val(`select app.my_tasks(${O}, ${lit(bucket)}, 1000)::text`)) as any[]).map((t) =>
      String(t.title),
    )
  const myCounts = async (): Promise<any> =>
    json(await val(`select app.my_tasks_counts(${O})::text`))
  const teamList = async (): Promise<number> =>
    (
      (json(await val(`select app.hq_portfolio_tasks(${O}, 5000)::text`)) as any).tasks as any[]
    ).filter((t) => t.project === slug).length
  const searchFinds = async (word: string): Promise<boolean> =>
    Number(
      await val(
        `select count(*)::int from app.studio_search(${O}, ${lit(word)}, null, 20, '{}'::jsonb)`,
      ),
    ) > 0
  const projectSearchFinds = async (word: string): Promise<boolean> =>
    Number(
      await val(`select count(*)::int from app.project_search(${O}, ${lit(word)}, null, 20, null)`),
    ) > 0
  const archivedEvents = async (type: string): Promise<number> =>
    Number(
      await val(
        `select count(*)::int from public.events where office_id = ${O} and project_id = ${P} and action_type = ${lit(type)}`,
      ),
    )

  const seeded = await counts()
  check(
    'the project holds 250 documents (150 read for search), 50 links and 220 to-dos before anything happens',
    seeded.docs === DOCS &&
      seeded.indexed === DOCS_FILES &&
      seeded.links === LINKS &&
      seeded.tasks === TEAM_TASKS + MY_TASKS,
    JSON.stringify(seeded),
  )
  const before = await docsScreen()
  check(
    'the Docs screen lists every one of them while the project is active, in bounded time',
    before.v.counts?.items === DOCS && before.ms < READ_MS,
    `${String(before.v.counts?.items)} items in ${String(before.ms)} ms`,
  )
  const rowsBefore = await rows()
  const mineBefore = await myTasks('all')
  const countsBefore = await myCounts()
  const waitingBefore = await waiting()
  const teamBefore = await teamList()
  check(
    'before: his own to-dos on it are in My Tasks, its questions are waiting on him, its team to-dos are on the team list',
    mineBefore.filter((t) => t.startsWith('Heavy own to-do')).length === MY_TASKS &&
      waitingBefore === 3 &&
      teamBefore > 0,
    `mine ${String(mineBefore.length)}, waiting ${String(waitingBefore)}, team ${String(teamBefore)}`,
  )

  // ---- 1. archive ---------------------------------------------------------------------------------------------------
  const archived = await timed(async () =>
    json(await val(`select app.archive_project(${O}, ${lit(slug)}, 'sam')::text`)),
  )
  check(
    '1. archiving the heavy project succeeds in bounded time, stops its automation and offers the way back',
    archived.v.ok === true &&
      archived.v.automations_stopped === 1 &&
      typeof archived.v.undo === 'string' &&
      archived.ms < WRITE_MS,
    `${String(archived.ms)} ms, ${JSON.stringify(archived.v).slice(0, 120)}`,
  )
  check(
    '1. ...and touches the project row alone: every document, link and to-do row is exactly what it was',
    (await rows()) === rowsBefore && JSON.stringify(await counts()) === JSON.stringify(seeded),
    JSON.stringify(await counts()),
  )

  // ---- 2. the Docs screen ---------------------------------------------------------------------------------------------
  const after = await docsScreen()
  const titles = new Set((after.v.documents as any[]).map((d) => String(d.title)))
  check(
    '2. the Docs screen still lists all 250 documents of the archived project, in bounded time',
    after.v.counts?.items === DOCS && after.ms < READ_MS,
    `${String(after.v.counts?.items)} items in ${String(after.ms)} ms`,
  )
  check(
    '2. ...each kind is there: a dropped file still indexed, a connected-source document, a team report',
    titles.has('Dropped file 150.pdf') &&
      titles.has('Drive doc 50') &&
      titles.has('Team report 50') &&
      (after.v.documents as any[]).find((d) => d.title === 'Dropped file 7.pdf')?.indexed === true,
    `${String(titles.size)} distinct titles`,
  )

  // ---- 3. the project list, the archived list, adding to it -----------------------------------------------------------
  check(
    '3. the archived project leaves the project list and is offered among the archived ones',
    !(await listed()) && (await recoverable()),
  )
  const add = json(
    await val(`select app.hq_task_add(${O}, ${lit(slug)}, 'A to-do for a project put away')::text`),
  )
  check(
    '3. a to-do cannot be added to an archived project, with a sentence',
    typeof add.error === 'string' && (await counts()).tasks === TEAM_TASKS + MY_TASKS,
    String(add.error ?? JSON.stringify(add)),
  )

  // ---- 4. search ------------------------------------------------------------------------------------------------------
  check(
    '4. search still finds a dropped file of the archived project by a word inside it (the corpus is kept)',
    (await searchFinds('zanzibarite77')) && (await projectSearchFinds('zanzibarite77')),
  )

  // ---- 5. activity ----------------------------------------------------------------------------------------------------
  const history = json(
    await val(`select app.activity_read(${O}, p_project => ${P}, p_limit => 200)::text`),
  )
  check(
    '5. Activity records the archive exactly once, and the project history is still readable',
    (await archivedEvents('project.archived')) === 1 &&
      history.enabled === true &&
      JSON.stringify(history).includes('Archived the project'),
    `project.archived ${String(await archivedEvents('project.archived'))}, ${String((history.events as unknown[] | undefined)?.length)} event(s) read`,
  )

  // ---- 6. the lists that are about now ----------------------------------------------------------------------------------
  const mineArchived = await myTasks('all')
  const countsArchived = await myCounts()
  check(
    '6. its open questions leave "waiting on you"; the office-wide question stays',
    (await waiting()) === 1,
    `waiting ${String(await waiting())}`,
  )
  check(
    "6. its to-dos leave the team's list",
    (await teamList()) === 0,
    `team ${String(await teamList())}`,
  )
  check(
    '6. his own to-dos on the archived project leave My Tasks (1158); the personal errand with no project stays',
    mineArchived.filter((t) => t.startsWith('Heavy own to-do')).length === 0 &&
      mineArchived.includes(`Personal errand ${run}`),
    `heavy ${String(mineArchived.filter((t) => t.startsWith('Heavy own to-do')).length)} of ${String(mineArchived.length)}`,
  )
  check(
    '6. ...and the My Tasks counts drop by exactly those twenty, so a count never names a to-do the list hides (1183)',
    Number(countsBefore.all) - Number(countsArchived.all) === MY_TASKS &&
      Number(countsBefore.today) - Number(countsArchived.today) === MY_TASKS,
    `all ${String(countsBefore.all)} -> ${String(countsArchived.all)}, today ${String(countsBefore.today)} -> ${String(countsArchived.today)}`,
  )

  // ---- 8 (part). the other office ----------------------------------------------------------------------------------------
  const cross = json(
    await val(`select app.archive_project(${lit(other)}::uuid, ${lit(slug)})::text`),
  )
  check(
    "8. another office cannot archive or unarchive this office's project by its slug",
    cross.ok === false &&
      json(await val(`select app.unarchive_project(${lit(other)}::uuid, ${lit(slug)})::text`))
        .ok === false,
    String(cross.error ?? ''),
  )

  // ---- 7. unarchive -------------------------------------------------------------------------------------------------------
  const back = await timed(async () =>
    json(await val(`select app.unarchive_project(${O}, ${lit(slug)})::text`)),
  )
  check(
    '7. unarchiving succeeds in bounded time and says the automation is still off',
    back.v.ok === true &&
      auto.ok === true &&
      JSON.stringify(back.v.still_off) === JSON.stringify([auto.automation]) &&
      back.ms < WRITE_MS,
    `${String(back.ms)} ms, ${JSON.stringify(back.v).slice(0, 120)}`,
  )
  check(
    '7. ...every document, link and to-do row is still exactly what it was before the archive',
    (await rows()) === rowsBefore,
  )
  const restored = await docsScreen()
  check(
    '7. ...the project is listed again and the Docs screen still lists all 250',
    (await listed()) && !(await recoverable()) && restored.v.counts?.items === DOCS,
    `${String(restored.v.counts?.items)} items`,
  )
  const mineBack = await myTasks('all')
  check(
    '7. ...its questions, its team to-dos and his own to-dos come back, and the counts are what they were',
    (await waiting()) === waitingBefore &&
      (await teamList()) === teamBefore &&
      mineBack.filter((t) => t.startsWith('Heavy own to-do')).length === MY_TASKS &&
      JSON.stringify(await myCounts()) === JSON.stringify(countsBefore),
    `waiting ${String(await waiting())}, team ${String(await teamList())}`,
  )
  check(
    '7. ...and Activity says it came back, once',
    (await archivedEvents('project.unarchived')) === 1,
    `project.unarchived ${String(await archivedEvents('project.unarchived'))}`,
  )

  // ---- 8. the other office, after everything -------------------------------------------------------------------------
  check(
    '8. the other office is untouched: its projects, to-dos, documents, questions and activity are what they were',
    (await fingerprint(other)) === theirsBefore,
  )
} finally {
  await db.execute('rollback')
  await db.end()
}

const failed = results.filter((ok) => !ok).length
console.log(`\n${String(results.length - failed)}/${String(results.length)} ok`)
process.exitCode = failed === 0 ? 0 : 1
