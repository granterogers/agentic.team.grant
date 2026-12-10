/**
 * May the office do this without asking? (#15)
 *
 * ## The gap this closes
 *
 * #15's title is *"the system interrupts on everything or nothing"*, and the
 * cause was not a missing feature. Every part of the answer existed:
 *
 *   * `tool_permissions.level` is 0/1/2/3 across 22 tools — the action class;
 *   * `public.autonomy_level` and `app.autonomy_for(project)` — the dial,
 *     project over global, conservative default;
 *   * `public.blockers` — the surfacing, with 397 resolved rows.
 *
 * Nothing joined them. `app.autonomy_for` was in `check:callers`' baseline,
 * which is to say **the dial Grant can set from the Settings page decided
 * nothing at all**, and `handlers/drive.ts` asked unconditionally — while
 * offering him, as one of its options, *"Just tell me when things land here,
 * do not ask again"*, which nothing could honour.
 *
 * ## Where the decision lives, and why it is not here
 *
 * In SQL (`app.may_act`), not in this file. The matrix is a table so Grant can
 * change a cell without a code change (0366's rule about a list in TypeScript
 * being one he cannot add to), the tool's level is a column, the autonomy is a
 * function, and the standing authorizations are rows. A TypeScript copy of that
 * resolution would be a second implementation of the same rule — and this
 * repository's own listing has 0303, 0304 and 0310 on what the copy costs.
 *
 * So this module is the CALLER's side: ask, shape the answer, and make sure a
 * refusal is never silent.
 *
 * ## The rule a refusal has to obey
 *
 * #211: a gate that refuses without recording is a lost answer, not a saved
 * one. Three jobs went to `failed` with nothing anywhere Grant looks. A policy
 * refusal writes a `needs_permission` impediment, which is what the Governance
 * page reads.
 */

import type { SqlExecutor } from '../db/executor.ts'
import { raiseBlocker } from '../inference/record.ts'
import {
  type Audience,
  type Destination,
  delivers,
  destinationToAsk,
  reachOf,
  readDerived,
} from './destination.ts'
import { degradeForFallback, FALLBACK_BECAUSE } from './fallback-policy.ts'

/** Single-quote escaping for SQL literals. Nothing here is ever a secret. */
const lit = (value: string): string => `'${value.replace(/'/g, "''")}'`
const uuidOrNull = (value: string | null | undefined): string =>
  value === null || value === undefined || value === '' ? 'null' : `${lit(value)}::uuid`

export type Verdict = 'proceed' | 'ask' | 'refuse'

/** The standing authorization that decided it, when one did. */
export interface Standing {
  readonly id: string
  /** "everywhere" or "this project" — the words the page shows. */
  readonly scope: string
  readonly reason: string
  readonly since: string
  readonly until: string | null
}

export interface Decision {
  readonly verdict: Verdict
  readonly tool: string
  /**
   * A sentence a person can read. Never a code, because a refusal Grant cannot
   * read the reason for is a refusal he switches off — which is the failure
   * mode `verify:hq`'s token-shape list already taught this repository once.
   */
  readonly because: string
  /** 0 read · 1 internal write · 2 outward · 3 consequential. Absent for an unknown tool. */
  readonly actionLevel: number | null
  readonly autonomy: string | null
  readonly standing: Standing | null
  /** Whether a person asked for this run, rather than a schedule (0423). */
  readonly askedFor: boolean
  /** He said yes to exactly this action (0611). */
  readonly approved: boolean
  /** He said no to this, now or inside the refusal window (0611). */
  readonly declined: boolean
  /** The No was given before this run - the office must not ask again (0611). */
  readonly remembered: boolean
  /** Why, as a code a caller can branch on without reading English. */
  readonly reason: string | null
}

interface RawDecision {
  verdict?: string
  tool?: string
  because?: string
  action_level?: number
  autonomy?: string
  asked_for?: boolean
  approved?: boolean
  declined?: boolean
  remembered?: boolean
  reason?: string
  standing?: {
    id?: string
    scope?: string
    reason?: string
    since?: string
    until?: string | null
  } | null
}

const VERDICTS: ReadonlySet<string> = new Set(['proceed', 'ask', 'refuse'])

/**
 * Ask the policy.
 *
 * `projectId` may be null: a global instruction has no project, and
 * `autonomy_for(null)` is the global setting, which is the right answer rather
 * than a missing one.
 *
 * An unreadable answer is `ask`, never `proceed`. A missing configuration must
 * not read as permission — the same argument `app.autonomy_for` makes about
 * its own default, and the reason this does not `catch` into a boolean.
 */
export const mayAct = async (
  db: SqlExecutor,
  where: {
    readonly projectId?: string | null | undefined
    readonly tool: string
    /**
     * The job whose PURPOSE this tool is — not merely the job that is running.
     *
     * 0423 lets work a person asked for proceed without asking again, and the
     * name here is doing real work. `drive.watch` is asked for by a person when
     * he presses Check now, but what he asked for is a LOOK at the folder; the
     * ingest is something the job might additionally do, and treating his
     * request as consent for it would be reading "check that folder" as "and
     * take in whatever is there".
     *
     * So: pass the job when the tool is what was asked for, and leave it out
     * when the tool is a side effect of the asking. Left out reads as
     * unprompted, which is the conservative direction and the right default
     * for anything a caller is unsure about.
     */
    readonly jobAskedFor?: string | null | undefined
    /**
     * The specialist doing this, when a specialist is (0611). Named, they must
     * hold the tool: what a plan says or a prompt claims is not a grant. Absent
     * means the office acting as itself.
     */
    readonly staff?: string | null | undefined
    /**
     * Who this reaches, as the caller DECLARES it. `outside` can never proceed on its own (0611). For a capability that
     * delivers somewhere this is only a floor of its own: the destination decides too (`destination`, #514).
     */
    readonly audience?: 'office' | 'grant' | 'outside' | null | undefined
    /**
     * Where a delivery goes, as the code performing it names it (#514, ADR-0093). For a capability that delivers
     * (`delivers()`: slack.post, calendar.write, notebook.write, notion.write, task.board.write, gmail.*) the boundary is
     * given the larger of the declared audience and the one this destination proves, and a destination that is absent,
     * of the wrong kind or unprovable is OUTSIDE: forgetting to say where fails closed. Ignored for every other tool.
     */
    readonly destination?: Destination | null | undefined
    /**
     * The exact action, for an answer already given to bind to (0611). The job
     * whose answer counts is `job`, which is the one running.
     */
    readonly fingerprint?: string | null | undefined
    /** The pre-0611 shape of the same fingerprint, for a step already in flight (0611). */
    readonly legacyFingerprint?: string | null | undefined
    readonly job?: string | null | undefined
    /**
     * The destination being written to, for a tool that is authorised per destination (0640). A standing yes for one
     * Notion database or one task board is honoured only for that one; absent, a scoped tool's standing yes is never
     * seen, so forgetting to say where fails closed.
     */
    readonly scope?: string | null | undefined
    /**
     * An effect that always waits for his yes to exactly this action, whatever the dial, a standing yes or "you asked
     * for this" would otherwise allow (#386: a notebook generation, 0083). The sentence is what he is told when it waits.
     *
     * It can only NARROW the policy's answer: a `proceed` that is not his yes to this `fingerprint` on `job` becomes
     * `ask`, and `ask` and `refuse` are untouched. The yes is read with the same `app.action_answer` the policy reads,
     * so an answer already given is honoured at every dial and is never asked for twice. Without a `job` and a
     * `fingerprint` there is nothing a yes could be about, so it always asks.
     */
    readonly alwaysAsk?: string | undefined
  },
): Promise<Decision> => {
  /*
    Migration 0611 first, worker second. There is deliberately NO fallback to
    `app.may_act` when `app.authorize_effect` is missing: the old policy cannot
    read an answer, so a plan step would re-ask its question every round, and a
    catch loose enough to recognise "the function is missing" also recognises any
    undefined function INSIDE the boundary and would quietly drop its specialist
    and outside-audience checks. A worker ahead of its migration fails loudly and
    retries; the old worker keeps working after the migration, which is why that
    is the order.

    Named arguments: seven of them, two of which are both jobs with different
    meanings (the one whose PURPOSE the tool is, and the one running).
  */
  /*
    WHOSE POLICY. The office is the running job's, else the job whose purpose the tool is, else the project's - always a
    row the caller holds, never an id taken from a request or a model. A call that holds none of the three asks no
    office at all (null), which `authorize_effect` refuses: it cannot read a dial or a standing yes without one, and a
    guess here would be one person's "do not ask again" spent on another's behalf (multi-user P3).
  */
  const office =
    where.job !== undefined && where.job !== null
      ? `app.job_office(${lit(where.job)}::uuid)`
      : where.jobAskedFor !== undefined && where.jobAskedFor !== null
        ? `app.job_office(${lit(where.jobAskedFor)}::uuid)`
        : where.projectId !== undefined && where.projectId !== null
          ? `(select p.office_id from public.projects p where p.project_id = ${lit(where.projectId)}::uuid)`
          : 'null::uuid'
  /*
    WHO IT REACHES IS NOT ONLY WHAT IT SAYS ABOUT ITSELF (#514, ADR-0093).

    For a delivery, the destination is asked about too, from the office's own records (`app.destination_audience`), and
    the boundary is given the larger of the two. The derivation is here, at the caller, so `app.authorize_effect` still
    names no tool. An answer that cannot be read - the function missing, a database error - is `outside`: unlike a catch
    inside the boundary, this one can only ADD a question, never drop a check.
  */
  const declared: Audience | null = where.audience ?? null
  let audience: Audience | null = declared
  // An MCP call is a delivery too (#519): its server is where the arguments go, named by the step's own capability.
  if (delivers(where.tool) || where.destination?.kind === 'mcp') {
    const destination = destinationToAsk(where.tool, where.destination)
    let derived: Audience = 'outside'
    if (destination !== null) {
      const answered = await db
        .execute(
          `select app.destination_audience(${office}, ${lit(JSON.stringify(destination))}::jsonb) as a`,
        )
        .catch(() => ({ rows: [] as Record<string, unknown>[] }))
      derived = readDerived((answered.rows[0] as { a?: unknown } | undefined)?.a)
    }
    audience = reachOf(declared, derived)
  }
  const { rows } = await db.execute(
    `select app.authorize_effect(
       p_office => ${office},
       p_project => ${uuidOrNull(where.projectId)},
       p_tool => ${lit(where.tool)},
       p_asked_job => ${uuidOrNull(where.jobAskedFor)},
       p_staff => ${where.staff === null || where.staff === undefined ? 'null' : lit(where.staff)},
       p_audience => ${audience === null ? 'null' : lit(audience)},
       p_fingerprint => ${where.fingerprint === null || where.fingerprint === undefined ? 'null' : lit(where.fingerprint)},
       p_job => ${uuidOrNull(where.job)},
       p_legacy_fingerprint => ${where.legacyFingerprint === null || where.legacyFingerprint === undefined ? 'null' : lit(where.legacyFingerprint)},
       p_scope => ${where.scope === null || where.scope === undefined ? 'null' : lit(where.scope)}) as d`,
  )
  const raw = rows[0]?.d as RawDecision | string | undefined
  const parsed: RawDecision =
    typeof raw === 'string' ? (JSON.parse(raw) as RawDecision) : (raw ?? {})

  const verdict =
    typeof parsed.verdict === 'string' && VERDICTS.has(parsed.verdict)
      ? (parsed.verdict as Verdict)
      : 'ask'

  /*
    A BACKUP MODEL DOES NOT GET TO ACT ON ITS OWN (#444).

    If any model call in this conversation was answered by a fallback (the router records that on the job's own trace), a
    `proceed` for a step that changes anything becomes `ask`, unless he already said yes to exactly this action. Applied to
    the policy's answer rather than inside it, so it needs no migration and holds against every version of the database that
    answers. Reads still proceed and a refusal stays a refusal. Only asked when the answer is a `proceed` that could change
    something, and unreadable counts as served-by-a-fallback: a downgrade that fails open is no downgrade.
  */
  const judged = where.job ?? where.jobAskedFor ?? null
  const parsedLevel = typeof parsed.action_level === 'number' ? parsed.action_level : null
  const mayChange =
    verdict === 'proceed' && parsed.approved !== true && (parsedLevel === null || parsedLevel >= 1)
  let degraded =
    mayChange && judged !== null
      ? degradeForFallback(
          { verdict, actionLevel: parsedLevel, approved: parsed.approved === true },
          await fallbackServedTurn(db, judged),
        )
      : { verdict, degraded: false }
  /*
    HIS YES TO THIS EXACT ACTION LIFTS THE BACKUP-MODEL QUESTION (QA round of 2 December 2026, handover §5 item 5).

    `authorize_effect` reports `approved` only when its own verdict was `ask`. At an autonomy where the policy says `proceed`,
    an answer already given is never looked at, so the downgrade above turned every resume back into `ask` and raised the
    same question again: "write the brief for Grant" was answered "Yes, do it" at 14:45:32 and asked again, same job, same
    fingerprint, at 14:45:34. "Yes, do it" looked like a button that did nothing. The answer is read here, for the running
    job and this fingerprint only (the same `app.action_answer` the policy reads), and only when the downgrade applied.
  */
  /** His answer to exactly this action on the running job, read the way the policy reads it. Unreadable is no answer. */
  const answerIsYes = async (): Promise<boolean> => {
    if (where.job === undefined || where.job === null || typeof where.fingerprint !== 'string') {
      return false
    }
    const { rows: answered } = await db
      .execute(
        `select app.action_answer(${lit(where.job)}::uuid, ${lit(where.fingerprint)}, ${
          typeof where.legacyFingerprint === 'string' ? lit(where.legacyFingerprint) : 'null'
        }) as a`,
      )
      .catch(() => ({ rows: [] as Record<string, unknown>[] }))
    return answered[0]?.a === 'yes'
  }

  let answeredYes = false
  if (degraded.degraded) {
    answeredYes = await answerIsYes()
    if (answeredYes) degraded = { verdict, degraded: false }
  }

  /*
    AN EFFECT THAT ALWAYS WAITS FOR HIS YES (#386). Applied after the policy and the backup-model rule, and only ever from
    `proceed` to `ask`: a proceed the policy gave for any reason other than his yes to exactly this action - the dial, a
    standing row, "you asked for this" - is not enough for an effect the caller says always waits. His yes to this
    fingerprint, read with `app.action_answer` like the policy reads it, is.
  */
  let waitsForYes = false
  if (where.alwaysAsk !== undefined && degraded.verdict === 'proceed' && parsed.approved !== true) {
    if (!answeredYes) answeredYes = await answerIsYes()
    waitsForYes = !answeredYes
  }

  const s = parsed.standing
  return {
    verdict: waitsForYes ? 'ask' : degraded.verdict,
    tool: typeof parsed.tool === 'string' ? parsed.tool : where.tool,
    because: waitsForYes
      ? (where.alwaysAsk as string)
      : degraded.degraded
        ? FALLBACK_BECAUSE
        : typeof parsed.because === 'string' && parsed.because.trim() !== ''
          ? parsed.because
          : 'The policy did not say why, so it asks.',
    actionLevel: typeof parsed.action_level === 'number' ? parsed.action_level : null,
    autonomy: typeof parsed.autonomy === 'string' ? parsed.autonomy : null,
    askedFor: parsed.asked_for === true,
    approved: parsed.approved === true || answeredYes,
    declined: parsed.declined === true,
    remembered: parsed.remembered === true,
    reason: waitsForYes
      ? 'always_asks'
      : degraded.degraded
        ? 'fallback_model'
        : typeof parsed.reason === 'string'
          ? parsed.reason
          : null,
    standing:
      s === null || s === undefined || typeof s.id !== 'string'
        ? null
        : {
            id: s.id,
            scope: typeof s.scope === 'string' ? s.scope : 'everywhere',
            reason: typeof s.reason === 'string' ? s.reason : '',
            since: typeof s.since === 'string' ? s.since : '',
            until: typeof s.until === 'string' ? s.until : null,
          },
  }
}

/**
 * Was any model call in this job's conversation answered by a fallback? Read from the router's own trace entry (`decision` with
 * `fallback: true`), over the whole correlation because the plan was made by the parent and the step runs in a child. Unreadable
 * is true: see the caller.
 */
const fallbackServedTurn = async (db: SqlExecutor, job: string): Promise<boolean> => {
  try {
    const { rows } = await db.execute(
      `select exists (
         select 1 from public.job_traces t join public.jobs j on j.job_id = t.job_id
          where j.office_id = app.job_office(${lit(job)}::uuid)
            and j.correlation_id = (select correlation_id from public.jobs where job_id = ${lit(job)}::uuid)
            and t.kind = 'decision' and t.detail ->> 'fallback' = 'true') as f`,
    )
    return (rows[0] as { f?: boolean } | undefined)?.f === true
  } catch {
    return true
  }
}

/**
 * Say that the policy stopped something, where Grant looks.
 *
 * `needs_permission` is the impediment kind this is for, and it already feeds
 * the Governance page's *tried and could not*. Never fatal: a job that cannot
 * record why it did not act must still be able to say it did not act.
 */
export const recordRefusal = async (
  db: SqlExecutor,
  what: {
    readonly jobId: string
    readonly tool: string
    readonly because: string
    readonly noticedBy: string
  },
): Promise<void> => {
  try {
    await db.execute(`
      select app.cannot(${lit(what.jobId)}::uuid, 'needs_permission',
        ${lit(what.tool)}, ${lit(what.noticedBy)}, ${lit(what.because)}, null)
    `)
  } catch {
    // The impediment ledger refusing is not a reason to fail the job on top of
    // the refusal it is recording. The handler still says so in its own body.
  }
}

/**
 * The sentence a handler puts in front of Grant when the policy said no.
 *
 * Shared so the wording of "I was not allowed to" is one thing rather than one
 * per handler — #186's argument about `provenanceLine`, and the reason this
 * takes the decision rather than a string.
 */
export const refusalSentence = (d: Decision): string =>
  d.verdict === 'refuse'
    ? `I did not do this: ${d.because}`
    : `I have not done this yet — I need you to say. ${d.because}`

/**
 * The whole decision, for a handler that is about to write outward.
 *
 * Three verdicts, three outcomes, one place — because the alternative is each
 * handler writing its own version of "ask, and if you cannot, say why", and
 * two of those would disagree within a month. `handlers/drive.ts` was the
 * first and did it inline; the second and third caller are the moment to stop.
 *
 * ## Why it takes a Plan rather than a sentence
 *
 * #131: *"Approving something you cannot see is not an approval. It is consent
 * to a category."* The plan is produced by the code path that performs the
 * action, so the blocker can name exactly what would happen — and the plan
 * already carries the tool it needs, so nothing has to be passed twice and
 * nothing can be passed inconsistently.
 *
 * ## Why an empty plan never asks
 *
 * A duty whose answer is "nothing to do" sixteen times a day must not raise a
 * question sixteen times a day. There is no outward effect to approve, so
 * there is nothing to approve.
 */
export interface Governed {
  /** Carry the plan out, or do not. */
  readonly go: boolean
  readonly decision: Decision
  /** What the handler should tell Grant when `go` is false. */
  readonly said: string
  /** The blocker raised, when one was. */
  readonly blocker: string | null
  /**
   * The office was already told no (0611): keep the job's own record, do not
   * announce it. A duty that repeated a refusal every hour would teach him to
   * stop reading them, and an output body may not be empty.
   */
  readonly quiet: boolean
}

export const governOutward = async (
  db: SqlExecutor,
  what: {
    readonly jobId: string
    readonly projectId?: string | null
    readonly tool: string
    /** A sentence naming what would happen. `summarise(plan)` is the intended value. */
    readonly summary: string
    /** Every step, for the question. `detail(plan)` is the intended value. */
    readonly detail: string
    /** Nothing outward to do — never asks, whatever the policy says. */
    readonly empty: boolean
    readonly agent: string
    /** Answering this grants a standing authorization for the tool. */
    readonly standingOption?: string
    /** Where the plan's effects go, for a capability that delivers (#514): absent reads as outside. */
    readonly destination?: Destination | undefined
  },
  raise: typeof raiseBlocker = raiseBlocker,
): Promise<Governed> => {
  /*
    The job is passed as the one that ASKED FOR this tool.

    Every caller of `governOutward` is about to carry out a plan whose whole
    purpose is that tool — that is what makes a plan a plan. A handler for
    which the tool is a side effect should call `mayAct` directly and leave the
    job out, which is what `handlers/drive.ts` does.
  */
  const decision = await mayAct(db, {
    projectId: what.projectId,
    tool: what.tool,
    jobAskedFor: what.jobId,
    job: what.jobId,
    // The specialist doing it. A tool Grant takes away from them on the Team page
    // stops the duty, standing authorization or not.
    staff: what.agent,
    destination: what.destination,
  })

  if (what.empty || decision.verdict === 'proceed') {
    return { go: true, decision, said: '', blocker: null, quiet: false }
  }

  /*
    A NO ALREADY GIVEN IS NOT ASKED AGAIN (0611). He said no to this, inside
    the refusal window, and a duty that asks every hour would teach him to
    stop reading the questions. Nothing is raised and nothing is recorded as
    an impediment (it is not a fault). The job still records why it did not
    act, but `quiet` tells the caller not to announce it. He reopens it with
    "Let it ask again" on the Governance page, or overrides it by granting the
    tool a standing yes; changing the dial does not, because a No stands until
    it is taken back.
  */
  if (decision.remembered) {
    return { go: false, decision, said: refusalSentence(decision), blocker: null, quiet: true }
  }

  if (decision.verdict === 'refuse') {
    await recordRefusal(db, {
      jobId: what.jobId,
      tool: what.tool,
      because: decision.because,
      noticedBy: what.agent,
    })
    return { go: false, decision, said: refusalSentence(decision), blocker: null, quiet: false }
  }

  const option = what.standingOption ?? 'Yes, do that from now on without asking me'
  const blocker = await raise(db, {
    projectId: what.projectId ?? undefined,
    jobId: what.jobId,
    requestedAction:
      `${what.summary}. I will not do this on my own until you allow it - ` +
      `shall I keep doing it without asking?\n\n${what.detail}`,
    whyNeeded: decision.because,
    consequencesOfDelay:
      'Nothing happens until you say. Our own records are already right; it is ' +
      'only the copy outside that waits.',
    /*
      NO ONE-OFF "Yes, do it" (audit B5).

      It was offered, answering it was accepted ("Taken as a yes ... it is
      going ahead now"), and nothing was performed: the blocker carries no
      job to enqueue and the duty that asked has already finished, so the next
      run found no permission, asked the same question again and wrote
      nothing. An option may only promise what answering it performs. What
      answering CAN perform here is the standing authorization - the row the
      next run reads - so that is the yes this question offers, and the
      question says so. A one-off yes needs the approval to bind the exact
      action it approves, which is a different piece of work.
    */
    approvalOptions: [option, 'No, leave it'],
    declineOption: 'No, leave it',
    originatingAgent: what.agent,
    // The rest of the office carries on. This is a question, not a halt.
    workCanContinue: true,
    standingTool: what.tool,
    standingOption: option,
  })
  return { go: false, decision, said: refusalSentence(decision), blocker, quiet: false }
}
