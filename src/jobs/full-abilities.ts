/**
 * The TEST office has full abilities while the owner's switch is on (1192, ADR-0105).
 *
 * Grant, 11 December 2026: "give the test office full abilities". Harness and synthetic work is contained wherever it
 * would reach outside the office (src/jobs/containment.ts for outward job kinds, `app.harness_browsing` for a web
 * search). In the TEST office, while `system_config` `test.office_full_abilities` is true, it is not: it reaches the
 * outside world as any office does, with the TEST office's own connections.
 *
 * The database answers (`app.job_has_full_abilities`: the job's own office is `app.test_office()`, the switch is on,
 * neither the job nor its project is a fixture). This side checks the office again, independently: the job's office
 * must be the TEST office, read in the same statement. So an answer of true for a job of any other office (a bad patch,
 * a forged row, a later change to the SQL) is still a refusal here. Anything unreadable is a refusal.
 */
import type { SqlExecutor } from '../db/executor.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** What the database said about one job. */
export interface FullAbilitiesRow {
  /** `app.job_has_full_abilities(job)`. */
  readonly full?: unknown
  /** `app.test_office()`, as text. */
  readonly testOffice?: unknown
  /** The job's own office, as text. */
  readonly office?: unknown
}

/**
 * The decision, as a pure function: only a plain `true` from the database AND a job whose office is the TEST office.
 * A missing TEST office, a missing job, a non-uuid, a different office or any answer but `true` is no.
 */
export const fullAbilitiesLet = (row: FullAbilitiesRow | undefined): boolean =>
  row !== undefined &&
  row.full === true &&
  typeof row.testOffice === 'string' &&
  UUID.test(row.testOffice) &&
  typeof row.office === 'string' &&
  row.office.toLowerCase() === row.testOffice.toLowerCase()

/** The statement the decision reads: one row, keyed by the job. */
export const fullAbilitiesSql = (jobId: string): string =>
  `select app.job_has_full_abilities(${lit(jobId)}::uuid) as full,
          app.test_office()::text as "testOffice",
          (select j.office_id::text from public.jobs j where j.job_id = ${lit(jobId)}::uuid) as office`

/**
 * May this job, which containment would otherwise stop, reach outside because it is the TEST office's own work and the
 * owner's switch is on? False on any error: a database without 1192, a refusal, an unreadable answer.
 */
export const hasFullAbilities = async (db: SqlExecutor, jobId: string): Promise<boolean> => {
  if (!UUID.test(jobId)) return false
  try {
    // raw-sql[2]: keyed by the claimed job; it reads the TEST office's switch for the job the worker holds.
    const { rows } = await db.execute(fullAbilitiesSql(jobId))
    return fullAbilitiesLet(rows[0] as FullAbilitiesRow | undefined)
  } catch {
    return false
  }
}
