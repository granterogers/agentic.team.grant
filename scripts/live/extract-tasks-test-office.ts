/**
 * One real extraction, on the TEST office only, against production and the DEPLOYED worker (ADR-0099).
 *
 *   ALLOW_PRODUCTION_CHECKS=1 ALLOW_PRODUCTION_WRITES=1 npx tsx scripts/live/extract-tasks-test-office.ts
 *
 * Needs SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_REF in the shell (the Supabase management API, as every
 * scripts/verify suite uses). Run it AFTER the worker carrying ADR-0099 is deployed: it tests the code that is
 * running, not this checkout.
 *
 * What it does, all of it inside the TEST office (`app.test_office()`), and nothing outside it:
 *
 *   1. makes a paused project of its own ("Extract live <run>"), sets its dial to "Ask me first" (suggest), and puts
 *      one document on it with three action items, two of them dated;
 *   2. asks, through the canonical path (an inbound command and `app.enqueue_inbound`, as Team HQ's composer does):
 *      "Pull the to-dos out of the <title>";
 *   3. waits for the deployed worker to run the turn and the `office.extract_tasks` job it starts (6 minutes at most);
 *   4. reports what was created: each to-do's title, due date, project and job, and the reply the office wrote;
 *   5. removes it all: `app.undo_tasks_from_job` for the batch, then the document, the dial row, the command and the
 *      project, and checks nothing of the run is left live.
 *
 * It refuses to start for any office but the TEST office. `--office=<uuid>` may name the office to use; anything that
 * is not the TEST office's id is refused, and every write names `app.test_office()` itself rather than trusting an id.
 *
 * Exit 0 only when every check passed AND the clean-up left nothing behind.
 */
import '../../src/safety/require-production-writes.ts'
import { honestAboutRecords } from '../../src/agents/record-claims.ts'
import { recordEvidenceFrom, recordEvidenceSql } from '../../src/agents/record-evidence.ts'
import { ManagementApiExecutor } from '../../src/db/executor.ts'
import { purgeTestProjects } from '../verify/lib/purge-test-project.ts'

const token = process.env.SUPABASE_ACCESS_TOKEN
const projectRef = process.env.SUPABASE_PROJECT_REF
if (token === undefined || token === '' || projectRef === undefined || projectRef === '') {
  console.error('SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_REF are required')
  process.exit(2)
}
const db = new ManagementApiExecutor(projectRef, token)

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string): Promise<Record<string, unknown>> =>
  ((await db.execute(sql)).rows[0] ?? {}) as Record<string, unknown>
const all = async (sql: string): Promise<Record<string, unknown>[]> =>
  (await db.execute(sql)).rows as Record<string, unknown>[]
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const checks: { what: string; passed: boolean }[] = []
const check = (what: string, passed: boolean, seen: string): void => {
  checks.push({ what, passed })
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
const asked = process.argv.find((a) => a.startsWith('--office='))?.slice('--office='.length)
if (asked !== undefined && asked !== testOffice) {
  console.error(
    `REFUSED: ${asked} is not the TEST office. This script runs on the TEST office only.`,
  )
  process.exit(2)
}

const run = Math.random().toString(36).slice(2, 10)
const ACTOR = `live-extract-${run}`
const TITLE = `Venue kickoff minutes ${run}`

/** A date in words the way a person writes one in minutes ("15 January 2027"), and the ISO date it means. */
const ahead = (days: number): { words: string; iso: string } => {
  const d = new Date(Date.now() + days * 86_400_000)
  const iso = d.toISOString().slice(0, 10)
  const words = d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
  return { words, iso }
}
const first = ahead(14)
const second = ahead(21)
const CONTENT =
  `Kickoff meeting minutes. Present: Marco, Ruby, Grant. We agreed the venue and the date. ` +
  `ACTIONS: Marco to send the signed venue contract by ${first.words}. ` +
  `Ruby to book the caterer tasting by ${second.words}. ` +
  `Grant to draft the guest list. ` +
  `Next meeting in two weeks.`

console.log(`one real extraction on the TEST office (${testOffice.slice(0, 8)}…), run ${run}\n`)

let projectId = ''
let rootJob = ''
let childJob = ''
let commandId = ''
try {
  // --- 1. a project, its dial and one document ----------------------------------------------------------------------
  projectId = String(
    (
      await one(`
        insert into public.projects (office_id, name, slug, purpose, status)
        values (app.test_office(), ${lit(`Extract live ${run}`)}, ${lit(`extract-live-${run}`)},
                'Removed at the end of this run', 'paused')
        returning project_id::text as id`)
    ).id ?? '',
  )
  if (projectId === '') throw new Error('the project was not made')
  await db.execute(`
    insert into public.autonomy_settings (office_id, project_id, level, set_by, reason)
    values (app.test_office(), ${lit(projectId)}::uuid, 'suggest', 'grant',
            'extract-tasks live test on the TEST office; removed at the end of the run');
    insert into public.documents
      (office_id, project_id, title, content, content_fingerprint, content_chars, fetched_at, origin, state)
    values (app.test_office(), ${lit(projectId)}::uuid, ${lit(TITLE)}, ${lit(CONTENT)},
            encode(sha256(convert_to(${lit(CONTENT)}, 'UTF8')), 'hex'), ${String(CONTENT.length)},
            app.now_utc(), 'yours', 'approved');
  `)

  // --- 2. ask, the way the composer does ----------------------------------------------------------------------------
  const ask = `Pull the to-dos out of the ${TITLE}`
  const queued = await one(`
    with c as (
      insert into public.inbound_commands
        (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key, received_at, project_id)
      values (app.test_office(), 'teamhq', ${lit(`live-extract-${run}`)}, ${lit(ACTOR)}, ${lit(ask)},
              ${lit(`teamhq:live_extract:${run}`)}, app.now_utc(), ${lit(projectId)}::uuid)
      returning command_id
    )
    select command_id::text as c from c`)
  commandId = String(queued.c ?? '')
  const enq = await one(`select app.enqueue_inbound(${lit(commandId)}::uuid) as j`)
  const parsed = (typeof enq.j === 'string' ? JSON.parse(enq.j) : (enq.j ?? {})) as {
    job_id?: string
  }
  rootJob = String(parsed.job_id ?? '')
  check('the request was queued as a turn', /^[0-9a-f-]{36}$/.test(rootJob), rootJob || 'no job')
  console.log(`     asked: "${ask}"`)

  // --- 3. the deployed worker runs it -------------------------------------------------------------------------------
  const DONE = new Set(['complete', 'cancelled', 'failed', 'committed', 'notifying'])
  process.stdout.write('     waiting for the deployed worker')
  let childState = ''
  for (let waited = 0; waited < 72 && rootJob !== ''; waited += 1) {
    const child = await one(`
      select j.job_id::text as id, j.state::text as s from public.jobs j
       where j.office_id = app.test_office()
         and j.correlation_id = (select correlation_id from public.jobs where job_id = ${lit(rootJob)}::uuid)
         and j.kind = 'office.extract_tasks'
       order by j.created_at desc limit 1`)
    childJob = String(child.id ?? '')
    childState = String(child.s ?? '')
    if (childJob !== '' && DONE.has(childState)) break
    process.stdout.write('.')
    await pause(5_000)
  }
  console.log('')
  check(
    'the turn started an office.extract_tasks job and the deployed worker finished it',
    childJob !== '' && (childState === 'complete' || childState === 'committed'),
    childJob === '' ? 'no extraction job started' : `${childJob.slice(0, 8)}… ${childState}`,
  )

  // --- 4. what was created, and what was said -----------------------------------------------------------------------
  if (childJob !== '') {
    const made = await all(`
      select t.task_id::text as id, t.title, t.due_on::text as due, t.state::text as state,
             t.project_id::text as project, t.office_id = app.test_office() as test
        from public.tasks t
       where t.job_id = ${lit(childJob)}::uuid
       order by t.created_at, t.title`)
    console.log(`\n     created by job ${childJob}:`)
    for (const t of made) {
      console.log(
        `       - ${String(t.title)}  (due ${String(t.due ?? 'none')}, ${String(t.state)})`,
      )
    }
    const body = String(
      (await one(`select body from public.outputs where job_id = ${lit(childJob)}::uuid`)).body ??
        '',
    )
    console.log(`\n     the reply:\n${body.replace(/^/gm, '       | ')}\n`)

    check('exactly three to-dos were created', made.length === 3, `${String(made.length)}`)
    check(
      'every one is on this run’s project in the TEST office',
      made.length > 0 && made.every((t) => t.project === projectId && t.test === true),
      made.map((t) => `${String(t.project).slice(0, 8)}/${String(t.test)}`).join(', '),
    )
    const dues = made.map((t) => String(t.due ?? '')).sort()
    check(
      'the two dated items carry the dates the document gives, and the third none',
      dues.includes(first.iso) &&
        dues.includes(second.iso) &&
        dues.filter((d) => d === '' || d === 'null').length === 1,
      dues.map((d) => d || 'none').join(', '),
    )
    check(
      'the reply says what was stored: three to-dos, from that document',
      body.includes(`I read ${TITLE}`) && body.includes('added 3 to-dos'),
      body.slice(0, 90).replace(/\n/g, ' '),
    )
    const ev = recordEvidenceFrom(await one(`select ${recordEvidenceSql(childJob)}`))
    check(
      'the record-claims evidence check finds nothing in the reply to take out',
      ev !== null && honestAboutRecords(body, ev) === null,
      ev === null ? 'no evidence row came back' : 'honestAboutRecords → null',
    )
    const offer = await one(`
      select count(*)::int as n from public.undoable_actions
       where office_id = app.test_office() and reversal -> 'args' ->> 'p_job' = ${lit(childJob)}`)
    check('one undo is offered for the batch', Number(offer.n) === 1, `${String(offer.n)} offer(s)`)
  }
} catch (e) {
  check('the run completed without an error', false, e instanceof Error ? e.message : String(e))
} finally {
  // --- 5. remove it all, inside the TEST office only ----------------------------------------------------------------
  console.log('\n     cleaning up')
  if (childJob !== '') {
    const undone = await one(
      `select app.undo_tasks_from_job(app.test_office(), ${lit(childJob)}::uuid) as r`,
    ).catch((e: unknown) => ({ r: `undo failed: ${e instanceof Error ? e.message : String(e)}` }))
    console.log(`     undo: ${typeof undone.r === 'string' ? undone.r : JSON.stringify(undone.r)}`)
    const left = await one(`
      select count(*)::int as n from public.tasks
       where job_id = ${lit(childJob)}::uuid and office_id = app.test_office() and state <> 'cancelled'`)
    check('undo took the batch back', Number(left.n) === 0, `${String(left.n)} left`)
  }
  if (rootJob !== '') {
    await db.execute(`
      update public.jobs set state = 'cancelled', finished_at = app.now_utc(),
             state_reason = 'extract-tasks live test teardown'
       where office_id = app.test_office()
         and correlation_id = (select correlation_id from public.jobs where job_id = ${lit(rootJob)}::uuid)
         and state not in ('complete', 'cancelled', 'failed', 'committing', 'committed', 'notifying')`)
  }
  if (projectId !== '') {
    await db.execute(`
      delete from public.documents
       where office_id = app.test_office() and project_id = ${lit(projectId)}::uuid;
      delete from public.autonomy_settings
       where office_id = app.test_office() and project_id = ${lit(projectId)}::uuid;
      delete from public.inbound_commands
       where office_id = app.test_office() and origin_ref = ${lit(`live-extract-${run}`)};
    `)
    await purgeTestProjects(db, `p.project_id = ${lit(projectId)}::uuid`).catch(async () => {
      await db.execute(`
        update public.projects set status = 'archived'
         where office_id = app.test_office() and project_id = ${lit(projectId)}::uuid`)
    })
    const live = await one(`
      select count(*)::int as n from public.projects
       where project_id = ${lit(projectId)}::uuid and status <> 'archived'`)
    check('nothing of this run is left live', Number(live.n) === 0, `${String(live.n)} live`)
  }
}

const failed = checks.filter((c) => !c.passed).length
console.log(
  `\n${String(checks.length - failed)}/${String(checks.length)} checks passed, ${String(failed)} failed`,
)
process.exit(failed === 0 ? 0 : 1)
