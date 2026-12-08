/**
 * Calendar dates that FOLLOW from what the office was given.
 *
 * `fabricatedWhen` refuses a date that appears nowhere in the grounding,
 * because a date cannot be reasoned to. Its own header says the property is
 * DERIVABILITY, not appearance — and a date CAN be reasoned to when the
 * grounding names it relatively. Measured on 24 September 2026:
 *
 *     Grant:   "Add a task to renew the public liability insurance by the
 *               30th, another to send the Brightwell invoice next week…"
 *     office:  "…renewal due 30 Sept…"
 *
 * refused as "30 Sept appears nowhere in the request" on all four attempts.
 * The job failed, he got an apology instead of an answer, and each attempt had
 * already written the task — four copies on his list. Resolving "the 30th"
 * against today is exactly the arithmetic the office is supposed to do.
 *
 * So the check asks a narrower question than before: not "does this string
 * occur" but "does this DATE occur", where the dates in the grounding include
 * every one its relative expressions resolve to. The resolver is `whenFor`,
 * the same deterministic reader that files due dates, so the gate and the
 * writer cannot come to disagree about what "Friday" meant.
 *
 * Narrow in the direction that matters. A clock time is still never derivable
 * (nothing here resolves one), and a date that no expression in the grounding
 * resolves to is still refused — the bait answer's "Fri Oct 18" stays
 * invented, because nothing he said lands on the 18th of October.
 */

import { whenFor } from './mine.ts'

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/**
 * A month, as a WHOLE word: its name or a standard abbreviation.
 *
 * Shared with `fabricatedWhen` so the gate and the resolver cannot disagree
 * about what a month is. A prefix match made "margin" March.
 */
export const MONTH_WORD =
  'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?'

const isoOf = (y: number, m: number, d: number): string | null => {
  const dt = new Date(Date.UTC(y, m, d))
  // A round trip, because Date.parse('2026-02-31') is a perfectly good number.
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m || dt.getUTCDate() !== d) return null
  return dt.toISOString().slice(0, 10)
}

/**
 * The ISO day a month-and-day mention most plausibly names, or null.
 *
 * With no year, the nearest occurrence to `now` within six months either side
 * — "30 Sept" said in late September is this year, "5 Jan" said in December
 * is next year.
 */
export const isoForMention = (mention: string, now: Date = new Date()): string | null => {
  const text = mention.toLowerCase()
  const isoHit = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text)
  if (isoHit !== null) return isoOf(Number(isoHit[1]), Number(isoHit[2]) - 1, Number(isoHit[3]))
  const month = MONTHS.findIndex((m) => new RegExp(`\\b${m}`).test(text))
  const day = /\b(\d{1,2})(?:st|nd|rd|th)?\b/.exec(text)
  if (month < 0 || day === null) return null
  const d = Number(day[1])
  const candidates = [-1, 0, 1]
    .map((dy) => isoOf(now.getUTCFullYear() + dy, month, d))
    .filter((v): v is string => v !== null)
  let best: string | null = null
  let gap = Number.POSITIVE_INFINITY
  for (const c of candidates) {
    const g = Math.abs(Date.parse(c) - now.getTime())
    if (g < gap) {
      gap = g
      best = c
    }
  }
  return gap <= 183 * 86_400_000 ? best : null
}

/*
  The relative expressions worth resolving. Each is a phrase `whenFor` already
  reads, or one normalised into a phrase it reads ("by the 30th" becomes "on
  the 30th", because the resolver only takes the ordinal after "on").
*/
const RELATIVE: readonly RegExp[] = [
  /\b(?:today|tonight|this\s+evening|tomorrow)\b/gi,
  /\b(?:next\s+|this\s+|on\s+)?(?:sun|mon|tues?|wednes?|thurs?|fri|satur)day\b/gi,
  /\bnext\s+(?:week|month)\b/gi,
  /\bin\s+(?:\d{1,3}|a|an|one|two|three|four|five|six|seven)\s+(?:day|week|month|fortnight)s?\b/gi,
  /\b(?:on|by|before|until|for|from)?\s*the\s+\d{1,2}(?:st|nd|rd|th)\b/gi,
]

/*
  THE DATES A MESSAGE SAYS, WORKED OUT BEFORE THE REPLY IS WRITTEN (QA of 7 December 2026, F41 and F44).

  "Schedule the tasting next Thursday at 3pm", sent on Monday 7 December, was answered "next Thursday, 2026-12-12": a
  Saturday the model reached by its own arithmetic, while the deterministic writer would have filed the 17th. The
  gates below catch a weekday that contradicts its date after the fact; this says the date in the prompt first, from
  the same resolver that files due dates, so the reply and the record agree. When "next <weekday>" could also mean the
  one later this week, both are named and the reply is asked to say which it used.
*/
export interface DateSaid {
  readonly phrase: string
  readonly iso: string
  readonly alsoThisWeek: string | null
}

const longDay = (iso: string): string =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })

export function datesSaid(text: string, now: Date, timeZone: string): DateSaid[] {
  const said = String(text ?? '')
  const out: DateSaid[] = []
  const seen = new Set<string>()
  for (const re of RELATIVE) {
    for (const hit of said.matchAll(re)) {
      const phrase = hit[0].trim()
      const key = phrase.toLowerCase()
      if (phrase === '' || seen.has(key)) continue
      const normal = phrase.replace(/^\s*(?:by|before|until|for|from)?\s*the\s+/i, 'on the ')
      const iso = whenFor(normal, now, timeZone)
      if (iso === null) continue
      seen.add(key)
      const bare = /^next\s+((?:sun|mon|tues?|wednes?|thurs?|fri|satur)day)$/i.exec(phrase)
      const sooner = bare === null ? null : whenFor(String(bare[1]), now, timeZone)
      out.push({ phrase, iso, alsoThisWeek: sooner !== null && sooner !== iso ? sooner : null })
    }
  }
  return out
}

/** The prompt line for `datesSaid`, or '' when the message says no date. */
export function datesSaidLine(text: string, now: Date, timeZone: string): string {
  const dates = datesSaid(text, now, timeZone)
  if (dates.length === 0) return ''
  const each = dates.map((d) =>
    d.alsoThisWeek === null
      ? `"${d.phrase}" is ${longDay(d.iso)} (${d.iso})`
      : `"${d.phrase}" is ${longDay(d.iso)} (${d.iso}), or ${longDay(d.alsoThisWeek)} (${d.alsoThisWeek}) if this week's was meant; say which you used`,
  )
  return (
    `Dates in this message, worked out in code on the office calendar (${timeZone}; today is ${longDay(whenFor('today', now, timeZone) ?? now.toISOString().slice(0, 10))}): ` +
    `${each.join('; ')}. Use these dates; do not work out a weekday or a date yourself. ` +
    'Write a date as "Thursday 10 December" or "Thu 10 Dec", never as 12/10 or 10/12. A due date you mention must ' +
    'be the one stored on the item; if it has none, say it has no date.'
  )
}

/*
  A DATE WRITTEN AS NUMBERS AND SLASHES (QA F44, 7 December 2026). "Pay the deposit - due 12/11" meant 11 December to
  the model and reads as 12 November to a reader in the UK; it also escapes every date shape the grounding check reads,
  so an invented due date in that form went through unchecked. Only after a word that introduces a date ("due", "on",
  "by", ...) and with numbers that could be a day and a month, so "24/7" and "1/2 the budget" are left alone.
*/
export function slashDate(body: string): string | null {
  const hit =
    /\b(?:due|on|by|for|until|till|before|from|dated?)\s+(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+)?(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\b/i.exec(
      String(body ?? ''),
    )
  if (hit === null) return null
  const a = Number(hit[1])
  const b = Number(hit[2])
  if (a < 1 || b < 1 || a > 31 || b > 31 || (a > 12 && b > 12)) return null
  return hit[0].trim()
}

/**
 * Every ISO date the grounding names, directly or relatively.
 */
export const datesIn = (grounding: string, now: Date = new Date()): ReadonlySet<string> => {
  const out = new Set<string>()
  const text = String(grounding ?? '')
  for (const re of RELATIVE) {
    for (const hit of text.matchAll(re)) {
      const phrase = hit[0].replace(/^\s*(?:by|before|until|for|from)?\s*the\s+/i, 'on the ')
      const on = whenFor(phrase, now)
      if (on !== null) out.add(on)
    }
  }
  const MONTH = MONTH_WORD
  const absolute = [
    new RegExp(String.raw`\b(?:${MONTH})\.?\s+\d{1,2}(?:st|nd|rd|th)?\b`, 'gi'),
    new RegExp(String.raw`\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:${MONTH})\b`, 'gi'),
    /\b\d{4}-\d{2}-\d{2}\b/g,
  ]
  for (const re of absolute) {
    for (const hit of text.matchAll(re)) {
      const on = isoForMention(hit[0].replace(/\bof\b/i, ' '), now)
      if (on !== null) out.add(on)
    }
  }
  return out
}

/*
  A WEEKDAY THAT CONTRADICTS ITS OWN DATE (ledger R39).

  "Ring the caterers - due 2026-09-28 (Wednesday)": the 28th is a Monday. The
  date came from his list and the weekday from the model's arithmetic, so the
  answer was right about the day he wrote and wrong about the day he would
  act on. A weekday next to a full date is checkable without a model and
  without grounding, because the calendar is not evidence: this only reads a
  weekday that sits DIRECTLY beside a date, in either order, and returns the
  first pair that disagrees.
*/
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const WEEKDAY = '(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|sday|urday|rsday)?'
const dayIndex = (w: string): number =>
  WEEKDAYS.findIndex((d) => d.startsWith(w.toLowerCase().slice(0, 3)))

export function wrongWeekday(body: string, now: Date = new Date()): string | null {
  // The model writes dates with U+2011 and friends; a hyphen is a hyphen.
  const text = String(body ?? '').replace(/[\u2010-\u2015\u2212]/g, '-')
  const pairs: { said: string; iso: string | null; weekday: string }[] = []
  // 2026-09-28 (Wednesday) · 2026-09-28, Wednesday
  for (const m of text.matchAll(
    new RegExp(String.raw`\b(\d{4}-\d{2}-\d{2})\s*[(,–-]?\s*${WEEKDAY}\b`, 'gi'),
  ))
    pairs.push({ said: m[0], iso: isoForMention(String(m[1]), now), weekday: String(m[2]) })
  /*
    Thursday, 2026-12-12 · Tuesday 2026-12-12 (QA F41, 7 December 2026: "next Thursday, 2026-12-12" was a Saturday and
    passed, because only the date-first order was read).
  */
  for (const m of text.matchAll(
    new RegExp(String.raw`\b${WEEKDAY}\b[,(]?\s*(\d{4}-\d{2}-\d{2})\b`, 'gi'),
  ))
    pairs.push({ said: m[0], iso: isoForMention(String(m[2]), now), weekday: String(m[1]) })
  // Wednesday 28 September · Wed, 28 Sep · Wednesday 28th September · Wednesday, September 28
  for (const m of text.matchAll(
    new RegExp(
      String.raw`\b${WEEKDAY}\b,?\s+(?:the\s+)?(?:(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(${MONTH_WORD})|(${MONTH_WORD})\s+(\d{1,2})(?:st|nd|rd|th)?)\b`,
      'gi',
    ),
  )) {
    const mention =
      m[2] !== undefined ? `${String(m[2])} ${String(m[3])}` : `${String(m[5])} ${String(m[4])}`
    pairs.push({ said: m[0], iso: isoForMention(mention, now), weekday: String(m[1]) })
  }
  for (const p of pairs) {
    if (p.iso === null) continue
    const actual = new Date(`${p.iso}T12:00:00Z`).getUTCDay()
    if (dayIndex(p.weekday) !== -1 && dayIndex(p.weekday) !== actual) return p.said.trim()
  }
  return null
}
