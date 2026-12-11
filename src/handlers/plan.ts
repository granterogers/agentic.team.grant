/**
 * Carrying out a plan Grant approved.
 *
 * `src/agents/plan.ts` reads the instruction and writes the plan;
 * `office.instruction` shows it and holds it; 0087 turns a Go ahead into one
 * job of this kind carrying the plan in `pinned_config`. This is the part that
 * does it.
 *
 * ## Each step becomes a job, not a line of code
 *
 * The steps are `notebook.add_source`, `notebook.generate` and `notebook.ask`,
 * which already exist, are already metered against the notebook's allowance
 * (0078), and already gate generation behind its own approval (0083). A plan
 * executor that did the work itself would be a second implementation of all
 * three, and the first thing to drift would be the meter.
 *
 * So this schedules, and the steps run themselves.
 *
 * ## Ordering is a delay, and the delay is a guess
 *
 * A question about a video cannot be asked until Google has transcribed it, and
 * nothing tells us when that finished — `sources.list` reports a status, so the
 * ask step checks it and defers itself rather than trusting a timer. What is
 * scheduled here is a first attempt a few minutes out; the honesty is in the
 * step, not in the arithmetic.
 *
 * ## Creating a project creates three things
 *
 * A notebook in Google, a project row, and the attachment that ties them —
 * because "a new notebook project called AI Learning" is all three and Grant
 * should not have to make any of them by hand. The notebook is made FIRST: a
 * project with no attachment violates 0067's rule, so there would be nothing to
 * attach it to if the order were reversed.
 */

import { mayAct, recordRefusal } from '../agents/approval.ts'
import { LINK_LABEL } from '../agents/links.ts'
import { stoppedPartWay } from '../agents/pause-words.ts'
import type { Step } from '../agents/plan.ts'
import type { SqlExecutor } from '../db/executor.ts'
import { raiseBlocker } from '../inference/record.ts'
import { type Outcome, runSteps } from '../jobs/checkpoint.ts'

const EXTERNAL_STEPS: ReadonlySet<string> = new Set([
  'create_project',
  'add_source',
  'generate',
  'ask',
  'new_notebook',
  'push_document',
])

/** The steps the dial may start without a go-ahead; the same list `runsOnTheDial` in plan.ts holds the say-back to. */
const DIAL_STEPS: ReadonlySet<string> = new Set([
  'new_notebook',
  'push_document',
  'generate',
  'add_source',
  'ask',
  'bring_back',
])

import { callerArgs } from '../jobs/fence.ts'
import type { Handler, HandlerOutput, Job } from '../jobs/worker.ts'
import { NotebookActions } from '../notebook/actions.ts'
import { makeNotebookForProject, type NotebookMaker } from '../notebook/make-for-project.ts'
import { checkApproval, mayStart, refusedApproval } from './approval-gate.ts'
import {
  ATTACH_NO,
  ATTACH_YES,
  type AttachTarget,
  attachAction,
  attachDestination,
  attachEffect,
  attachFingerprint,
  attachScope,
  attachWriteTool,
} from './attach-gate.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`

/** Long enough for Google to transcribe a video; the step re-checks anyway. */
const FIRST_ASK_DELAY = '3 minutes'

const payloadOf = async (db: SqlExecutor, job: Job): Promise<Record<string, unknown>> => {
  // raw-sql[2]: keyed by the claimed job; it reads the payload of the job the worker holds.
  const { rows } = await db.execute(
    `select pinned_config from public.jobs where job_id = ${lit(job.jobId)}::uuid`,
  )
  return ((rows[0] as { pinned_config?: Record<string, unknown> } | undefined)?.pinned_config ??
    {}) as Record<string, unknown>
}

const done = (body: string, sources: readonly string[]): HandlerOutput =>
  ({
    body,
    confidence: 'high',
    evidence: 'verified',
    sources,
    contradictions: null,
    path: 'deterministic_retrieval',
    model: null,
  }) satisfies HandlerOutput

/**
 * A project this plan MADE is one a person asked for, so its normal Slack channel is part of what was asked
 * (decision 2). Whether this job is a person's own turn is the database's to say (`app.person_provenance`, from the
 * job's origin); a plan a duty or a forwarded message started leaves nothing behind and its channel asks.
 */
const recordChannelAuthority = async (
  db: SqlExecutor,
  projectId: string,
  jobId: string,
): Promise<void> => {
  await db
    .execute(
      `select app.record_channel_authority(app.job_office(${lit(jobId)}::uuid), ${lit(projectId)}::uuid, null, ${lit(jobId)}::uuid)`,
    )
    .catch(() => undefined)
}

export function planHandler(
  db: SqlExecutor,
  /** The seam a replica proof uses for the notebook a `new_notebook` step makes; production reads the Vault. */
  opts: { readonly notebookMaker?: () => Promise<NotebookMaker | null> } = {},
): Handler {
  return {
    kind: 'office.execute_plan',
    handle: async (job: Job): Promise<HandlerOutput> => {
      const payload = await payloadOf(db, job)
      const steps = (payload.plan_steps ?? []) as Step[]
      if (!Array.isArray(steps) || steps.length === 0) {
        throw new Error('this plan has no steps')
      }

      /*
        THE APPROVAL, ASKED OF THE QUESTION (0616). This handler had no gate at all: whatever put a plan
        in a job's config and queued it was carried out. It asks the database whether the question this job
        names is real, was answered yes by a person, and is about THESE steps, and then the boundary every
        other effect goes through. A plan that changed between the question and the answer does not run.
      */
      const approval = await checkApproval(db, job.jobId)
      /*
        OR THE DIAL, ASKED AGAIN HERE (live test of 11 December 2026, bug 5). A plan the conversation started without a
        question (`by_dial`) runs only when, at this moment, every step is one the dial may start, the project's dial is
        `act`, and the turn that made this job is a person's own (`app.person_provenance`, read from the parent job's
        origin). The payload's `by_dial` is a claim, never evidence: with any of the three false this is "nothing has
        been approved", exactly as before. An approval that exists is checked as it always was.
      */
      const dialStarts =
        approval.state === 'none' &&
        payload.by_dial === true &&
        job.projectId !== null &&
        steps.every((s) => DIAL_STEPS.has(String(s.kind)))
          ? await db
              .execute(`
                select (app.autonomy_for_in(j.office_id, j.project_id) = 'act'
                        and app.person_provenance(null, j.parent_job_id) is not null) as ok
                  from public.jobs j
                 where j.job_id = ${lit(job.jobId)}::uuid
                   and j.office_id = app.job_office(${lit(job.jobId)}::uuid)
                   and j.project_id = ${lit(job.projectId)}::uuid`)
              .then((r) => (r.rows[0] as { ok?: boolean } | undefined)?.ok === true)
              .catch(() => false)
          : false
      const start = dialStarts
        ? ({ ok: true } as const)
        : await mayStart(db, job, approval, 'notebook.write')
      if (!start.ok) {
        return await refusedApproval(db, job, 'carry out this plan', start.why)
      }

      /*
        EACH STEP ONCE (0616). A plan that makes a notebook in Google and then a project row failed
        between the two on a bad night and the retry made a SECOND notebook. Every step is a checkpointed
        step now: a finished one is skipped on the retry and its result carried forward, and the one that
        acts outside the office (creating the notebook) parks for a person if it was interrupted, instead
        of being run again. What each step leaves is the state the next one starts from.
      */
      type Acc = {
        projectId: string | null
        projectName: string
        said: string[]
        references: string[]
        /** Why the plan stopped part way, in words, when a step could not do its part: nothing after it is started. */
        blocked?: string
      }
      const stateBefore = (done: Readonly<Record<string, Outcome>>, index: number): Acc => {
        for (let i = index - 1; i >= 0; i -= 1) {
          const stored = done[stepName(i)]
          if (stored !== undefined) return structuredClone(stored) as unknown as Acc
        }
        return { projectId: job.projectId, projectName: '', said: [], references: [] }
      }
      const stepName = (i: number): string => `${String(i)}:${String(steps[i]?.kind)}`

      // The credential is checked BEFORE any step is claimed: a plan that cannot make its notebook
      // must fail cleanly at the start, not after an external claim has been opened for nothing.
      if (
        steps.some((x) => x.kind === 'create_project') &&
        (await NotebookActions.fromVault(db)) === null
      ) {
        throw new Error('no NotebookLM credential in the vault; cannot make a notebook')
      }

      const run = await runSteps(
        db,
        job.jobId,
        'office.execute_plan@1',
        steps.map((step, index) => ({
          name: stepName(index),
          // A step that makes something the office cannot take back - a notebook at Google, or a job
          // that will go and act - is EXTERNAL: a crash between the effect and its record parks the
          // plan for a person instead of doing it a second time (review of Run 3, F5).
          effect: EXTERNAL_STEPS.has(step.kind) ? ('external' as const) : ('local' as const),
          run: async (done: Readonly<Record<string, Outcome>>) => {
            const acc = stateBefore(done, index)
            let effectRef: string | undefined

            if (step.kind === 'use_project') {
              // Already exists — ours, or one of Grant's the resolver matched by
              // name. Adopt it rather than making a second: `hq_create_project` is
              // idempotent on the slug, so a project we already run is found and a
              // notebook of his we have never seen gets a project around it.
              const { rows } = await db.execute(`
                select app.hq_create_project(
                  app.job_office(${lit(job.jobId)}::uuid),
                  ${lit(step.name)}, 'notebooklm', ${lit(step.notebookRef)}, ${lit(step.name)}
                ) as r
              `)
              const made = (rows[0] as { r: { error?: string; project_id?: string } }).r
              if (made.project_id !== undefined) {
                acc.projectId = String(made.project_id)
                await recordChannelAuthority(db, acc.projectId, job.jobId)
              } else {
                const found = await db.execute(`
                  select project_id::text as project_id from public.projects p
                   join public.project_attachments a using (project_id)
                   where p.office_id = app.job_office(${lit(job.jobId)}::uuid)
                     and a.external_ref = ${lit(step.notebookRef)} limit 1
                `)
                const row = found.rows[0] as { project_id?: string } | undefined
                if (row?.project_id === undefined) throw new Error(String(made.error))
                acc.projectId = row.project_id
              }
              acc.projectName = step.name
              acc.said.push(`working in your existing “${step.name}”`)
              acc.references.push(`notebooklm:${step.notebookRef} ${step.name}`)
              return { outcome: acc as unknown as Outcome }
            }

            if (step.kind === 'project') {
              // Unresolved: the handler is supposed to have decided before this ran.
              // Refusing beats guessing — guessing is what made the duplicate.
              throw new Error(
                `I do not know whether “${step.name}” already exists, and I am not going to guess`,
              )
            }

            if (step.kind === 'create_project') {
              const actions = await NotebookActions.fromVault(db)
              if (actions === null) {
                throw new Error('no NotebookLM credential in the vault; cannot make a notebook')
              }
              // The notebook first: 0067 refuses a project with no attachment, so
              // reversing this order leaves nothing to attach.
              const notebook = await actions.createNotebook(step.name)
              effectRef = notebook.id
              const { rows } = await db.execute(`
                select app.hq_create_project(
                  app.job_office(${lit(job.jobId)}::uuid),
                  ${lit(step.name)}, 'notebooklm', ${lit(notebook.id)}, ${lit(step.name)}
                ) as r
              `)
              const made = (
                rows[0] as { r: { error?: string; project_id?: string; slug?: string } }
              ).r
              if (made.error !== undefined) throw new Error(String(made.error))
              acc.projectId = String(made.project_id)
              await recordChannelAuthority(db, acc.projectId, job.jobId)
              acc.projectName = step.name
              // Artifacts belong here too, not just documents. Without a `home`
              // the generate handler falls back to "any notebook source", which is
              // the same notebook today and would not be once a second is attached.
              await db.execute(`
                update public.project_attachments
                   set role = 'home', artifact_kind = 'artifact'
                 where project_id = ${lit(acc.projectId)}::uuid and connector = 'notebooklm'
                   and project_id in (select op.project_id from public.projects op
                                       where op.office_id = app.job_office(${lit(job.jobId)}::uuid))
              `)
              acc.said.push(`started “${step.name}” with a new notebook`)
              acc.references.push(`notebooklm:${notebook.id} ${step.name}`)
              return { outcome: acc as unknown as Outcome, effectRef }
            }

            if (acc.projectId === null) throw new Error('no project to carry this plan out in')
            // A step that could not do its part stops the plan: generating into a notebook that was never made is
            // the failure this exists to prevent.
            if (acc.blocked !== undefined) return { outcome: acc as unknown as Outcome }

            switch (step.kind) {
              case 'new_notebook': {
                if (step.existing !== undefined) {
                  acc.said.push('used this project’s notebook rather than make a second')
                  acc.references.push(`notebooklm:${step.existing}`)
                  break
                }
                const named = (
                  await db.execute(`
                    select name from public.projects
                     where office_id = app.job_office(${lit(job.jobId)}::uuid)
                       and project_id = ${lit(acc.projectId)}::uuid`)
                ).rows[0] as { name?: string } | undefined
                const title = step.title ?? String(named?.name ?? 'Project notebook')
                // Reads his notebooks before it creates, uses one of the same name, and attaches it as the project's
                // home notebook when it has none: the same door the single-step request uses (B2-13).
                const made = await makeNotebookForProject(
                  db,
                  job.jobId,
                  acc.projectId,
                  title,
                  opts.notebookMaker,
                )
                if (!/\bIt is attached to\b/.test(made)) {
                  acc.blocked = made
                  break
                }
                const link = /https:\/\/notebooklm\.google\.com\/notebook\/\S+/.exec(made)?.[0]
                acc.said.push(
                  /^You already have/.test(made)
                    ? `used your existing notebook “${title}”${link === undefined ? '' : ` (${link})`} and attached it here`
                    : `made the notebook “${title}”${link === undefined ? '' : ` (${link})`} and attached it here`,
                )
                if (link !== undefined) acc.references.push(link)
                break
              }

              case 'push_document': {
                /*
                  "From the briefing": the newest document of THIS project whose title carries his words, in play and with
                  text. Put in by `notebook.push_document`, which asks its own boundary (`governEffect`). None found is
                  said, and the plan carries on: a notebook with no source is still a notebook he asked for.
                */
                const words = step.phrase
                  .toLowerCase()
                  .replace(/[^a-z0-9 -]/g, ' ')
                  .split(/\s+/)
                  .filter((w) => w.length > 2)
                const found =
                  words.length === 0
                    ? undefined
                    : ((
                        await db.execute(`
                          select d.document_id::text as id, d.title
                            from public.documents d
                           where d.office_id = app.job_office(${lit(job.jobId)}::uuid)
                             and d.project_id = ${lit(acc.projectId)}::uuid
                             and coalesce(d.content_chars, 0) > 0
                             and app.document_in_play(d.state, d.origin, d.project_id, d.connector, d.external_parent_ref)
                             and ${words.map((w) => `d.title ilike ${lit(`%${w}%`)}`).join(' and ')}
                           order by d.updated_at desc nulls last, d.created_at desc
                           limit 1`)
                      ).rows[0] as { id: string; title: string } | undefined)
                if (found === undefined) {
                  acc.said.push(
                    `found no document called “${step.phrase}” in this project, so nothing was put into the notebook from it`,
                  )
                  break
                }
                await child(db, job, acc.projectId, 'notebook.push_document', {
                  document_id: found.id,
                })
                acc.said.push(`sending “${found.title}” to the notebook`)
                acc.references.push(`document:${found.id}`)
                break
              }

              case 'bring_back': {
                acc.said.push(
                  'it comes back into this project when it is ready (the file, or its link when NotebookLM gives no file)',
                )
                break
              }

              case 'attach': {
                /*
                  A WRITE-CAPABLE ATTACHMENT IS ASKED ABOUT AT THE MOMENT OF DOING (#393).

                  A notebook attached here is where the office writes from then on, so the step asks the one boundary
                  about exactly this attach - {project, connector, ref} - the way every plan step does: an answer he
                  already gave to it decides, a No stands, and an `ask` pauses the plan on a question that names the
                  target, which his answer resumes. The plan's own approval is about the plan as it was written; a
                  plan carried out later, or on a turn nobody asked for, asks about the attach itself. A Notion page
                  attached as a source is only read and is attached as before.
                */
                const connector = step.link.kind === 'notion' ? 'notion' : 'notebooklm'
                const role = step.link.kind === 'notebooklm' ? 'home' : 'source'
                const tool = attachWriteTool(connector, role)
                if (tool !== null) {
                  const named = (
                    await db.execute(`
                      select name from public.projects
                       where office_id = app.job_office(${lit(job.jobId)}::uuid)
                         and project_id = ${lit(acc.projectId)}::uuid
                    `)
                  ).rows[0] as { name?: string } | undefined
                  const target: AttachTarget = {
                    projectId: acc.projectId,
                    projectName: String(named?.name ?? (acc.projectName || 'this project')),
                    connector,
                    ref: step.link.ref,
                    role,
                    label: `the ${LINK_LABEL[step.link.kind]} ${step.link.url}`,
                  }
                  const fp = await attachFingerprint(target, tool)
                  const attachDecision = await mayAct(db, {
                    projectId: acc.projectId,
                    tool,
                    jobAskedFor: job.jobId,
                    job: job.jobId,
                    audience: 'office',
                    fingerprint: fp,
                    scope: attachScope(target),
                    destination: attachDestination(target),
                  })
                  if (attachDecision.verdict === 'refuse') {
                    if (!attachDecision.declined) {
                      await recordRefusal(db, {
                        jobId: job.jobId,
                        tool,
                        because: attachDecision.because,
                        noticedBy: 'chief-of-staff',
                      })
                    }
                    acc.said.push(
                      `did not attach ${target.label}: ${attachDecision.because.trim().replace(/[.\s]+$/, '')}`,
                    )
                    break
                  }
                  if (attachDecision.verdict === 'ask') {
                    const ask = attachEffect(target, tool)
                    await raiseBlocker(db, {
                      jobId: job.jobId,
                      projectId: acc.projectId,
                      requestedAction: `${ask.summary}\n\n${ask.detail ?? ''}`.trim(),
                      whyNeeded: attachDecision.because,
                      consequencesOfDelay: 'The rest of the plan waits until you answer.',
                      approvalOptions: [ATTACH_YES, ATTACH_NO],
                      declineOption: ATTACH_NO,
                      actionFingerprint: fp,
                      originatingAgent: 'chief-of-staff',
                      workCanContinue: false,
                    })
                    return {
                      pause: {
                        reason: 'awaiting_approval',
                        detail: `${tool}: attaching it is what lets me write there later, so it waits for your answer.`,
                        resumeWhen: 'Answer the question about it and I will carry on from here.',
                        // A clock cannot answer a question (see perform.ts).
                        resumable: false,
                        binds: {
                          ...attachAction(target, tool),
                          why: `attach ${target.label} to “${target.projectName}”`,
                        },
                      },
                    }
                  }
                }
                const { rows } = await db.execute(`
                  select app.hq_attach(
                    app.job_office(${lit(job.jobId)}::uuid),
                    (select slug from public.projects
                      where office_id = app.job_office(${lit(job.jobId)}::uuid)
                        and project_id = ${lit(acc.projectId)}::uuid),
                    ${lit(step.link.kind === 'notion' ? 'notion' : 'notebooklm')},
                    ${lit(step.link.ref)},
                    ${step.link.kind === 'notebooklm' ? "'home'" : "'source'"},
                    ${step.link.kind === 'notebooklm' ? "'artifact'" : 'null'},
                    null
                  ) as r
                `)
                const r = (rows[0] as { r: { error?: string } }).r
                acc.said.push(
                  r.error === undefined ? 'attached it' : `could not attach it: ${r.error}`,
                )
                break
              }

              case 'add_source': {
                await child(db, job, acc.projectId, 'notebook.add_source', {
                  url: step.link.url,
                  kind: step.link.kind,
                })
                acc.said.push(`sending ${step.link.url} to the notebook`)
                break
              }

              case 'generate': {
                // No delay and no silence: the generate handler asks Grant for
                // permission itself (0083), which is the message he gets next.
                await child(db, job, acc.projectId, 'notebook.generate', { kind: step.artifact })
                acc.said.push(`queued the ${step.artifact} — I will ask before making it`)
                break
              }

              case 'ask': {
                // After the sources, and the step checks their status before
                // answering rather than trusting this number.
                await child(
                  db,
                  job,
                  acc.projectId,
                  'notebook.ask',
                  { question: step.question, await_sources: true },
                  FIRST_ASK_DELAY,
                )
                acc.said.push('will read it and come back to you here')
                break
              }
            }
            return { outcome: acc as unknown as Outcome }
          },
        })),
        job,
      )

      if (run.kind === 'paused') {
        // A pause is an outcome, not a failure: the attempt is not burned, and the job says where it
        // stopped and what a person has to check.
        // In plain words (pause-words.ts): the plan's own step codes are not for the person.
        return done(stoppedPartWay(run.pause), [`job:${job.jobId}`])
      }
      if (run.kind === 'stopped') {
        return done('Stopped, as you asked.', [`job:${job.jobId}`])
      }

      const last = steps.length === 0 ? undefined : run.outcomes[stepName(steps.length - 1)]
      const acc = (last ?? {
        projectId: job.projectId,
        projectName: '',
        said: [],
        references: [],
      }) as unknown as Acc
      if (acc.blocked !== undefined) {
        return done(
          `${acc.blocked}\n\nI stopped the plan there, so nothing after it was started` +
            (acc.said.length === 0 ? '.' : ` (before it I ${acc.said.join(', ')}).`),
          acc.references.length > 0 ? acc.references : [`job:${job.jobId}`],
        )
      }
      const list =
        acc.said.length === 1
          ? (acc.said[0] as string)
          : `${acc.said.slice(0, -1).join(', ')}, and ${String(acc.said.at(-1))}`
      return done(
        `Right — ${list}.` +
          (acc.projectName === '' ? '' : ` Everything for this is under “${acc.projectName}”.`),
        acc.references.length > 0 ? acc.references : [`job:${job.jobId}`],
      )
    },
  }
}

/**
 * One step, as a job on the right project.
 *
 * `enqueue_child` inherits the parent's project, and for a plan that created a
 * project the parent's is the wrong one — `enqueue_inbound` picked the most
 * recently updated active project for the message that started all this. So the
 * project is set explicitly afterwards, in the same statement.
 */
async function child(
  db: SqlExecutor,
  job: Job,
  projectId: string,
  kind: string,
  payload: Record<string, unknown>,
  delay = '0',
): Promise<void> {
  // The project as a PARAMETER (0090). The first version wrapped the enqueue in
  // a CTE and updated the row afterwards in the same statement — where the
  // UPDATE's snapshot predates the insert the CTE performed, so it matched
  // nothing, raised nothing, and left every step of the plan on the parent's
  // project. Grant's video went into the wrong notebook and both outputs read
  // as success.
  await db.execute(`
    select app.enqueue_child(
      app.job_office(${lit(job.jobId)}::uuid), ${lit(job.jobId)}::uuid, ${lit(kind)},
      ${lit(JSON.stringify(payload))}::jsonb,
      ${lit(delay)}::interval, true, ${lit(projectId)}::uuid${callerArgs(job)}
    )
  `)
}
