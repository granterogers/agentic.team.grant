/**
 * What a web search searches FOR, when he says "search the web for that" (live test of 11 December 2026, bug 3).
 *
 * Whether a search is asked for is read from his own words (`entitled.research`), always. What it is ABOUT may need the
 * conversation: "Search the web for that" sent "that" to the search engine. When his words lean on an earlier turn (a
 * pronoun with nothing after it that names a thing here) and the thread resolver rewrote the sentence, the rewrite says
 * what "that" was, so it is what is searched for. The rewrite never decides THAT a search happens, only its subject.
 */

/** "that", "it", "this", "those", "these" standing for something said earlier, not "this project" or "that week". */
const LEANS_BACK =
  /\b(?:that|it|this|those|these|them)\b(?!\s+(?:project|chat|conversation|office|team|week|month|year|morning|afternoon|evening|time|one\s+of))/i

export const leansBack = (words: string): boolean => LEANS_BACK.test(words)

export const researchQuestion = (
  question: string,
  resolved: { readonly instruction: string; readonly changed: boolean },
): string =>
  resolved.changed && resolved.instruction.trim() !== '' && leansBack(question)
    ? resolved.instruction.trim()
    : question
