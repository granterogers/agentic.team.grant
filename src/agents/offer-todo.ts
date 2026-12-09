/**
 * An obligation stated as a fact, or work stated as prose, is OFFERED as a to-do, never filed (#292).
 *
 * Two misses the Shadow Grant harness found, both landing on `thought`, the unrecognised default:
 *
 *     the funding officer is going to want that paperwork before the tenth
 *     we still owe the funding officer the paperwork and the tenth is coming up
 *     right so the bid needs the budget page redone, someone has to chase the letter of support, and the whole thing
 *     wants proofreading before it goes
 *
 * Nobody says "create a task". The office already KNOWS it did not understand (`Classification.recognised` is false),
 * and it answered with a pleasant remark either way, which from his side is indistinguishable from being ignored.
 *
 * ## Ask, never file
 *
 * #289 is right that a false positive costs the person the WORK while a miss costs him a to-do he adds himself, and
 * `noaction.thinking-aloud` is a real family ("I keep wondering whether the middle tier is priced right"). So this
 * never creates anything. It only finds the words for a QUESTION ("Shall I make that a to-do: send the funding officer
 * the paperwork, due the 10th?"), which the handler asks with the plan step's own Yes and No, and a Yes files the to-do
 * through `app.task_add`, the function `app.hq_task_add` itself calls.
 *
 * ## Narrow on purpose
 *
 * Deterministic, and each reading needs every one of its parts or it reads nothing:
 *
 *   - an OBLIGATION needs a counterparty (a role, "the funding officer", or a capitalised name), a deliverable ("the
 *     paperwork") and a date the deadline resolver can actually resolve. A message without a date is not offered: an
 *     obligation with no deadline is too close to a remark to ask about.
 *   - a LIST needs two or more clauses that each state work in one of three closed shapes ("X needs the Y redone",
 *     "someone has to <verb> ...", "X wants <gerund>ing"), with the participle or gerund on a closed list. Each shape
 *     is anchored at the START of its clause, which is the lesson of the eight-clause musing that was once filed as a
 *     procedure called "Shoulding decide": "suggest when we should decide" was matched in the middle of a sentence.
 *
 * A clause that wonders ("whether", "maybe", "not sure", "if") is never work, and a message that ends in a question is
 * never offered: it is asking, not stating.
 */

import { clauses, spoken } from './clauses.ts'
import { type Due, dueOn, withoutTheDate } from './due.ts'
import type { Classification } from './intent.ts'
import { OPERATOR_TIMEZONE } from './office-time.ts'

/** One to-do the offer would file if he says yes. */
export interface OfferedTodo {
  readonly title: string
  /** ISO date, or null when the words named none the resolver could be sure of. */
  readonly due_on: string | null
}

export interface TodoOffer {
  /** `obligation`: a counterparty, a deliverable and a date. `list`: two or more clauses of work. */
  readonly kind: 'obligation' | 'list'
  readonly todos: readonly OfferedTodo[]
  /** The question, composed here in code, that ends the reply and is the blocker's requested action. */
  readonly sentence: string
}

const ORDINALS: Readonly<Record<string, number>> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
  eleventh: 11,
  twelfth: 12,
  thirteenth: 13,
  fourteenth: 14,
  fifteenth: 15,
  sixteenth: 16,
  seventeenth: 17,
  eighteenth: 18,
  nineteenth: 19,
  twentieth: 20,
  thirtieth: 30,
}

const suffix = (n: number): string =>
  n % 10 === 1 && n !== 11
    ? 'st'
    : n % 10 === 2 && n !== 12
      ? 'nd'
      : n % 10 === 3 && n !== 13
        ? 'rd'
        : 'th'

/**
 * "the tenth" as the deadline resolver reads it ("the 10th"), and "the tenth is coming up" as the deadline it states
 * ("by the 10th"). Only after "the", so "first thing" is left alone; the resolver's own guard then refuses "the 2nd
 * page", because a day of the month is never followed by a noun.
 */
export const datesInDigits = (text: string): string =>
  text
    .replace(
      /\bthe\s+(?:(twenty|thirty)[\s-](first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)|(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|thirtieth))\b/gi,
      (whole, tens: string | undefined, unit: string | undefined, single: string | undefined) => {
        const n =
          tens !== undefined && unit !== undefined
            ? (tens.toLowerCase() === 'twenty' ? 20 : 30) + (ORDINALS[unit.toLowerCase()] ?? 0)
            : (ORDINALS[(single ?? '').toLowerCase()] ?? 0)
        return n >= 1 && n <= 31 ? `the ${String(n)}${suffix(n)}` : whole
      },
    )
    .replace(
      /\b(the\s+\d{1,2}(?:st|nd|rd|th))\s+is\s+(?:coming\s+up|nearly\s+here|almost\s+here|close|looming|approaching|getting\s+close)\b/gi,
      'by $1',
    )

/** Words that make a clause a musing rather than work. */
const WONDERING =
  /\b(?:whether|wonder|wondering|wondered|not\s+sure|unsure|maybe|perhaps|might|if|unless|in\s+case|i\s+suppose|i\s+guess|should\s+we|do\s+we|could\s+we)\b/i

/** Who an obligation is owed to: a role, so a thing ("the website") is never a counterparty. */
const ROLE =
  '(?:officer|officers|funder|funders|client|clients|customer|customers|landlord|accountant|accountants|lawyer|lawyers|solicitor|solicitors|bank|council|board|auditor|auditors|manager|director|supplier|suppliers|printer|printers|venue|insurer|insurers|inspector|editor|publisher|agent|partner|partners|investor|investors|trustee|trustees|committee|panel|lender|tenant|tenants|contractor|contractors|builder|builders|architect|designer|assessor|examiner|reviewer|reviewers|registrar|treasurer|caterer|photographer|vendor|buyer|agency|foundation|charity|school|university|hmrc)'
const COUNTERPARTY = `(?:the|our|my|their)\\s+(?:[a-z'-]+\\s+){0,2}?${ROLE}`
/** What is owed: a noun phrase opened by a determiner, short, and stopping before a date or a conjunction. */
const DELIVERABLE =
  "(?:the|that|those|this|these|our|my|some|a|an)\\s+(?:[a-z'-]+\\s+){0,3}?[a-z'-]+(?=\\s+(?:before|by|on|until|till|and|so|but|for|to)\\b|\\s*[,.;!]|\\s*$)"
const WANTS =
  "(?:is\\s+going\\s+to\\s+want|'s\\s+going\\s+to\\s+want|is\\s+gonna\\s+want|will\\s+want|wants|needs|is\\s+expecting|expects|is\\s+waiting\\s+(?:for|on)|has\\s+asked\\s+(?:us\\s+)?for|asked\\s+(?:us\\s+)?for|is\\s+chasing\\s+(?:us\\s+)?for)"
const OWE =
  "(?:we|i)\\s+(?:still\\s+)?(?:owe|promised|(?:have|need)\\s+to\\s+(?:send|get|give)|'ve\\s+got\\s+to\\s+(?:send|get|give))"

const NOT_A_THING = /\b(?:is|are|was|were|be|been|being|whether|if|it|right|wrong|priced)\b/i
/** A name is a capitalised word that is not the start of a sentence's ordinary words or a day or month. */
const NOT_A_NAME =
  /^(?:I|The|We|Our|My|It|This|That|So|Right|And|But|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December)$/

/** "that paperwork" is the paperwork: a to-do is read later, away from the sentence "that" pointed into. */
const tidyDeliverable = (d: string): string => d.replace(/^(?:that|those|this|these)\b/i, 'the')

const first = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
const lowerFirst = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1)

const wondersBefore = (text: string, at: number): boolean => WONDERING.test(text.slice(0, at))

/**
 * The counterparty and deliverable of an obligation stated as a fact, or null.
 *
 * Exported for the tests, which pin the negatives as hard as the positives.
 */
export function obligationIn(text: string): { counterparty: string; deliverable: string } | null {
  const said = String(text ?? '')
  const lower = said.toLowerCase()
  const shapes: readonly [RegExp, 'cp-del' | 'del-cp'][] = [
    [new RegExp(`\\b(${COUNTERPARTY})\\s+${WANTS}\\s+(${DELIVERABLE})`, 'i'), 'cp-del'],
    [new RegExp(`\\b${OWE}\\s+(${COUNTERPARTY})\\s+(${DELIVERABLE})`, 'i'), 'cp-del'],
    [new RegExp(`\\b${OWE}\\s+(${DELIVERABLE})\\s+to\\s+(${COUNTERPARTY})\\b`, 'i'), 'del-cp'],
  ]
  for (const [re, order] of shapes) {
    const m = re.exec(lower)
    if (m === null) continue
    if (wondersBefore(lower, m.index)) return null
    const cp = (order === 'cp-del' ? m[1] : m[2]) ?? ''
    const del = (order === 'cp-del' ? m[2] : m[1]) ?? ''
    if (NOT_A_THING.test(del)) continue
    return { counterparty: cp.trim(), deliverable: tidyDeliverable(del.trim()) }
  }
  // A person by name, read case-sensitively so an ordinary word is never taken for one: "Sarah needs the deck by Friday".
  const named = new RegExp(
    `\\b([A-Z][a-z]+(?:\\s+[A-Z][a-z]+)?)\\s+${WANTS}\\s+(${DELIVERABLE})`,
  ).exec(said)
  if (named !== null) {
    const who = named[1] ?? ''
    const del = named[2] ?? ''
    if (
      !who.split(/\s+/).some((w) => NOT_A_NAME.test(w)) &&
      !NOT_A_THING.test(del) &&
      !wondersBefore(lower, named.index)
    ) {
      return { counterparty: who, deliverable: tidyDeliverable(del.trim()) }
    }
  }
  return null
}

const PARTICIPLES: Readonly<Record<string, string>> = {
  redone: 'redo',
  done: 'do',
  rewritten: 'rewrite',
  written: 'write',
  redrafted: 'redraft',
  drafted: 'draft',
  sent: 'send',
  signed: 'sign',
  checked: 'check',
  chased: 'chase',
  fixed: 'fix',
  updated: 'update',
  finished: 'finish',
  booked: 'book',
  printed: 'print',
  proofread: 'proofread',
  reviewed: 'review',
  edited: 'edit',
  paid: 'pay',
  filed: 'file',
  submitted: 'submit',
  costed: 'cost',
  tidied: 'tidy',
  formatted: 'format',
  translated: 'translate',
  renewed: 'renew',
  finalised: 'finalise',
  finalized: 'finalize',
  completed: 'complete',
  returned: 'return',
  posted: 'post',
  emailed: 'email',
  scanned: 'scan',
  uploaded: 'upload',
  ordered: 'order',
  confirmed: 'confirm',
  replaced: 'replace',
  repaired: 'repair',
  cleaned: 'clean',
  approved: 'approve',
}

const GERUNDS: Readonly<Record<string, string>> = {
  proofreading: 'proofread',
  checking: 'check',
  signing: 'sign',
  chasing: 'chase',
  updating: 'update',
  editing: 'edit',
  fixing: 'fix',
  finishing: 'finish',
  reviewing: 'review',
  booking: 'book',
  sending: 'send',
  printing: 'print',
  rewriting: 'rewrite',
  writing: 'write',
  redoing: 'redo',
  redrafting: 'redraft',
  drafting: 'draft',
  tidying: 'tidy',
  filing: 'file',
  costing: 'cost',
  formatting: 'format',
  translating: 'translate',
  renewing: 'renew',
  finalising: 'finalise',
  cleaning: 'clean',
  submitting: 'submit',
}

/** Verbs that are deliberation, not work: "someone has to decide" is a musing about work, not a piece of it. */
const DELIBERATING = new Set([
  'decide',
  'think',
  'wonder',
  'consider',
  'figure',
  'work',
  'ask',
  'say',
  'know',
  'be',
  'look',
  'see',
  'suggest',
])

const FILLERS = /^(?:(?:right|ok|okay|so|and|also|plus|then|oh|well|anyway|now)\b[\s,]*)+/i
const DET = "(?:the|a|an|our|its|their|this|that|my)\\s+(?:[a-z'-]+\\s+){0,3}?[a-z'-]+"
const SUBJECT = "(?:the|our|this|that|my|it)(?:\\s+[a-z'-]+){0,3}?"

/**
 * The to-do one clause states, in the imperative ("redo the budget page"), or null when it states no work.
 */
export function workIn(clause: string): string | null {
  const c = String(clause ?? '')
    .trim()
    .toLowerCase()
    .replace(FILLERS, '')
    .replace(/[.!;,]+$/, '')
    .trim()
  if (c === '' || c.includes('?') || WONDERING.test(c)) return null

  // "the bid needs the budget page redone"
  const needsDone = new RegExp(
    `^${SUBJECT}\\s+needs\\s+(${DET})\\s+(${Object.keys(PARTICIPLES).join('|')})\\b(.*)$`,
  ).exec(c)
  if (needsDone !== null) {
    const verb = PARTICIPLES[needsDone[2] ?? '']
    if (verb !== undefined) return `${verb} ${needsDone[1] ?? ''}${needsDone[3] ?? ''}`.trim()
  }
  // "someone has to chase the letter of support"
  const someone =
    /^(?:someone|somebody)\s+(?:has\s+to|needs\s+to|must|should|ought\s+to|has\s+got\s+to|'s\s+got\s+to)\s+([a-z]+)\b(.*)$/.exec(
      c,
    )
  if (someone !== null) {
    const verb = someone[1] ?? ''
    if (!DELIBERATING.has(verb) && (someone[2] ?? '').trim() !== '')
      return `${verb}${someone[2] ?? ''}`.trim()
  }
  // "the whole thing wants proofreading before it goes"
  const wantsDoing = new RegExp(
    `^(${SUBJECT})\\s+(?:wants|needs)\\s+(${Object.keys(GERUNDS).join('|')})\\b(.*)$`,
  ).exec(c)
  if (wantsDoing !== null) {
    const verb = GERUNDS[wantsDoing[2] ?? '']
    if (verb !== undefined)
      return `${verb} ${(wantsDoing[1] ?? '').trim()}${wantsDoing[3] ?? ''}`.trim()
  }
  return null
}

const COUNT = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']

const listed = (items: readonly string[]): string =>
  items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1] ?? ''}`

/**
 * What to offer, or null when there is nothing to offer.
 *
 * Null whenever the message was RECOGNISED: then a reader that understood it decides what happens, and an offer on
 * top of an action would be asking permission for something already being done.
 */
export function todoOffer(
  text: string,
  classification: Pick<Classification, 'recognised'>,
  now: Date = new Date(),
  timeZone: string = OPERATOR_TIMEZONE,
): TodoOffer | null {
  if (classification.recognised) return null
  // "&" is "and", as the clause splitter reads it.
  const said = spoken(String(text ?? '').trim())
  if (said === '' || /\?\s*$/.test(said)) return null

  const digits = datesInDigits(said)
  const owed = obligationIn(digits)
  if (owed !== null) {
    const due: Due | null = dueOn(digits, now, timeZone)
    if (due !== null) {
      const title = `Send ${owed.counterparty} ${owed.deliverable}`
      if (title.length <= 200) {
        return {
          kind: 'obligation',
          todos: [{ title, due_on: due.on }],
          sentence: `Shall I make that a to-do: ${lowerFirst(title)}, due ${due.from}?`,
        }
      }
    }
  }

  const work = clauses(said)
    .map((c) => {
      const w = workIn(datesInDigits(c))
      if (w === null) return null
      const due = dueOn(w, now, timeZone)
      const title = first(withoutTheDate(w, due))
      return title.length <= 200 ? { title, due_on: due?.on ?? null } : null
    })
    .filter((t): t is OfferedTodo => t !== null)
  if (work.length >= 2) {
    const n = work.length
    return {
      kind: 'list',
      todos: work,
      sentence: `Shall I make these ${COUNT[n] ?? String(n)} to-dos: ${listed(work.map((t) => lowerFirst(t.title)))}?`,
    }
  }
  return null
}
