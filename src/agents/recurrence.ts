/**
 * "Every Monday", "every day", "weekly": the repeats this office can keep.
 *
 * Deep systems audit, 6 October 2026 (R3). `personalTaskRequest` did not read a
 * repeat at all, so "remind me to ring the venue every Monday" became a
 * one-off titled "Ring the venue every" and the recurrence was dropped without
 * a word. The writer has stored a repeat since 0482 (`tasks.repeat_every`, an
 * interval, and a trigger that makes the next occurrence when one is ticked
 * off); only the reader was missing.
 *
 * ## A small language, and an honest refusal
 *
 * What a repeat can be here is a whole number of days: `repeat_every` is an
 * interval and the next occurrence is made by adding it on the office's wall
 * clock. So the readable patterns are exactly the ones that ARE that:
 *
 *   every day · daily · every morning/afternoon/evening   -> 1 day
 *   every <weekday> · every week · weekly                 -> 7 days
 *   every other day/week/<weekday> · fortnightly          -> 2 / 14 days
 *   every N days / weeks                                  -> N or 7N days
 *
 * Everything else that LOOKS like a repeat (every month, every weekday, every
 * first Monday, hourly, annually, "every 3 months") is returned as
 * `unsupported` with the words it came from, and the caller says so in its
 * reply. A repeat the product cannot keep must be refused out loud: the cheap
 * outcome is a one-off reminder he is told is a one-off, the expensive one is
 * the thing this file replaces, a recurrence dropped in silence.
 *
 * `every` followed by something that is not a unit of time ("every receipt",
 * "check every invoice") is not a repeat and reads as `null`.
 */

export interface Recurrence {
  /** A Postgres interval literal: '1 day', '7 days', '14 days'. */
  readonly every: string
  readonly days: number
  /** 0 = Sunday .. 6 = Saturday, when the sentence named a day of the week. */
  readonly weekday: number | null
  /** 1..28, when the repeat is a day of each month ("every first of the month"); `every` is then '1 month'. */
  readonly monthDay?: number | null
  /** The words that said it, so a title can lose them and a reply can quote them. */
  readonly phrase: string
  /** How to say it back: "every Monday", "every day", "every 2 weeks". */
  readonly label: string
}

export interface UnsupportedRecurrence {
  readonly unsupported: string
}

const WEEKDAY_INDEX: Readonly<Record<string, number>> = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thu: 4,
  thur: 4,
  thurs: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
}
const WEEKDAY_NAME = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const

const WEEKDAY_WORDS =
  'sunday|sun|monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat'

const COUNT: Readonly<Record<string, number>> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twelve: 12,
}

/*
  "every" or "each", an optional multiplier (other / alternate / a number /
  an ordinal), then a unit. The units are listed longest first with a word
  boundary at both ends, so "mon" cannot match the opening of "month".
*/
const EVERY = new RegExp(
  String.raw`\b(?:every|each)\s+(?:(other|alternate|first|second|third|fourth|fifth|last)\s+|(\d{1,3}|${Object.keys(COUNT).join('|')})\s+)?` +
    String.raw`(weekdays?|weekends?|days?|weeks?|fortnights?|months?|years?|hours?|minutes?|mornings?|afternoons?|evenings?|(?:${WEEKDAY_WORDS})s?)\b`,
  'i',
)
const ADVERB = /\b(daily|weekly|fortnightly|biweekly|bi-weekly|monthly|yearly|annually|hourly)\b/gi

/*
  "Weekly" is a repeat as an ADVERB ("remind me weekly to...", "review this
  weekly.") and a description as an ADJECTIVE ("send the weekly update"). The
  adjective is followed by a noun and the adverb is not, so the adverb is the
  one at the end of a clause, in front of a preposition or conjunction, or
  straight after "remind me". A noun-modifier read as a repeat would turn a
  one-off into a standing reminder, which is worse than missing a repeat.
*/
const ADVERB_AFTER = /^\s*(?:$|[,.!?;:]|(?:to|on|at|and|so|for|before|after|starting)\b)/i
const ADVERB_BEFORE = /\b(?:remind|nudge|ping|prompt)\s+me\s+$/i

const NAMED_DAY = new RegExp(String.raw`\b(?:on\s+)?(${WEEKDAY_WORDS})s?\b`, 'i')

const weekdayFrom = (said: string): number | null => {
  const hit = NAMED_DAY.exec(said)
  return hit === null ? null : (WEEKDAY_INDEX[String(hit[1]).toLowerCase()] ?? null)
}

const build = (
  days: number,
  weekday: number | null,
  phrase: string,
  label: string,
): Recurrence => ({
  every: `${String(days)} ${days === 1 ? 'day' : 'days'}`,
  days,
  weekday,
  phrase,
  // "weekly ... on Friday" is said back as what it is: every Friday.
  label: days === 7 && weekday !== null ? `every ${WEEKDAY_NAME[weekday]}` : label,
})

/*
  A DAY OF EACH MONTH (QA of 7 December 2026, R75). "Send the progress summary every first of the month" matched
  nothing here ("every first" is followed by "of", not a unit), so the whole sentence became a one-off's title and the
  repeat was dropped in silence. `repeat_every` is an interval and Postgres adds '1 month' to a date on the calendar,
  so a day of the month IS a repeat this office can keep, as long as every month has that day: the 1st to the 28th.
  The 29th to the 31st would slide to the 28th after February and stay there, so those are refused out loud.
  A plain "every month" or "monthly" names no day and stays refused (it would have to invent one).
*/
const ORDINAL_WORD: Readonly<Record<string, number>> = {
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
  fifteenth: 15,
  twentieth: 20,
}
const DAY_OF_MONTH = String.raw`(\d{1,2}(?:st|nd|rd|th)|${Object.keys(ORDINAL_WORD).join('|')})`
const MONTH_DAY = [
  // "every first of the month", "each 15th of the month", "on every 1st day of each month"
  new RegExp(
    String.raw`\b(?:on\s+)?(?:every|each)\s+${DAY_OF_MONTH}\s+(?:day\s+)?of\s+(?:the|each|every)\s+month\b`,
    'i',
  ),
  // "on the first of every month", "the 15th of each month"
  new RegExp(
    String.raw`\b(?:on\s+)?the\s+${DAY_OF_MONTH}\s+(?:day\s+)?of\s+(?:every|each)\s+month\b`,
    'i',
  ),
  // "every month on the 1st", "monthly on the fifteenth"
  new RegExp(String.raw`\b(?:every|each)\s+month\s+on\s+the\s+${DAY_OF_MONTH}\b`, 'i'),
  new RegExp(String.raw`\bmonthly\s+on\s+the\s+${DAY_OF_MONTH}\b`, 'i'),
]
const ordinalSuffix = (n: number): string =>
  n % 10 === 1 && n !== 11
    ? 'st'
    : n % 10 === 2 && n !== 12
      ? 'nd'
      : n % 10 === 3 && n !== 13
        ? 'rd'
        : 'th'

const monthDayOf = (said: string): Recurrence | UnsupportedRecurrence | null => {
  for (const re of MONTH_DAY) {
    const hit = re.exec(said)
    if (hit === null) continue
    const raw = String(hit[1]).toLowerCase()
    const day = ORDINAL_WORD[raw] ?? Number.parseInt(raw, 10)
    const phrase = hit[0]
    if (!Number.isInteger(day) || day < 1 || day > 28) return { unsupported: phrase }
    return {
      every: '1 month',
      days: 30,
      weekday: null,
      monthDay: day,
      phrase,
      label: `every month on the ${String(day)}${ordinalSuffix(day)}`,
    }
  }
  return null
}

/**
 * The repeat a sentence asks for: a `Recurrence`, an `unsupported` (it asks for
 * one this office cannot keep, and says which), or null (it asks for none).
 */
export function recurrenceOf(text: string): Recurrence | UnsupportedRecurrence | null {
  const said = String(text ?? '')
  const monthly = monthDayOf(said)
  if (monthly !== null) return monthly
  const every = EVERY.exec(said)
  if (every !== null) {
    const phrase = every[0]
    const modifier = (every[1] ?? '').toLowerCase()
    const countRaw = (every[2] ?? '').toLowerCase()
    const unit = String(every[3]).toLowerCase().replace(/s$/, '')
    // "every first Monday", "every last Friday": a place in a month, not an interval.
    if (modifier !== '' && modifier !== 'other' && modifier !== 'alternate') {
      return { unsupported: phrase }
    }
    const count = countRaw === '' ? 1 : (COUNT[countRaw] ?? Number(countRaw))
    const times = modifier === 'other' || modifier === 'alternate' ? 2 : count
    if (!Number.isInteger(times) || times < 1 || times > 60) return { unsupported: phrase }
    if (unit in WEEKDAY_INDEX) {
      // "every 2 Mondays" says nothing a person means; only a bare or "other" weekday is a repeat.
      if (countRaw !== '') return { unsupported: phrase }
      const wd = WEEKDAY_INDEX[unit] ?? 0
      return build(7 * times, wd, phrase, `every ${times === 1 ? '' : 'other '}${WEEKDAY_NAME[wd]}`)
    }
    if (unit === 'day') {
      return build(times, null, phrase, times === 1 ? 'every day' : `every ${String(times)} days`)
    }
    if (unit === 'week') {
      return build(
        7 * times,
        weekdayFrom(said),
        phrase,
        times === 1 ? 'every week' : `every ${String(times)} weeks`,
      )
    }
    if (unit === 'fortnight') {
      return build(14 * times, weekdayFrom(said), phrase, 'every fortnight')
    }
    if (unit === 'morning' || unit === 'afternoon' || unit === 'evening') {
      if (modifier !== '' || countRaw !== '') return { unsupported: phrase }
      return build(1, null, phrase, `every ${unit}`)
    }
    // month, year, weekday, weekend, hour, minute
    return { unsupported: phrase }
  }
  const adverb = [...said.matchAll(ADVERB)].find(
    (m) =>
      ADVERB_AFTER.test(said.slice((m.index ?? 0) + m[0].length)) ||
      ADVERB_BEFORE.test(said.slice(0, m.index ?? 0)),
  )
  if (adverb !== undefined) {
    const phrase = adverb[0]
    const word = phrase.toLowerCase()
    if (word === 'daily') return build(1, null, phrase, 'every day')
    if (word === 'weekly') return build(7, weekdayFrom(said), phrase, 'every week')
    if (word === 'fortnightly') return build(14, weekdayFrom(said), phrase, 'every fortnight')
    // monthly, yearly, annually, hourly, and "biweekly", which means twice a week as often as every two.
    return { unsupported: phrase }
  }
  return null
}

/** The text with the repeat's own words taken out (and the "on" that led into a weekday). */
export const withoutTheRepeat = (text: string, rec: Recurrence): string =>
  text.replace(rec.phrase, ' ').replace(/\s{2,}/g, ' ')
