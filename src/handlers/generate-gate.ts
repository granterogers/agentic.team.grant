/**
 * Making something in the notebook goes through the one boundary (#386).
 *
 * Grant, 0083: *"when it comes to any of the agents deciding to generate anything on the notebook, I would like manual
 * approval for that."* A generation spends the notebook's allowance and puts a new artifact in his account, so it ALWAYS
 * waits for his yes to exactly this request: a person's own message, an MCP client and a plan step all ask, as they did
 * before this module.
 *
 * What changed is WHO DECIDES. Until #386 the yes was found by `app.approval_verdict`, a third "approved?" test beside the
 * boundary, and the boundary (`mayStart`) was consulted only to refuse. Now the decision is `app.authorize_effect`, through
 * `mayAct`, like every other effect:
 *
 *   - the effect is the tool `notebook.write` with a fingerprint of exactly what would be generated - the project, the
 *     notebook, the kind of artifact and the instructions (`app.approval_fingerprint`, the same function the question's own
 *     fingerprint is computed with, so the question and the gate cannot drift apart);
 *   - `alwaysAsk`: a proceed from the dial, a standing yes or "you asked for this" is not a yes to a generation; only his
 *     answer to this fingerprint is (0083);
 *   - the dial set to observe, a switched-off tool and a No he gave before (to a turn that was not his own) refuse, before
 *     anything is asked;
 *   - the answer is looked for on the running job and on the job that asked (a yes starts a child of the asking job, and
 *     the child finds the yes on its parent, in the database - never in what the job carries).
 *
 * `app.approval_verdict` stays, as an independent witness that can only REFUSE: a job that carries a claim of approval
 * which no answered question backs, or one whose request changed after the yes, is refused in words. It no longer
 * approves anything except a question raised before approvals carried a fingerprint (accepted for in-flight work, as the
 * Run 3 recon asks of every migrated door).
 */
import { type Decision, mayAct } from '../agents/approval.ts'
import { to } from '../agents/destination.ts'
import type { SqlExecutor } from '../db/executor.ts'
import type { Job } from '../jobs/worker.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`

/** The tool a generation is authorised as: it writes into his notebook (0298 names `notebook.generate` as its deliverer). */
export const GENERATE_TOOL = 'notebook.write'

/** What he is told when a generation waits for his yes. */
export const GENERATION_WAITS =
  'Making something in the notebook spends its allowance and puts a new artifact in your account, so it always waits for your yes to exactly this request.'

/**
 * The fingerprint of exactly what this job would generate: the project, the notebook it would land in NOW, the kind of
 * artifact and the instructions. Computed by the database from the job's own request, with the notebook the project has
 * attached today, so a yes given for one notebook is not a yes for another.
 */
export const generationFingerprint = async (
  db: SqlExecutor,
  job: Job,
  notebookId: string,
): Promise<string> => {
  // raw-sql[2]: keyed by the claimed job; it reads the request of the job the worker holds.
  const { rows } = await db.execute(`
    select app.approval_fingerprint(
             ${job.projectId === null ? 'null' : `${lit(job.projectId)}::uuid`},
             'notebook.generate',
             coalesce(pinned_config, '{}'::jsonb) || jsonb_build_object('notebook', ${lit(notebookId)}::text)
           ) as fp
      from public.jobs where job_id = ${lit(job.jobId)}::uuid
  `)
  const fp = (rows[0] as { fp?: unknown } | undefined)?.fp
  if (typeof fp !== 'string' || fp === '') {
    throw new Error('could not say what this generation would make, so nothing was started')
  }
  return fp
}

export type GenerationGate =
  /** His yes to exactly this, on `askingJob` (the running job, or the job that asked). */
  | { readonly go: true; readonly askingJob: string; readonly because: string }
  /** The policy says no: a dial set to observe, a switched-off tool, a No that stands. */
  | {
      readonly go: false
      readonly ask: false
      readonly because: string
      readonly remembered: boolean
    }
  /** Nothing has said yes to this yet: the question is to be asked. */
  | { readonly go: false; readonly ask: true; readonly because: string }

/**
 * May this generation start? The boundary, asked about exactly this request.
 *
 * Refusals come from the running job's own decision only: its parent is consulted for one thing, his yes to this exact
 * fingerprint, because a No he gave on an earlier turn must not silence a request he has just made himself (his own turn
 * reads to the policy as asked for, and a remembered No does not outrank that - it asks again).
 */
export const mayGenerate = async (
  db: SqlExecutor,
  job: Job,
  fingerprint: string,
  /**
   * The notebook the generation writes into (#514). A generation always waits for his yes anyway; naming the notebook
   * keeps the reason honest (an attached notebook is the office's own), and absent it reads as outside.
   */
  notebook?: string,
): Promise<GenerationGate> => {
  const base = {
    projectId: job.projectId,
    tool: GENERATE_TOOL,
    audience: 'office' as const,
    fingerprint,
    alwaysAsk: GENERATION_WAITS,
    ...(notebook === undefined ? {} : { destination: to.notebook(notebook) }),
  }
  const own: Decision = await mayAct(db, { ...base, jobAskedFor: job.jobId, job: job.jobId })
  if (own.verdict === 'proceed') return { go: true, askingJob: job.jobId, because: own.because }
  if (own.verdict === 'refuse') {
    return { go: false, ask: false, because: own.because, remembered: own.remembered }
  }

  // raw-sql[2]: keyed by the claimed job; it reads the parent pointer of the job the worker holds.
  const { rows } = await db.execute(
    `select parent_job_id::text as p from public.jobs where job_id = ${lit(job.jobId)}::uuid`,
  )
  const parent = (rows[0] as { p?: string | null } | undefined)?.p
  if (typeof parent === 'string' && parent !== '') {
    const via = await mayAct(db, { ...base, job: parent })
    if (via.verdict === 'proceed' && via.approved) {
      return { go: true, askingJob: parent, because: via.because }
    }
  }
  return { go: false, ask: true, because: own.because }
}

/**
 * The question his yes was given on: the claim on the effect is made against it, so one yes is one generation however
 * many times the work is retried or deferred. Read from the database, never from what the job carries.
 */
export const answeredQuestion = async (
  db: SqlExecutor,
  askingJob: string,
  fingerprint: string,
): Promise<string | null> => {
  const { rows } = await db.execute(`
    select blocker_id::text as id from public.blockers
     where office_id = app.job_office(${lit(askingJob)}::uuid)
       and job_id = ${lit(askingJob)}::uuid
       and action_fingerprint = ${lit(fingerprint)}
       and state = 'resolved'
     order by resolved_at desc
     limit 1
  `)
  const id = (rows[0] as { id?: unknown } | undefined)?.id
  return typeof id === 'string' && id !== '' ? id : null
}

/** How the question names the generation: the kind, the notebook, and his instructions when he gave any. */
export const generationWhat = (
  label: string,
  notebookName: string,
  instructions: string | undefined,
): string => {
  const said = instructions?.replace(/\s+/g, ' ').trim() ?? ''
  const shown = said.length > 240 ? `${said.slice(0, 239)}…` : said
  return shown === ''
    ? `${label} for “${notebookName}”`
    : `${label} for “${notebookName}”, with the instructions “${shown}”,`
}
