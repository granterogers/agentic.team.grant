/**
 * A short answer, written from the pages the office kept, and checked in code before anyone reads it (ADR-0107).
 *
 * Until 11 December 2026 web research answered a question with verbatim passages only ("These are passages taken from
 * each page as written, not my conclusions"), so the owner who asked for prices, products and a payback period got no
 * answer. A model now drafts one from the kept passages, and every sentence of it is held to what those passages say:
 *
 *   1. it carries a source number [n] (several are allowed), and every [n] is a page that was kept;
 *   2. every figure in it (a price, a percentage, a year, a count) appears in the passage of a page it cites;
 *   3. it shares words with what it cites: a sentence about something none of its pages mention is not from them;
 *   4. it names no source the turn did not read (`inventedCitations`, the source-claims check of ADR-0106).
 *
 * A sentence that fails any of them is REMOVED, not sent, and counted, so the reply can say how many were left out. A
 * sentence that says a part of the question was not answered, with no figure, needs no number. Pure, so every rule is
 * proved with plain strings (tests/browser/grounded.test.ts).
 */
import { inventedCitations } from '../agents/source-claims.ts'
import { stem } from './query.ts'

export interface AnswerSource {
  /** 1-based: the number the answer cites and the reply lists. */
  readonly n: number
  readonly title: string
  readonly url: string
  readonly passages: readonly string[]
}

export interface DroppedSentence {
  readonly sentence: string
  readonly why:
    | 'uncited'
    | 'no_such_source'
    | 'figure_not_in_source'
    | 'not_from_source'
    | 'invented_source'
}

export interface Grounded {
  /** The sentences that passed, in order, each with its [n]. */
  readonly sentences: readonly string[]
  readonly dropped: readonly DroppedSentence[]
}

/** The words a model is asked to answer with. */
export const ANSWER_BRIEF = [
  'You answer a research question using ONLY the numbered passages you are given, which were read from web pages today.',
  'Write at most six short sentences of plain prose: no headings, no lists, no links, no markdown.',
  'End every sentence with the number of the passage it rests on in square brackets, like [2] or [1][3].',
  'Copy every figure (prices, percentages, years, sizes, durations) exactly as the passage writes it. Never work a figure out, convert it, round it or combine figures from different passages.',
  'Do not name any organisation, report or website as a source; the numbers are the citations.',
  'If the passages do not answer part of the question, say in one sentence, without a number, that what was read does not say.',
  'Never use anything you know that is not in the passages.',
].join(' ')

/** The request: the question, its parts, and the passages, numbered. */
export function answerRequest(
  question: string,
  parts: readonly string[],
  sources: readonly AnswerSource[],
): string {
  const asked =
    parts.length === 0 ? '' : `\nThe parts to cover, where the passages allow: ${parts.join('; ')}.`
  return `The question: ${question.slice(0, 600)}${asked}\n\n${sources
    .map(
      (s) =>
        `[${String(s.n)}] ${s.title}\n${s.passages.map((p) => `- ${p}`).join('\n') || '- (no passage)'}`,
    )
    .join('\n\n')}`
}

const STOP = new Set(
  'about above after again also been being between both could does doing down during each from further have having here into itself more most other over same should some such than that their them then there these they this those through under until very were what when where which while will with would your the and for are but not you all any can had her his how its our out own too was who why per typical typically around roughly usually generally often many much well also says said cost costs'.split(
    ' ',
  ),
)

/** A comma between thousands ("4,500", "12,000,000"), dropped so figures compare. */
const THOUSANDS = /(\d),(?=\d{3}(?!\d))/g

/** Figures in a text, written comparably: commas between digits dropped ("£4,500" -> "4500"). */
export function figuresIn(text: string): readonly string[] {
  return (text.replace(THOUSANDS, '$1').match(/\d+(?:\.\d+)?/g) ?? []).map((f) =>
    f.replace(/\.0+$/, ''),
  )
}

const hasFigure = (figure: string, text: string): boolean => {
  const flat = text.replace(THOUSANDS, '$1')
  const escaped = figure.replace('.', '\\.')
  return new RegExp(`(?<![\\d.])${escaped}(?:\\.0+)?(?![\\d])`).test(flat)
}

const CITE = /\[(\d{1,2}(?:\s*[,;]\s*\d{1,2})*)\]/g

/** Every [n] a sentence carries. */
export function citationsIn(sentence: string): readonly number[] {
  return [...sentence.matchAll(CITE)].flatMap((m) =>
    (m[1] ?? '')
      .split(/[,;]/)
      .map((x) => Number(x.trim()))
      .filter((n) => Number.isInteger(n)),
  )
}

const GAP =
  /\b(?:(?:do|does|did)\s+not|don't|doesn't|didn't|not)\s+(?:say|state|give|cover|mention|include|answer|show|list|provide|specify)\b|\bnothing\s+(?:I|that\s+I|we)?\s*read\b|\bno\s+(?:figure|figures|price|prices|estimate|information|data)\b|\bnot\s+(?:covered|answered|stated|given|mentioned)\b/i

/** The draft in sentences, with a citation written after the full stop moved back inside it. */
export function sentencesOf(draft: string): readonly string[] {
  const flat = draft
    .replace(/\r/g, '')
    // A heading is not a sentence of the answer.
    .replace(/^\s*#+\s+.*$/gm, '')
    .replace(/^\s*(?:[-*•]\s+|\d+[.)]\s+)/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/https?:\/\/\S+?(?=[.,;:!?)]?(?:\s|$))/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    // "costs £4,000. [1]" -> "costs £4,000 [1]."
    .replace(
      /([.!?])\s*((?:\[\d{1,2}(?:\s*[,;]\s*\d{1,2})*\]\s*)+)/g,
      (_m, stop: string, cites: string) => ` ${cites.replace(/\s+/g, '')}${stop} `,
    )
    .trim()
  return flat
    .split(/(?<=[.!?])\s+(?=["'(]?[A-Z0-9£$€])/)
    .map((s) => s.replace(/\s+([.!?,;:])/g, '$1').trim())
    .filter((s) => s.length > 0)
}

/** Holds each sentence of a drafted answer to the passages it cites; returns what passed and what was removed, with why. */
export function groundAnswer(draft: string, sources: readonly AnswerSource[]): Grounded {
  const byN = new Map(sources.map((s) => [s.n, s]))
  const sentences: string[] = []
  const dropped: DroppedSentence[] = []
  for (const sentence of sentencesOf(draft)) {
    const cited = [...new Set(citationsIn(sentence))]
    const words = sentence.replace(CITE, ' ')
    const figures = figuresIn(words)
    if (cited.length === 0) {
      // A sentence saying what was NOT found needs no number, and may carry no figure.
      if (figures.length === 0 && GAP.test(words)) sentences.push(sentence)
      else dropped.push({ sentence, why: 'uncited' })
      continue
    }
    if (cited.some((n) => !byN.has(n))) {
      dropped.push({ sentence, why: 'no_such_source' })
      continue
    }
    const pages = cited.map((n) => byN.get(n)).filter((s): s is AnswerSource => s !== undefined)
    const said = pages.map((p) => p.passages.join('\n')).join('\n')
    if (figures.some((f) => !hasFigure(f, said))) {
      dropped.push({ sentence, why: 'figure_not_in_source' })
      continue
    }
    const read = new Set(
      `${pages.map((p) => p.title).join(' ')} ${said}`
        .toLowerCase()
        .match(/[a-z][a-z-]{3,}/g)
        ?.map(stem) ?? [],
    )
    const own = (words.toLowerCase().match(/[a-z][a-z-]{3,}/g) ?? [])
      .filter((w) => !STOP.has(w))
      .map(stem)
    if (own.length > 0 && !own.some((w) => read.has(w))) {
      dropped.push({ sentence, why: 'not_from_source' })
      continue
    }
    const invented = inventedCitations(words, {
      texts: pages.map((p) => `${p.title}\n${p.url}\n${p.passages.join('\n')}`),
    })
    if (invented.length > 0) {
      dropped.push({ sentence, why: 'invented_source' })
      continue
    }
    sentences.push(sentence)
  }
  // A paragraph that is only "the pages do not say" answers nothing.
  const answers = sentences.some((s) => citationsIn(s).length > 0)
  return { dropped, sentences: answers ? sentences : [] }
}

/** The one line that says what was taken out, or empty. */
export function droppedLine(dropped: readonly DroppedSentence[]): string {
  if (dropped.length === 0) return ''
  const n = dropped.length
  const figure = dropped.filter((d) => d.why === 'figure_not_in_source').length
  const why =
    figure === n
      ? 'a figure in it was not on the page it cited'
      : figure > 0
        ? 'a figure was not on the page cited, or it did not rest on a page I kept'
        : 'it did not rest on a page I kept'
  return `(${String(n)} sentence${n === 1 ? '' : 's'} I drafted ${n === 1 ? 'was' : 'were'} left out because ${why}.)`
}
