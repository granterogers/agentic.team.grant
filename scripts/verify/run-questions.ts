/**
 * The questions a suite's run left open, withdrawn, and their to-dos removed (#372).
 *
 * A suite that starts a composed request makes the office spawn children (an `office.pursue`, its steps). Under the
 * default autonomy a child pauses on approval and `raiseBlocker` files the question as an `assigned_to_human` to-do. The
 * suite's teardown cancelled the jobs, but a cancelled job does not close its question, so the blocker stayed open and
 * the to-do stayed in `public.tasks` (filtered from Grant's list as harness work, still debris that `check:leaks` finds).
 *
 * Withdrawn, not resolved, exactly as `purge:fixtures` withdraws a question whose project went away: nobody decided
 * anything. Withdrawing closes the linked to-do through `blockers_close_their_task`; the to-do is then deleted, because
 * `public.tasks` is not append-only and a harness to-do has no history worth keeping. Every job that descends from the
 * run's roots is covered, however deep the delegation went.
 */
import type { SqlExecutor } from '../../src/db/executor.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`

const descendants = (roots: readonly string[]): string => `
  with recursive run(job_id) as (
    select unnest(array[${roots.map((r) => `${lit(r)}::uuid`).join(', ')}])
    union
    select j.job_id from public.jobs j join run r on j.parent_job_id = r.job_id
  )`

export interface RunQuestions {
  /** Questions withdrawn now. */
  readonly withdrawn: number
  /** To-dos removed now (the questions' own, and any the run's jobs filed). */
  readonly removed: number
  /** What is still there afterwards: open questions of the run, plus its to-dos. Must be 0. */
  readonly left: number
}

export async function withdrawRunQuestions(
  db: SqlExecutor,
  roots: readonly string[],
  suite: string,
): Promise<RunQuestions> {
  const ids = roots.filter((r) => /^[0-9a-f-]{36}$/i.test(r))
  if (ids.length === 0) return { withdrawn: 0, removed: 0, left: 0 }
  const withdrawn = (
    await db.execute(`${descendants(ids)}
      update public.blockers b
         set state = 'withdrawn', resolved_at = app.now_utc(),
             resolution = ${lit(`withdrawn: ${suite} teardown; the run that asked is over`)}
       where b.job_id in (select job_id from run) and b.state = 'open'
      returning b.blocker_id`)
  ).rows.length
  const removed = (
    await db.execute(`${descendants(ids)}
      delete from public.tasks t
       where t.job_id in (select job_id from run)
          or t.satisfies_blocker in (select b.blocker_id from public.blockers b where b.job_id in (select job_id from run))
      returning t.task_id`)
  ).rows.length
  const left = Number(
    (
      await db.execute(`${descendants(ids)}
        select (select count(*) from public.blockers b where b.job_id in (select job_id from run) and b.state = 'open')
             + (select count(*) from public.tasks t where t.job_id in (select job_id from run)
                  or t.satisfies_blocker in (select b.blocker_id from public.blockers b
                                              where b.job_id in (select job_id from run)))
             as n`)
    ).rows[0]?.n ?? -1,
  )
  return { withdrawn, removed, left }
}
