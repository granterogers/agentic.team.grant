/**
 * One answer from several specialists who worked at the same time (#262).
 *
 * `app.fan_out` splits a question into real child jobs. This is the job that
 * waits for them and writes the answer, and almost all of it is about the two
 * ways that answer can be dishonest.
 *
 * ## It cannot claim a branch that did not run
 *
 *   > *"Do not let the final answer claim a branch participated unless
 *   > canonical state proves that branch ran."*
 *
 * The prompt is built from `app.branch_outputs`, which joins each branch to an
 * output that EXISTS. A branch with no output is not in the list, so there is
 * nothing for the model to summarise — and the branches that failed are named
 * separately, in words, because a synthesis that quietly drops one reads
 * exactly like one that never had it.
 *
 * `namedWithoutEvidence` is the check behind that: an answer naming a
 * specialist whose branch produced nothing is refused before it is written.
 * #233 exists because the office used to narrate collaboration it had not
 * done, and a fan-in is the easiest place in the building to do it again.
 *
 * ## It waits without burning attempts
 *
 * Waiting is a PAUSE, not a retry (#263). A synthesis that retried while three
 * specialists were still working would exhaust `max_attempts` in about four
 * minutes and fail a question nobody had answered yet. `dependency_wait` says
 * what it is waiting for, in words, on the job.
 *
 * ## Permissions never combine
 *
 * This handler reads text. It calls no tool, touches no connector and holds no
 * reach of its own, which is what makes "the parent does not get the union of
 * its children's permissions" true by construction rather than by a rule
 * somebody has to remember.
 */

import { howComposed } from '../agents/provenance.ts'
import { inventedCitations } from '../agents/source-claims.ts'
import {
  type Conflict,
  conflictSentence,
  conflictsAmong,
  conflictsBetween,
  type Missing,
  missingSentence,
  poorAnswer,
  relay,
  spoken,
  synthesisProblem,
  type Voice,
} from '../agents/team-answers.ts'
import type { SqlExecutor } from '../db/executor.ts'
import { pauseJob } from '../jobs/checkpoint.ts'
import type { Handler, HandlerOutput, Job } from '../jobs/worker.ts'
import type { ProviderRouter } from '../providers/router.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`

/** How long after the team finished the lead's own reply may still hold the final answer back (see the gate below). */
export const LEAD_REPLY_WAIT_S = 180

export interface SynthesiseDeps {
  readonly db: SqlExecutor
  readonly router: ProviderRouter | null
}

interface BranchOutput {
  readonly agent: string
  readonly name: string
  readonly purpose: string
  readonly required: boolean
  readonly body: string
  readonly confidence: string
  readonly evidence: string
}

interface Readiness {
  readonly ready: boolean
  readonly total: number
  readonly done: number
  readonly failed: number
  readonly running: number
  readonly waiting_for: { agent: string; name?: string; purpose: string; required: boolean }[]
  readonly lost: {
    agent: string
    name?: string
    purpose: string
    required: boolean
    state: string
  }[]
}

/**
 * Who the answer named that has nothing behind them.
 *
 * Exported and tested without a model, because it is the whole of the
 * anti-fabrication property and a regex over names is the sort of thing that
 * looks right and matches nothing. Matched on the agent's DISPLAY name and on
 * their slug's words, because a model writes "Emma found" and never
 * "research-director found".
 */
export function namedWithoutEvidence(
  answer: string,
  present: readonly { name: string; agent: string }[],
  absent: readonly { agent: string; name?: string | undefined }[],
): readonly string[] {
  const said = answer.toLowerCase()
  const has = (needle: string): boolean => {
    const word = needle.toLowerCase().trim()
    if (word === '') return false
    return new RegExp(`(^|[^a-z])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`).test(
      said,
    )
  }
  const allowed = new Set(present.flatMap((p) => [p.name.toLowerCase(), p.agent.toLowerCase()]))
  const named: string[] = []
  for (const missing of absent) {
    if (allowed.has((missing.name ?? '').toLowerCase())) continue
    if (allowed.has(missing.agent.toLowerCase())) continue
    /*
      The slug as well as the name, and the slug spelled both ways.

      The first version checked only `name`, and the caller passes the lost
      branches with no name on them — so the gate examined an empty string for
      every absent colleague and could never fire. A unit test found it in one
      run, which is the whole argument for testing a guard against the shape
      its caller actually supplies rather than the shape it would like.
    */
    const first = (missing.name ?? '').split(/\s+/)[0] ?? ''
    const ways = [
      missing.name ?? '',
      first.length > 2 ? first : '',
      missing.agent,
      missing.agent.replace(/-/g, ' '),
    ].filter((w) => w !== '')
    if (ways.some((w) => has(w))) named.push(missing.name ?? missing.agent)
  }
  return named
}

/*
  The model is asked for what only a model can do: put several good answers into one. Everything that must be TRUE of
  the result is checked in code afterwards (`synthesisProblem`, ADR-0100), and a result that fails is replaced by the
  answers themselves, verbatim and attributed. So the wording below is a request, never the guarantee.
*/
export const BRIEF =
  'Several colleagues looked at different parts of one question at the same ' +
  'time. Write the answer.\n\n' +
  'Use ONLY what they wrote below. Say who found what, by name, and name every ' +
  'one of them. Where two of them disagree, say plainly that they disagree, ' +
  'who said what, and what the disagreement is about. Never pick one side ' +
  'silently, and never average two figures or dates into one that neither of ' +
  'them gave: quote both, each with the name of who gave it.\n\n' +
  'Do NOT mention a colleague who is not quoted below, even to say they were ' +
  'asked: anyone missing is reported separately, by me. Two or three short ' +
  'paragraphs, no headings, no bullet list unless the content is genuinely a list.'

/**
 * The project this synthesis was asked in, when it is a real one, and the office's other projects: what an answer about
 * the wrong project is told apart by. Never fatal: an unreadable list judges nothing as about another project.
 */
const readProjects = async (
  db: SqlExecutor,
  jobId: string,
): Promise<{ here: string | null; others: string[] }> =>
  db
    .execute(
      `select p.name, (p.project_id = j.project_id and p.reserved_reason is null) as here
         from public.jobs j
         join public.projects p on p.office_id = j.office_id
        where j.job_id = ${lit(jobId)}::uuid and j.office_id = app.job_office(${lit(jobId)}::uuid)
          and not p.is_fixture and (p.status <> 'archived' or p.project_id = j.project_id)
        order by p.name
        limit 300`,
    )
    .then((r) => {
      const rows = r.rows as { name?: string; here?: boolean }[]
      return {
        here: rows.find((x) => x.here === true)?.name ?? null,
        others: rows.filter((x) => x.here !== true).map((x) => String(x.name ?? '')),
      }
    })
    .catch(() => ({ here: null, others: [] }))

export function synthesiseHandler(deps: SynthesiseDeps): Handler {
  const { db, router } = deps
  return {
    kind: 'office.synthesise',
    handle: async (job: Job): Promise<HandlerOutput> => {
      const base = {
        announce: true,
        confidence: 'medium' as const,
        contradictions: null,
        evidence: 'inferred' as const,
        model: null,
        path: 'inference' as const,
        sources: [] as readonly string[],
      }
      const say = (body: string): HandlerOutput => ({ ...base, body }) satisfies HandlerOutput

      // raw-sql[2]: keyed by the claimed job; it reads the payload of the job the worker holds.
      const payload = (
        (
          await db.execute(
            `select pinned_config from public.jobs where job_id = ${lit(job.jobId)}::uuid`,
          )
        ).rows[0] as { pinned_config?: Record<string, unknown> } | undefined
      )?.pinned_config
      const group = String(payload?.group ?? '')
      const objective = String(payload?.objective ?? '').trim()
      if (group === '') {
        return say('I was asked to draw several answers together and not told which ones.')
      }

      const readRow = async <T>(sql: string, key: string): Promise<T> => {
        const raw = ((await db.execute(sql)).rows[0] as Record<string, unknown> | undefined)?.[key]
        return (typeof raw === 'string' ? JSON.parse(raw) : raw) as T
      }
      const ready = await readRow<Readiness>(
        `select app.fan_in_ready(app.job_office(${lit(job.jobId)}::uuid), ${lit(group)}::uuid) as r`,
        'r',
      )

      if (!ready.ready) {
        /*
          Paused, not retried, and the pause says whose branch it is waiting
          for. A person looking at the job sees "waiting for Emma on the
          competitor research" rather than "attempt 3 of 5".
        */
        const who = ready.waiting_for
          .map((w) => `${w.agent}${w.required ? ' (needed)' : ''}`)
          .join(', ')
        await pauseJob(
          db,
          job.jobId,
          {
            detail: `${String(ready.done)} of ${String(ready.total)} branches are in.`,
            reason: 'dependency_wait',
            resumable: true,
            resumeWhen: `Waiting for ${who === '' ? 'the remaining branches' : who}.`,
            until: new Date(Date.now() + 60_000),
          },
          job,
        )
        return {
          ...base,
          announce: false,
          body: `Waiting for ${who === '' ? 'the rest of the team' : who} before I answer.`,
          evidence: 'verified',
          path: await howComposed(deps.db, job.jobId),
        }
      }

      /*
        THE FIRST REPLY GOES BEFORE THE FINAL ONE (#441), AS A STATE AND NOT A TIMING ASSUMPTION.

        The lead's reply (her own finding and "I have asked N colleagues, I will come back") and this synthesis are two
        jobs on two workers. With a real model the lead's own turn (retrieval, a model call, the coherence gates) can
        finish AFTER two colleagues and this synthesis have, so the hand-off announcement arrived after the result it
        announces. So this does not answer until the lead's reply has SETTLED: the lead job is terminal and none of its
        deliveries is still in flight (a retryable send stays `claimed` until it is sent or given up). Read from rows, so it
        holds across workers, retries, a restart and redelivery.

        Bounded, because a lead that never settles (paused on an approval, stuck) must not hold the final answer for ever:
        three minutes after the team finished it goes anyway, and a lead reply that still arrives after that is suppressed
        by the database as superseded (migration 1035), so there is never a stale announcement after the answer.
      */
      /*
        The same row also carries the lead's own first reply (its latest output), so a colleague who contradicts what the
        person has already been told is said to, rather than arriving as a second message that quietly disagrees.
      */
      const lead = await readRow<{
        settled: boolean
        since_team_done_s: number
        body?: string | null
        evidence?: string | null
      } | null>(
        `select jsonb_build_object(
                  'settled', (p.state::text in ('complete', 'failed', 'cancelled')
                              and not exists (select 1 from public.deliveries d
                                               where d.job_id = p.job_id and d.state::text = 'claimed')),
                  'body', (select o.body from public.outputs o where o.job_id = p.job_id
                            order by o.created_at desc limit 1),
                  'evidence', (select o.evidence::text from public.outputs o where o.job_id = p.job_id
                                order by o.created_at desc limit 1),
                  'since_team_done_s', coalesce((select extract(epoch from (app.now_utc() - max(b.finished_at)))::int
                                                   from public.job_branches jb join public.jobs b on b.job_id = jb.job_id
                                                  where jb.group_id = ${lit(group)}::uuid), 0)) as r
           from public.jobs j
           join public.jobs p on p.job_id = j.parent_job_id and p.office_id = j.office_id
          where j.job_id = ${lit(job.jobId)}::uuid and j.office_id = app.job_office(${lit(job.jobId)}::uuid)`,
        'r',
      ).catch(() => null)
      if (lead !== null && !lead.settled && Number(lead.since_team_done_s) < LEAD_REPLY_WAIT_S) {
        await pauseJob(
          db,
          job.jobId,
          {
            detail: 'the team is done; the first reply has not gone out yet.',
            reason: 'dependency_wait',
            resumable: true,
            resumeWhen: 'Waiting for my first reply to go out before the answer.',
            until: new Date(Date.now() + 10_000),
          },
          job,
        )
        return {
          ...base,
          announce: false,
          body: 'Waiting for my first reply to go out before I give the answer.',
          evidence: 'verified',
          path: await howComposed(deps.db, job.jobId),
        }
      }

      const outputs = await readRow<BranchOutput[]>(
        `select app.branch_outputs(app.job_office(${lit(job.jobId)}::uuid), ${lit(group)}::uuid) as r`,
        'r',
      )

      /*
        POOR ANSWERS ARE NOT ANSWERS, AND WHAT IS MISSING IS SAID IN CODE (ADR-0100).

        A branch that produced an output is not thereby a branch that answered: an empty body, "I can't help with that",
        working notes, an answer about another project or about something else entirely all passed straight through to
        the person as "<name> looked at this and came back with:". Each is judged here (`poorAnswer`), left out, and
        named with the reason, beside the branches that failed or were cancelled. The model never sees a missing
        colleague, so it has no name to misuse, and the sentence that names them is composed from rows.
      */
      const projects = await readProjects(db, job.jobId)
      const judged = outputs.map((o) => ({
        o,
        poor: poorAnswer(o.body ?? '', objective, projects),
      }))
      const usable = judged.filter((x) => x.poor === null).map((x) => x.o)
      const missing: Missing[] = [
        ...judged.flatMap((x) =>
          x.poor === null
            ? []
            : [
                {
                  name: spoken(x.o.name, x.o.agent),
                  why: x.poor.kind,
                  ...(x.poor.detail === undefined ? {} : { detail: x.poor.detail }),
                },
              ],
        ),
        ...ready.lost.map((l) => ({
          name: spoken(l.name ?? l.agent, l.agent),
          why: l.state === 'cancelled' ? ('cancelled' as const) : ('failed' as const),
        })),
        // Ready past the deadline with a branch still at work: that part is unanswered too, and is said to be.
        ...ready.waiting_for.map((w) => ({
          name: spoken(w.name ?? w.agent, w.agent),
          why: 'unfinished' as const,
        })),
      ]
      const gaps = missing.map(missingSentence).join(' ')

      /*
        DISAGREEMENT IS SAID, NOT SETTLED (ADR-0100).

        Two colleagues who contradict each other (a yes and a no on whether it can go ahead, or two figures for the same
        thing), or a colleague who contradicts the lead's own first reply, are found in code (`conflictsBetween`). The
        reply then says who said what, in their words, and which to go on by the office's evidence labels, or that
        neither is firmer. A drawn-together answer that drops a side or states a figure nobody gave is not sent.
      */
      const voices: Voice[] = usable.map((o) => ({
        name: spoken(o.name, o.agent),
        body: o.body,
        evidence: o.evidence,
      }))
      const leadBody = typeof lead?.body === 'string' ? lead.body.trim() : ''
      const leadConflicts: Conflict[] =
        leadBody === ''
          ? []
          : voices.flatMap((v) =>
              conflictsBetween(
                {
                  name: 'I',
                  body: leadBody,
                  evidence: String(lead?.evidence ?? 'inferred'),
                  lead: true,
                },
                v,
              ),
            )
      const teamConflicts = conflictsAmong(voices)
      const conflicts = [...leadConflicts, ...teamConflicts]
      const contradictions =
        conflicts.length === 0 ? null : conflicts.map(conflictSentence).join(' ').slice(0, 2_000)
      const parts = (...xs: readonly string[]): string =>
        xs.filter((x) => x.trim() !== '').join('\n\n')

      /*
        ASKED, NOT ASSERTED, for every reply composed here. `enforce_deterministic_claim` refuses
        `deterministic_retrieval` on any correlation that spent a model call — and the branches spent several on THIS
        one, because a child inherits its parent's correlation. Claiming it would fail the job at the insert, which is
        the shape CLAUDE.md records costing `office.notion_sync` twelve failures in a day. The branches' own confidence
        and evidence are plain strings off a jsonb row, so they are not claimed either: `base` keeps the conservative
        pair rather than asserting labels nothing validated.
      */
      const composed = async (
        body: string,
        model: string | null = null,
      ): Promise<HandlerOutput> => ({
        ...base,
        body,
        contradictions,
        model,
        /*
          A relay that replaced a refused synthesis records the model that wrote the refused text, and an output that
          names a model may never claim `deterministic_retrieval` (the replica proof found this: with the usage row not
          yet written, `howComposed` said deterministic and the insert refused the whole answer).
        */
        path: model === null ? await howComposed(deps.db, job.jobId) : 'inference',
      })
      /** Every good answer verbatim and attributed, each conflict said first, and what is missing said last. */
      const relayed = (model: string | null = null): Promise<HandlerOutput> =>
        composed(
          parts(
            conflicts.map(conflictSentence).join('\n\n'),
            relay(usable.map((o) => ({ name: spoken(o.name, o.agent), body: o.body }))),
            gaps,
          ),
          model,
        )

      if (usable.length === 0) {
        /*
          Everybody was asked and nobody answered. Said plainly rather than
          answered from general knowledge: an invented synthesis of four
          branches that produced nothing is the worst output this handler could
          make, because it looks like the most work.
        */
        return composed(
          `Nobody on the team got anywhere with "${objective}". ${gaps === '' ? '' : `${gaps} `}` +
            'There is nothing for me to draw together, and nothing here is my own guess.',
        )
      }
      /*
        ONE BRANCH IS RELAYED, NOT SYNTHESISED (#312, 0562).

        `instruction.ts` registered a fan-in only at TWO or more specialists,
        on the reasoning that a fan-in over one branch is just that branch.
        Canonical traffic says that is the only shape that occurs:

            convened specialists   real turns
            0                      5138
            1                         2
            2 or more                 0

        So the gate stood one above the only case there was, and a single
        specialist's answer had no owner — it finished after the Chief had
        answered, `only_chief_speaks` kept it off his phone, and nothing
        delivered it.

        The comment was right about the work, though: with one branch there is
        nothing to draw together. Relaying it verbatim and attributed spends
        no model, cannot paraphrase a finding into something the specialist
        did not say, and cannot credit anybody who was not there — so the
        invention gate below has nothing to catch, because nothing was
        invented. (ADR-0100 adds what the relay alone left out: a conflict with
        the lead's first reply said before it, and a missing colleague after.)
      */
      if (usable.length === 1) return relayed()

      /*
        No model, or a model that fails, still delivers every good answer: verbatim and attributed. Before ADR-0100 the
        first said only that the answers were "on the job, unsummarised", and the second threw, so the synthesis was
        retried and could fail with the colleagues' answers never reaching the person at all.
      */
      if (router === null) return relayed()

      const completion = await router
        .complete({
          correlationId: job.correlationId,
          jobId: job.jobId,
          maxTokens: 1_800,
          messages: [
            { content: BRIEF, role: 'system' },
            {
              content: `The question: ${objective}\n\n${usable
                .map(
                  (o) =>
                    `## ${spoken(o.name, o.agent)}\n(confidence ${o.confidence}, evidence ${o.evidence})\n\n${o.body}`,
                )
                .join('\n\n')}`,
              role: 'user',
            },
          ],
        })
        .catch(() => null)
      if (completion === null) return relayed()

      /*
        The gates. An answer naming somebody with nothing behind them (#233), dropping a side of a disagreement, stating
        a figure nobody gave, carrying working notes or claiming something nobody reported doing is not sent. What goes
        instead is the relay: the good answers themselves, so the person loses the prose and never the findings, and
        nothing is retried.
      */
      const invented = namedWithoutEvidence(
        completion.content,
        usable.map((o) => ({ agent: o.agent, name: o.name })),
        [
          ...ready.lost.map((l) => ({ agent: l.agent, name: l.name })),
          ...ready.waiting_for.map((w) => ({ agent: w.agent, name: w.name })),
          ...judged
            .filter((x) => x.poor !== null)
            .map((x) => ({ agent: x.o.agent, name: x.o.name })),
        ],
      )
      /*
        Nor a source nobody on the team cited (live test of 11 December 2026, bug 2). The branches' own answers already
        passed `honestAboutSources` against what each read, so a citation the drawn-together answer adds that none of
        them carries is the model's invention; the relay, which cannot add one, goes instead.
      */
      const citedByNobody = inventedCitations(completion.content, {
        texts: usable.map((o) => o.body),
      })
      if (
        invented.length > 0 ||
        citedByNobody.length > 0 ||
        synthesisProblem(completion.content, voices, conflicts, objective) !== null
      ) {
        return relayed(completion.model)
      }

      return {
        ...base,
        body: parts(
          leadConflicts.map(conflictSentence).join('\n\n'),
          completion.content.trim(),
          gaps,
        ),
        contradictions,
        evidence: 'verified',
        model: completion.model,
        /*
          Every branch that really contributed, by job. This is what makes the
          collaboration checkable afterwards without reading the prose.
        */
        sources: usable.map((o) => `branch:${o.agent} ${o.purpose}`),
      }
    },
  }
}
