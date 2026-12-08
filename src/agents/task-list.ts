/**
 * "Add these 12 to-dos: book venue; pay deposit by the 28th; …" — a LIST of to-dos, stated in the message (QA F13, F26,
 * F64, R73, F56; handoff of 7 December 2026).
 *
 * `taskRequest` reads ONE task. Given a list it took everything after the verb as one title, so twelve items became one
 * to-do called "these 12 to-dos here: book venue" and the reply said "Added it". `extractionRequest` reads tasks the
 * office has to FIND inside a document; given "turn these notes into action items: venue needs deposit, …" it went
 * looking for a document called "these notes". Neither is this request: the items are already in the message, so the
 * office files each of them, as its own to-do, and says every title back.
 *
 * Deterministic, like every recogniser here. The expensive direction is the false positive (a dozen to-dos nobody asked
 * for), so a list is read only when the message ASKS for more than one task (a plural task noun, "each of these", or a
 * count) with a verb of making, and the items come after a colon or on their own lines. Anything else is left to the
 * single-task reader.
 */

/** A list of to-dos the person stated, each in their own words. */
export interface TaskList {
  readonly items: readonly string[]
  /** The words that made this a list request, for the routing reason. */
  readonly matched: string
  /** The count they said ("these 12 to-dos", "three tasks"), when they said one. */
  readonly said: number | null
}

const NUMBER_WORDS: Record<string, number> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
}
const COUNT = `(?:\\d{1,2}|${Object.keys(NUMBER_WORDS).join('|')})`
const PLURAL = '(?:tasks|to-?dos|todos|action\\s+items|actions|next\\s+steps|items|cards)'
const MAKING =
  '(?:add|make|create|put|log|file|raise|set\\s+up|turn|stick|jot|note\\s+down|write\\s+down|give\\s+me)'

/*
  The request half, before the items: a verb of making, then within a few words a plural task noun, "each of these" /
  "these" + "as (separate|its own) to-do", or a count. "Please add these as three separate to-dos:", "Add these 12
  to-dos here:", "Add three tasks:", "Turn these notes into action items:", "Please add each of these as its own to-do:".
*/
const ASKS_FOR_SEVERAL = new RegExp(
  `\\b${MAKING}\\b(?:\\W+\\w+){0,8}?\\W+(?:${COUNT}\\s+(?:\\w+\\s+)?${PLURAL}|${PLURAL}|(?:each|all)\\s+of\\s+(?:these|them|the\\s+following)|(?:separate|individual)\\s+(?:to-?dos?|tasks?))\\b`,
  'i',
)
const SAID_COUNT = new RegExp(`\\b(${COUNT})\\s+(?:\\w+\\s+)?${PLURAL}\\b`, 'i')
/** A prohibition or a report, not a request: "do not add these", "I made a list of to-dos: …". */
const NOT_ASKING =
  /\b(?:do ?n[o']t|never|no need to|i (?:made|wrote|listed|have)|there (?:are|were))\b/i

/** At most this many, so a pasted page cannot become a hundred to-dos. */
const MOST = 30
/** An item longer than this is a sentence about the work, not a to-do title. */
const LONGEST = 140

/** Split on commas that are not inside brackets: "Pay the deposit (due 28 Dec, cash), Hire 2 baristas". */
function splitOutsideBrackets(text: string, on: RegExp): string[] {
  const out: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? ''
    if (ch === '(' || ch === '[') depth += 1
    else if ((ch === ')' || ch === ']') && depth > 0) depth -= 1
    else if (depth === 0 && on.test(ch)) {
      out.push(text.slice(from, i))
      from = i + 1
    }
  }
  out.push(text.slice(from))
  return out
}

const clean = (item: string): string =>
  item
    .replace(/^\s*(?:[-*•·]|\d{1,2}[.)])\s+/, '')
    .replace(/^\s*(?:and|also|plus|then)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!]+$/, '')
    .trim()

/** The items of a list, in order: lines, then semicolons, then commas with a final "and". */
export function listItems(body: string): string[] {
  const text = String(body ?? '').trim()
  if (text === '') return []
  const byLine = text
    .split(/\r?\n/)
    .map(clean)
    .filter((x) => x !== '')
  if (byLine.length >= 2) return byLine
  const one = byLine[0] ?? ''
  const bySemicolon = splitOutsideBrackets(one, /;/)
    .map(clean)
    .filter((x) => x !== '')
  if (bySemicolon.length >= 2) return bySemicolon
  const byComma = splitOutsideBrackets(one, /,/)
    .map(clean)
    .filter((x) => x !== '')
  if (byComma.length < 2) {
    // "Book a cleaner and print the price list" alone is one task with two verbs: not split.
    return byComma
  }
  // "a, b and c": the last comma piece carries a final "and".
  const last = byComma[byComma.length - 1] ?? ''
  const tail = last.split(/\s+and\s+/i)
  if (tail.length === 2 && tail.every((x) => x.trim().split(/\s+/).length <= 6)) {
    return [...byComma.slice(0, -1), ...tail.map(clean)].filter((x) => x !== '')
  }
  return byComma
}

/** The request for several to-dos and its items, or null when this is not one. */
export function taskList(instruction: string): TaskList | null {
  const said = String(instruction ?? '').trim()
  if (said === '') return null
  /*
    The request half ends at a colon, or at a line break when the items are on lines of their own. Not necessarily the
    FIRST colon: "This is a QA test project: fictional data only… Add these 12 to-dos here: book venue; …" opens with
    a colon that asks for nothing. Each break is tried in order, and the request is the clause just before it (back to
    the previous sentence end or colon), so a preamble can neither make nor hide a list.
  */
  const breaks = [...said.matchAll(/:|\r?\n/g)].map((m) => m.index ?? -1).filter((i) => i >= 0)
  for (const cut of breaks) {
    const before = said.slice(0, cut)
    const start = Math.max(before.search(/[^.!?:\n]*$/), 0)
    const head = before.slice(start)
    if (NOT_ASKING.test(head)) continue
    const asks = ASKS_FOR_SEVERAL.exec(head)
    if (asks === null) continue
    const items = listItems(said.slice(cut + 1))
    if (items.length < 2 || items.length > MOST) return null
    if (items.some((x) => x.length > LONGEST)) return null
    const count = SAID_COUNT.exec(head)?.[1]?.toLowerCase() ?? null
    const n = count === null ? null : (NUMBER_WORDS[count] ?? Number.parseInt(count, 10))
    return { items, matched: asks[0].slice(0, 80), said: Number.isFinite(n) ? n : null }
  }
  return null
}

/*
  A TO-DO NEEDS NO OWNER (QA of 7 December 2026, F48). In five of eight create requests the team answered "just tell me
  who should own it and I'll create the task". The To-dos form says "Nobody yet" is fine, and the office files a to-do
  with no owner, so the question is a step that exists only in the model's habits. When the message asks for a to-do
  and names nobody to give it to, the reply is told so in its prompt.
*/
const ASKS_FOR_A_TODO =
  /\b(?:add|create|make|put|log|file|set\s+up|jot|note)\b[^.!?]{0,60}\b(?:to-?dos?|tasks?|reminders?|action\s+items?)\b|\b(?:to-?do|task)\s+(?:list|for)\b|\bremind\s+me\b/i
const NAMES_AN_OWNER =
  /\b(?:assign|owner|own(?:s|ed)?\s+by|give\s+it\s+to|for\s+(?:him|her|them)|delegate)\b/i

/** True when a message asks for a to-do and says nothing about who should own it. */
export const asksForAnUnownedTodo = (instruction: string): boolean => {
  const said = String(instruction ?? '')
  return ASKS_FOR_A_TODO.test(said) && !NAMES_AN_OWNER.test(said)
}

export const NO_OWNER_NEEDED_LINE =
  'A to-do needs only its title. Do not ask who should own it, and do not hold it back until an owner is named: ' +
  'an unowned to-do ("Nobody yet") is normal here. Ask about an owner only if the message itself talks about ' +
  'assigning or giving the work to someone.'

/** A to-do title from a list item: their words, with a capital first letter. */
export const itemTitle = (item: string): string => {
  const t = item.trim()
  return t === '' ? t : t[0]?.toUpperCase() + t.slice(1)
}
