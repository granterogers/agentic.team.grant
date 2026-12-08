/**
 * What was said earlier today, found when it is asked about (QA F39, 7 December 2026).
 *
 * "I have no record of what you told me about email approvals today", with "No, draft only. Don't send anything." six
 * messages up the same project chat an hour earlier. The working window is thirty minutes, so the turn was out of view,
 * and the recall that should have reached it needed every word of the question in one turn. Migration 1153 fixes the
 * recall and adds `app.conversation_today`; this module decides when to read the day, and writes the answer in code when
 * the reply still says there is no record while the chat's own record holds the turns.
 */
import { asksWhatWasSaid } from './negation.ts'

/** The question asks about something said earlier (today, before, an hour ago), so the day's turns are read. */
export const asksAboutEarlier = (text: string): boolean =>
  asksWhatWasSaid(text) ||
  (/\b(?:earlier|today|this\s+(?:morning|afternoon|evening)|an?\s+(?:hour|while)\s+ago|just\s+now)\b/i.test(
    text,
  ) &&
    /\b(?:said|say|told|tell|mentioned|mention|asked|ask|decided|agreed)\b/i.test(text) &&
    /\b(?:i|we|you)\b/i.test(text))

/** The reply says there is no record of what the person said, which the chat's own record can contradict. */
export const claimsNoRecordOfSaid = (reply: string): boolean =>
  /\b(?:no|any)\s+record\s+of\s+(?:what\s+you|you\s+(?:telling|saying|asking|mentioning)|(?:that|this)\s+conversation|(?:an?\s+)?earlier\s+(?:message|conversation|instruction))\b/i.test(
    reply,
  ) ||
  /\b(?:don(?:'|’)?t|do\s+not)\s+(?:have\s+(?:a\s+)?record\s+of|see|remember)\s+(?:what\s+you|you\s+(?:telling|saying|mentioning))\b/i.test(
    reply,
  )

export interface EarlierTurn {
  readonly said: string
  readonly answered?: string | null
  /** The office-local time it was said, "21:17", when the record has it. */
  readonly local?: string | null
}

const STOP = new Set(
  'what when which where about there their today earlier this that with from have tell told said asked mentioned would could should into your mine just hour while again please'.split(
    ' ',
  ),
)
const stems = (text: string): Set<string> =>
  new Set(
    (text.toLowerCase().match(/[a-z]{4,}/g) ?? [])
      .filter((w) => !STOP.has(w))
      .map((w) => w.slice(0, 5)),
  )

/**
 * The answer written from the chat's own record, or null when the record holds nothing to show.
 *
 * Turns that share a word with the question (in what was said or in the answer to it) are shown; when none does, the
 * last five are, because the person asked about the conversation and these are it. Quoted as said, with the time.
 */
export function saidEarlierReply(turns: readonly EarlierTurn[], question: string): string | null {
  // One line per thing said: the day's read and the conversation window can both hold a turn; the timed copy is kept.
  const byText = new Map<string, EarlierTurn>()
  for (const t of turns) {
    const key = t.said.trim().replace(/\s+/g, ' ')
    if (key === '') continue
    const had = byText.get(key)
    if (had === undefined || (!had.local && t.local)) byText.set(key, t)
  }
  const usable = [...byText.values()]
  if (usable.length === 0) return null
  const asked = stems(question)
  const sharing = usable.filter((t) => {
    const seen = stems(`${t.said} ${t.answered ?? ''}`)
    for (const w of asked) if (seen.has(w)) return true
    return false
  })
  const shown = (sharing.length > 0 ? sharing : usable.slice(-5)).slice(-8)
  const lines = shown.map((t) => {
    const text = t.said.trim().replace(/\s+/g, ' ')
    const clipped = text.length > 220 ? `${text.slice(0, 217)}…` : text
    return `- ${t.local ? `${t.local}: ` : ''}"${clipped}"`
  })
  return (
    `${sharing.length > 0 ? 'Here is what you said about that in this chat earlier:' : 'Here is what you said in this chat earlier:'}\n` +
    `${lines.join('\n')}\n` +
    "I wrote that from this chat's own record." +
    (lines.length > 1 ? ' Tell me which one you mean and I will pick it up from there.' : '')
  )
}
