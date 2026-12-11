/**
 * Is this request the same obligation as something already running? (#316)
 *
 * ## Why this is not text deduplication
 *
 * The candidates come from CANONICAL STATE — `app.conversation_work` returns
 * the jobs this conversation actually handed on and what each was asked to
 * do. Nothing is compared against a corpus, a history of phrasings or a
 * similarity threshold. The only question put to the model is which of these
 * REAL, RUNNING pieces of work, if any, the new sentence is asking for again.
 *
 * That matters because the alternative fails in both directions. A similarity
 * score high enough to catch "can you work out X" against "get someone to
 * work out X" also catches "draft the pricing email" against "draft the
 * pricing deck", and suppressing the second is worse than duplicating the
 * first: he asked for something and got nothing, silently.
 *
 * ## The exact-repeat case never reaches here
 *
 * `app.enqueue_child_once` refuses an identical obligation structurally, in
 * the database, where a unique index cannot be raced. This is only for the
 * REPHRASED case, which no key can catch.
 *
 * ## Every failure returns null
 *
 * No live work, no router, an unparseable answer, an index out of range, a
 * thrown request — all null, which means "go ahead and start it". That is
 * today's behaviour, so the worst this can do is fail to save a duplicate.
 * Answering the other way on a bad parse would suppress work he asked for.
 */

import type { ProviderRouter } from '../providers/router.ts'

export interface LiveWork {
  readonly job: string
  readonly about: string
  readonly who: string
  /**
   * What it produced, when it has already finished.
   *
   * #316's eighth case: previous work completed means answer FROM the
   * results, not start it again. Absent for work still running.
   */
  readonly answer?: string
  /** What the job IS (`jobs.kind`), from `app.conversation_work`; read by `sameKindWork`. */
  readonly kind?: string | null
}

const SYSTEM =
  'You decide whether a new request is asking for work that is ALREADY ' +
  'underway. You are given a numbered list of work currently running, and ' +
  'one new request.\n\n' +
  'Answer with a single number from the list when the new request is asking ' +
  'for THE SAME piece of work, however differently it is worded. Answer NONE ' +
  'when it asks for anything else — a different subject, a different ' +
  'deliverable, a narrower or wider question, or a follow-up about work ' +
  'rather than a request to do it.\n\n' +
  'Rules, all absolute:\n' +
  '- Output only the number, or the word NONE. No explanation.\n' +
  '- When you are not sure, answer NONE.\n' +
  '- Same subject is not enough. It must be the same work.\n' +
  '- A question about the work ("how is it going") is NONE, not a match.'

/**
 * Only work for the SAME project can be a repeat of this request (priority 3, migration 1081).
 *
 * The candidates come from the whole conversation, so a request for one project could otherwise be judged a repeat of
 * work on another. When the request's project is known, a candidate is offered to the judgement only if it is for that
 * project too. A candidate whose project is unknown is not offered (a request that cannot be matched is not suppressed).
 */
export const sameProjectWork = <T extends { readonly project?: string | null }>(
  work: readonly T[],
  projectId: string | null,
): T[] => work.filter((w) => (w.project ?? null) === projectId)

/*
  A REPEAT IS THE SAME KIND OF WORK, AND IT SUCCEEDED (live test of 11 December 2026, bug 3).

  After a research question went to the team (no search ran), "Search the web for that" was answered "You asked me
  that a moment ago and it came back" and NO search was started: the judgement above saw the same subject and called
  it the same work, and the team's prose answer was relayed as though it were the web's. The subject was the same; the
  WORK was not. A request to search the web is only ever a repeat of a web search that kept its sources.

  So for a web search the candidates are narrowed BEFORE the model is asked, in code, by what each job IS (`kind`, from
  `app.conversation_work`), never by its wording: only a web search is offered, and a finished one only when its answer
  cites what it read (a `[browser:<id>]` or an address). Any other request is weighed against every candidate, exactly as
  before the guard knew kinds: a document or team request repeated after team work is still answered from its result
  (`duplicate-after-completion`). And a request that NAMES the web ("search the web for that") is never short-circuited
  at all: the caller does not ask.
*/
export type WorkKind = 'web.research' | 'other'

/** A web search's answer that read something: it cites a kept page or an address. */
export const answeredWithSources = (answer: string): boolean =>
  /\[browser:[0-9a-f-]{8,}\]|\bhttps?:\/\/\S+/i.test(answer)

export const sameKindWork = <
  T extends { readonly kind?: string | null | undefined; readonly answer?: string | undefined },
>(
  work: readonly T[],
  wanted: WorkKind,
): T[] =>
  wanted !== 'web.research'
    ? [...work]
    : work.filter(
        (w) =>
          (w.kind ?? null) === 'web.research' &&
          // Finished work must have succeeded at being that work: a search that read nothing is no answer to repeat.
          (w.answer === undefined || answeredWithSources(w.answer)),
      )

export async function alreadyPursuing(
  request: string,
  live: readonly (LiveWork & { readonly project?: string | null })[],
  router: ProviderRouter | null,
  trace: {
    readonly jobId?: string
    readonly correlationId?: string
    /** The request's own project. When given, only work for the same project is offered (DEC-016). */
    readonly projectId?: string | null
  } = {},
): Promise<LiveWork | null> {
  const scoped = trace.projectId === undefined ? live : sameProjectWork(live, trace.projectId)
  const usable = scoped.filter((w) => w.about.trim() !== '')
  if (usable.length === 0 || router === null) return null

  const listed = usable
    .map((w, i) => `${String(i + 1)}. ${w.about.trim().slice(0, 240)}`)
    .join('\n')

  try {
    const result = await router.complete({
      messages: [
        { role: 'system', content: SYSTEM },
        {
          role: 'user',
          content: `Work already running:\n${listed}\n\nNew request:\n${request.trim().slice(0, 600)}`,
        },
      ],
      maxTokens: 1_200,
      temperature: 0,
      ...(trace.jobId === undefined ? {} : { jobId: trace.jobId }),
      ...(trace.correlationId === undefined ? {} : { correlationId: trace.correlationId }),
    })
    const said = String(result.content ?? '').trim()
    /*
      Strict. A number on its own, or NONE. The model returning a sentence is
      a refusal to answer the question asked, and reading a digit out of a
      sentence is how "item 2 of your 3 points" becomes a match.
    */
    const onlyANumber = /^\s*(\d{1,2})\s*[.)]?\s*$/.exec(said)
    if (onlyANumber === null) return null
    const index = Number(onlyANumber[1]) - 1
    return index >= 0 && index < usable.length ? (usable[index] ?? null) : null
  } catch {
    return null
  }
}

/**
 * The sentence for a REPEATED request that found the specialists already on the work (the structural case, where
 * `enqueue_child_once` handed back a live child that belongs to an earlier turn).
 *
 * It states only what is true: somebody is on it and nothing was started. It never claims a hand-off, and it names
 * the way to get a separate look, because refusing to duplicate is only safe when asking for a duplicate is easy.
 * `names` are the people's names (never slugs or job ids: this is read by a person and by a model).
 */
export function alreadyWithSentence(names: readonly string[]): string {
  const unique = [...new Set(names.map((n) => n.trim()).filter((n) => n !== ''))]
  const who =
    unique.length === 0
      ? 'Somebody is'
      : unique.length === 1
        ? `${unique[0]} is`
        : `${unique.slice(0, -1).join(', ')} and ${unique[unique.length - 1]} are`
  return (
    `${who} already on that, so I have not started it a second time. ` +
    'Say the word if you want somebody else to take a separate look.'
  )
}
