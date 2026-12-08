/*
  ASK BEFORE ACTING ON A THING NOBODY NAMED (QA 7 December 2026, group C; Grant's "Do now" rank 4).

  Eight requests that named nothing got no question, and two of them changed records:
    R26 "move it to the 14th"-style turn  -> the team picked "Order the coffee beans" and changed its date.
    R27 "Add the usual."                  -> a to-do titled "the usual" was created and the reply said "Added it".
    R30 "Tell them no." / R31 "Do the same for the other one." / R32 "Send me that file." -> the team guessed who or which.

  The rule, read in code before the team turn: a short request to do something to "it", "that", "them", "the other
  one", "that file" or "the usual", when nothing just before it in this chat names exactly one thing, is answered with
  a question and nothing is changed. It does not ask when the office's previous reply asked or offered something (then
  "send it" or "do that" is the answer), or when that reply named exactly one item (then "move it" means that item).
*/

/** A to-do title that is only a stand-in for things the person did not list. */
const PLACEHOLDER =
  /^\s*(?:the\s+|my\s+|our\s+)?(?:usual|normal|regular|same|standard)(?:\s+(?:ones?|tasks?|to-?dos?|stuff|things|list|bits|lot))?\s*[.!]?\s*$|^\s*(?:it|that|this|them|those|these|that\s+one|this\s+one|the\s+other\s+one|the\s+thing|that\s+thing|stuff|things|something|the\s+rest|everything|all\s+of\s+(?:it|them))\s*[.!]?\s*$/i

/** "the usual", when a to-do title is only that; null for a real title. */
export function placeholderTitle(title: string | null | undefined): string | null {
  const t = String(title ?? '').trim()
  return t !== '' && PLACEHOLDER.test(t) ? t.replace(/[.!]+$/, '').trim() : null
}

/** The question for a to-do that would have been titled with a stand-in. */
export const whichOnesQuestion = (phrase: string): string =>
  `Which to-dos do you mean by “${phrase}”? Send them as a list, one per line or separated by semicolons, and I will add each one. Nothing has been added yet.`

const LEAD = String.raw`^\s*(?:(?:ok(?:ay)?|right|so|and|then|now)[,.]?\s+)?(?:please\s+|(?:can|could|would|will)\s+you\s+(?:please\s+)?|just\s+|go\s+ahead\s+and\s+)?`

/** Verbs that change or send something. Stop, cancel, forget and undo are read by their own readers first. */
const VERB = String.raw`(?<verb>move|push|pull|bring|shift|change|reschedule|rename|delete|remove|pay|decline|reject|refuse|accept|approve|email|message|text|tell|send|forward|share|sort(?:\s+out)?|deal\s+with|handle|fix|chase|book|confirm|finish|close|complete|tick(?:\s+off)?|mark|assign|update|edit)`

const OBJECT = String.raw`(?<object>it|that|this|them|those|these|him|her|that\s+one|this\s+one|the\s+other\s+one|the\s+others|that\s+file|the\s+file|that\s+doc(?:ument)?|the\s+doc(?:ument)?|that\s+thing|the\s+thing|that\s+email|the\s+email|that\s+message|the\s+message)`

/** What may follow the object without naming anything: a date, a direction, "no", "for me". */
const TAIL = String.raw`(?:\s+(?:me|us|to\s+me|for\s+me|back|forward|over|out|off|up|down|no|yes|now|today|tomorrow|again|too|as\s+well|instead|please|done|(?:a|an|one|two|three|\d+)\s+(?:day|week|month|hour|bit)s?|(?:to|for|by|on|until|till|before|after|next|this)\b[^.!?\n]{0,40}))*\s*[.!]*\s*$`

const ACTS_ON_UNNAMED = new RegExp(`${LEAD}${VERB}\\s+(?:(?:me|us)\\s+)?${OBJECT}${TAIL}`, 'i')

/** "Do the same for the other one", "same again for them". */
const SAME_FOR = new RegExp(
  `${LEAD}(?:do\\s+)?(?:the\\s+)?same(?:\\s+again)?\\s+(?:for|with|to)\\s+${OBJECT}\\s*[.!]*\\s*$`,
  'i',
)

/** "Add the usual", "create the normal tasks". */
const ADDS_PLACEHOLDER = new RegExp(
  `${LEAD}(?:add|create|make|set\\s+up|put\\s+(?:in|on))\\s+(?<phrase>(?:the\\s+|my\\s+|our\\s+)?(?:usual|normal|regular|same|standard)(?:\\s+(?:ones?|tasks?|to-?dos?|stuff|things|list|bits|lot))?)(?:\\s+(?:here|again|for\\s+(?:this|the)\\s+project|to\\s+(?:the|my)\\s+list))?\\s*[.!]*\\s*$`,
  'i',
)

export interface Unnamed {
  readonly kind: 'placeholder' | 'pronoun'
  /** The words that named nothing, as typed: "the usual", "them", "that file". */
  readonly phrase: string
  readonly verb: string | null
}

/** A request whose object names nothing, or null. */
export function unnamedObject(text: string): Unnamed | null {
  const t = String(text ?? '')
  if (t.length > 120 || /[?\n]/.test(t)) return null
  const adds = ADDS_PLACEHOLDER.exec(t)
  if (adds?.groups?.phrase)
    return { kind: 'placeholder', phrase: adds.groups.phrase.trim(), verb: 'add' }
  const same = SAME_FOR.exec(t)
  if (same?.groups?.object)
    return { kind: 'pronoun', phrase: same.groups.object.trim(), verb: null }
  const acts = ACTS_ON_UNNAMED.exec(t)
  if (acts?.groups?.object && acts.groups.verb) {
    const verb = acts.groups.verb.toLowerCase().replace(/\s+/g, ' ')
    // "Do it." / "Do that." is not read here at all: it is a go-ahead, and the approval readers own it.
    return { kind: 'pronoun', phrase: acts.groups.object.trim(), verb }
  }
  return null
}

/** Quoted or bold items in a reply: “X”, "X", **X**, ‘X’. */
const namedItems = (reply: string): string[] => {
  const found = new Set<string>()
  for (const m of reply.matchAll(
    /\*\*([^*\n]{2,120})\*\*|“([^”\n]{2,120})”|‘([^’\n]{2,120})’|"([^"\n]{2,120})"/g,
  )) {
    const item = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim().toLowerCase()
    if (item !== '') found.add(item)
  }
  return [...found]
}

/** The office's previous reply asked or offered something, so this turn answers it. */
const ASKED =
  /\?\s*(?:\*+)?\s*$|\b(?:want\s+me\s+to|shall\s+i|should\s+i|would\s+you\s+like|do\s+you\s+want|say\s+(?:yes|the\s+word)|reply\s+yes|if\s+you\s+want\s+(?:me\s+to|it))\b/i

/**
 * Whether this chat already says what the request is about: the previous reply asked or offered something, or named
 * exactly one item. With no previous turn, nothing does.
 */
export function referentKnown(previousReply: string | null | undefined): boolean {
  const reply = String(previousReply ?? '').trim()
  if (reply === '') return false
  if (ASKED.test(reply)) return true
  return namedItems(reply).length === 1
}

const WHO = /^(?:them|him|her|those|these|the\s+others)$/i
const FILE = /\b(?:file|doc(?:ument)?)\b/i
const MESSAGE = /\b(?:email|message)\b/i
const CHANGES_DATE = /^(?:move|push|pull|bring|shift|reschedule|change)$/

/** The question that replaces acting on a guess. Says that nothing was changed. */
export function clarifyingQuestion(u: Unnamed): string {
  if (u.kind === 'placeholder') return whichOnesQuestion(u.phrase)
  const said = `“${u.phrase}”`
  const nothing = 'I have not changed or sent anything yet.'
  if (FILE.test(u.phrase))
    return `Which file do you mean by ${said}? Tell me its name, or open it in the project’s Docs, and I will use that one. ${nothing}`
  if (MESSAGE.test(u.phrase))
    return `Which ${MESSAGE.exec(u.phrase)?.[0] ?? 'message'} do you mean by ${said}? Tell me who it was to or what it was about. ${nothing}`
  if (WHO.test(u.phrase)) {
    const pay =
      u.verb === 'pay'
        ? ' I cannot make payments myself; I can add a to-do to pay them, or draft the message.'
        : ''
    return `Who do you mean by ${said}? Tell me the person or company by name and I will go from there.${pay} ${nothing}`
  }
  if (u.verb !== null && CHANGES_DATE.test(u.verb))
    return `Which one do you mean by ${said}? Tell me the to-do or event by name, for example “move ‘Order the coffee beans’ to Monday”, and I will change that one. ${nothing}`
  if (u.verb === 'pay')
    return `What do you mean by ${said}? I cannot make payments myself; tell me what it is and I can add a to-do to pay it, or draft the message. ${nothing}`
  return `Which one do you mean by ${said}? Tell me the to-do, file or person by name and I will do it. ${nothing}`
}

/**
 * The clarifying question for this request, or null to carry on: the request names nothing, and the previous reply in
 * this chat neither asked or offered something nor named exactly one item.
 */
export function askBeforeActing(
  text: string,
  previousReply: string | null | undefined,
  /** A question of the office's is waiting on the person: "send it" answers it. */
  questionWaiting = false,
): string | null {
  const u = unnamedObject(text)
  if (u === null) return null
  if (u.kind === 'pronoun' && (questionWaiting || referentKnown(previousReply))) return null
  return clarifyingQuestion(u)
}
