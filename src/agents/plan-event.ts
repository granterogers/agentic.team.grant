/**
 * A plan step that adds ONE event to the office's own calendar (#519, ADR-0094): what the event is, how it is said to
 * him, and the one write.
 *
 * ## The facts are structured, never read out of prose
 *
 * The planner's `calendar.write` step carries an `event` object (`PlanStep.event`): a title, a start and an end as
 * wall-clock times, and the guests' addresses. `goal.ts` keeps only those four fields and their types; `eventFromStep`
 * below is the strict half, and it decides, in code, from those fields alone:
 *
 *   - the zone is the OFFICE's (`officeTimezone`), never the model's: a time with no offset is read in the office zone,
 *     and a time carrying an offset other than the office zone's at that moment is refused rather than converted;
 *   - a wall time the clocks skip is refused (it does not exist), and the seconds are always :00;
 *   - it starts in the future, within the next 365 days, ends after it starts, and lasts at most 12 hours;
 *   - the title is 1 to 200 characters and carries no outside-material marker;
 *   - at most 20 guests, each a bare, plausible address, compared without case and listed once.
 *
 * Anything else ends the step with an Observation saying what is missing, and nothing is written. What passes is a
 * `CalendarEvent`, the exact thing he is asked about, bound into his yes and written.
 *
 * ## Which calendar
 *
 * Only `primary`: the calendar of the Google account the office is connected to. Never `calendar.calendar_id` and
 * never an id from a plan, so neither a setting nor a model can point a plan's event at somebody else's calendar.
 *
 * ## Invitations: none
 *
 * The event is added with `sendUpdates=none`, so the office never emails an invitation to anybody. That is the safer of
 * the two: an invitation is a message to the guests, and a plan step does not send messages. The question says so,
 * and says the honest part too: a guest who uses Google Calendar may still see it appear in their calendar.
 *
 * ## At most once
 *
 * The write is claimed in `job_steps` under the step and the exact content (`claimExternal`) and the event carries the
 * same key as a private property. A run first asks the calendar for that key (a crash after Google accepted it is found
 * there and nothing is written), then claims; a finished claim writes nothing (so an event he deleted is never made
 * again), and a write Google never confirmed leaves the claim open, so the next run is parked for a person rather than
 * writing a second event.
 */
import { withJobScope } from '../credentials/deployment.ts'
import type { SqlExecutor } from '../db/executor.ts'
import { type GoogleAccess, googleAccess } from '../google/auth.ts'
import { findPlanEvent, insertPlanEvent } from '../google/calendar-events.ts'
import { claimExternal, failedCleanly, finishStep, type Paused } from '../jobs/checkpoint.ts'
import type { Claimed } from '../jobs/fence.ts'
import { OUTSIDE_MARK } from '../knowledge/retrieval.ts'
import type { PlanEvent } from './goal.ts'
import { localClock, localIsoDay, offsetMinutes, wallClock } from './office-time.ts'

/** The only calendar a plan step writes to: the connected account's own. */
export const PLAN_CALENDAR = 'primary'

/** The bounds, each refused with its reason rather than trimmed. */
export const EVENT_TITLE_MOST = 200
export const EVENT_MOST_HOURS = 12
export const EVENT_AHEAD_DAYS = 365
export const EVENT_MOST_GUESTS = 20

/** The event a plan step adds, exactly as he is asked about it and as it is written. */
export interface CalendarEvent {
  readonly calendar: typeof PLAN_CALENDAR
  readonly title: string
  /** ISO 8601 with the office zone's offset at that moment, to the minute: 2026-12-15T15:00:00+02:00. */
  readonly start: string
  readonly end: string
  readonly timeZone: string
  /** Lowercased, listed once, sorted, so the same guests in another order are the same event. */
  readonly attendees: readonly string[]
}

/** A bare address, as plausible as can be told without sending to it. No display name, no list, no spaces. */
const ADDRESS =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/

export const isPlausibleAddress = (address: string): boolean =>
  address.length <= 254 &&
  ADDRESS.test(address) &&
  !address.includes('..') &&
  !address.startsWith('.') &&
  !address.split('@')[0]?.endsWith('.')

/**
 * The guests as they are bound and as the destination names them: trimmed, lowercased, once each, sorted. Pure and
 * total, so the destination (#514) and the question always name the same list; an entry that is not a plausible address
 * is kept as it was given, so the destination can never read it as the office's own, and `eventFromStep` refuses it.
 */
export const guestsOf = (attendees: readonly unknown[] | undefined): string[] =>
  [
    ...new Set(
      (attendees ?? []).map((a) => {
        const said = String(a ?? '').trim()
        return isPlausibleAddress(said) ? said.toLowerCase() : said
      }),
    ),
  ].sort()

const TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.0{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/

const pad = (n: number): string => String(Math.abs(n)).padStart(2, '0')

const offsetText = (minutes: number): string =>
  `${minutes < 0 ? '-' : '+'}${pad(Math.trunc(minutes / 60))}:${pad(minutes % 60)}`

/** One of the step's times, read in the office zone, or why it cannot be. */
export const instantOf = (
  said: string,
  which: 'start' | 'end',
  zone: string,
): { readonly at: Date; readonly iso: string } | { readonly why: string } => {
  const m = TIME.exec(said.trim())
  if (m === null) {
    return {
      why:
        said.trim() === ''
          ? `the event has no ${which} time`
          : `the ${which} "${said.slice(0, 40)}" is not a date and time of day (YYYY-MM-DDTHH:MM)`,
    }
  }
  const [y, mo, d, hh, mm, ss] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '00'].map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ]
  const real = new Date(Date.UTC(y, mo - 1, d))
  if (
    mo < 1 ||
    mo > 12 ||
    real.getUTCMonth() !== mo - 1 ||
    real.getUTCDate() !== d ||
    hh > 23 ||
    mm > 59
  ) {
    return { why: `the ${which} "${said.slice(0, 40)}" is not a real date and time` }
  }
  if (ss !== 0) return { why: `the ${which} time is not to the minute` }
  const at = wallClock(y, mo - 1, d, hh, mm, zone)
  const day = `${String(y).padStart(4, '0')}-${pad(mo)}-${pad(d)}`
  const clock = `${pad(hh)}:${pad(mm)}`
  if (localIsoDay(at, zone) !== day || localClock(at, zone) !== clock) {
    return {
      why: `${clock} on ${day} does not exist in ${zone} (the clocks change then), so the ${which} could not be told`,
    }
  }
  const offset = offsetMinutes(at, zone)
  const given = m[7]
  if (given !== undefined) {
    const sign = given === 'Z' ? 1 : given.startsWith('-') ? -1 : 1
    const [gh, gm] = given === 'Z' ? [0, 0] : given.slice(1).split(':').map(Number)
    const minutes = sign * ((gh ?? 0) * 60 + (gm ?? 0))
    if (minutes !== offset) {
      return {
        why: `the ${which} was given in another time zone (${given}); the office keeps ${zone} time (${offsetText(offset)} then), and a time is never converted for you`,
      }
    }
  }
  return { at, iso: `${day}T${clock}:00${offsetText(offset)}` }
}

/**
 * The event a plan step would add, from the step's own structured fields and the office's zone, or why it cannot be.
 * Pure: `now` is passed, so the same fields, zone and moment always give the same answer.
 */
export const eventFromStep = (
  raw: PlanEvent | undefined,
  zone: string,
  now: Date,
): CalendarEvent | { readonly why: string } => {
  if (raw === undefined) {
    return {
      why: 'the plan gave no event (a title, a start and an end), and the office never reads one out of a sentence',
    }
  }
  const title = String(raw.title ?? '')
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim()
  if (title === '') return { why: 'the event has no title' }
  if (title.length > EVENT_TITLE_MOST) {
    return {
      why: `the title is ${String(title.length)} characters, more than the ${String(EVENT_TITLE_MOST)} an event is given`,
    }
  }
  if (title.includes(OUTSIDE_MARK) || raw.title.includes(OUTSIDE_MARK)) {
    return {
      why: 'the title carries words marked as from outside the office, and the office does not put those in your calendar as its own',
    }
  }
  const start = instantOf(raw.start, 'start', zone)
  if ('why' in start) return start
  const end = instantOf(raw.end, 'end', zone)
  if ('why' in end) return end
  const minutes = (end.at.getTime() - start.at.getTime()) / 60_000
  if (minutes <= 0) return { why: 'the event ends before it starts' }
  if (minutes > EVENT_MOST_HOURS * 60) {
    return {
      why: `the event lasts ${durationInWords(minutes)}, longer than the ${String(EVENT_MOST_HOURS)} hours a plan step may book`,
    }
  }
  if (start.at.getTime() <= now.getTime()) return { why: 'the event starts in the past' }
  if (start.at.getTime() > now.getTime() + EVENT_AHEAD_DAYS * 86_400_000) {
    return {
      why: `the event starts more than ${String(EVENT_AHEAD_DAYS)} days from now, which is more likely a wrong year than a plan`,
    }
  }
  if (!Array.isArray(raw.attendees)) return { why: 'the guests are not a list of addresses' }
  const guests = guestsOf(raw.attendees)
  if (guests.length > EVENT_MOST_GUESTS) {
    return {
      why: `the event names ${String(guests.length)} guests, more than the ${String(EVENT_MOST_GUESTS)} a plan step may invite`,
    }
  }
  const odd = guests.find((g) => !isPlausibleAddress(g))
  if (odd !== undefined) {
    return {
      why: `"${odd.slice(0, 60)}" is not an email address, and a guest is only ever named by one`,
    }
  }
  return {
    calendar: PLAN_CALENDAR,
    title,
    start: start.iso,
    end: end.iso,
    timeZone: zone,
    attendees: guests,
  }
}

/** Exactly what a yes to an event is a yes to: every field, and that no invitation is sent. */
export const eventBinds = (event: CalendarEvent): Readonly<Record<string, unknown>> => ({
  calendar: event.calendar,
  title: event.title,
  start: event.start,
  end: event.end,
  zone: event.timeZone,
  attendees: [...event.attendees],
  invitations: 'none',
})

/** "1 hour", "45 minutes", "2 hours 30 minutes". */
export const durationInWords = (minutes: number): string => {
  const h = Math.floor(minutes / 60)
  const m = Math.round(minutes % 60)
  const hours = h === 0 ? '' : `${String(h)} hour${h === 1 ? '' : 's'}`
  const mins = m === 0 ? '' : `${String(m)} minute${m === 1 ? '' : 's'}`
  return [hours, mins].filter((x) => x !== '').join(' ') || '0 minutes'
}

const dayInWords = (at: Date, zone: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(at)

/** How far off the day is, counted in the office's own days. */
const howSoon = (at: Date, now: Date, zone: string): string => {
  const days = Math.round(
    (Date.parse(`${localIsoDay(at, zone)}T00:00:00Z`) -
      Date.parse(`${localIsoDay(now, zone)}T00:00:00Z`)) /
      86_400_000,
  )
  return days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${String(days)} days`
}

/**
 * When, in words, in the office's zone: "Tuesday 15 December 2026, 15:00 to 16:00, Europe/Athens time (1 hour, in 5
 * days)". The weekday, the year and how soon are all said, because a wrong week or year is the mistake easiest to miss.
 */
export const whenInWords = (event: CalendarEvent, now: Date): string => {
  const start = new Date(event.start)
  const end = new Date(event.end)
  const zone = event.timeZone
  const sameDay = localIsoDay(start, zone) === localIsoDay(end, zone)
  const span = sameDay
    ? `${dayInWords(start, zone)}, ${localClock(start, zone)} to ${localClock(end, zone)}`
    : `${dayInWords(start, zone)}, ${localClock(start, zone)} to ${dayInWords(end, zone)}, ${localClock(end, zone)}`
  const minutes = (end.getTime() - start.getTime()) / 60_000
  return `${span}, ${zone} time (${durationInWords(minutes)}, ${howSoon(start, now, zone)})`
}

/** The answers an event is offered with: the yes first (`app.action_answer` reads the first option as yes). */
export const CALENDAR_OPTIONS = ['Yes, add it to my calendar', 'No, leave it'] as const

/** Why an event always waits, whatever the dial or a standing yes says. */
export const CALENDAR_WAITS =
  'An event goes into your own calendar and its guests can see it, so it always waits for your yes to exactly this event: its title, its time, its length and every guest.'

/** What the question says about invitations. */
export const CALENDAR_NO_INVITES =
  'No invitation email is sent to anybody: the office adds guests without one. A guest who uses Google Calendar may still see it appear in their calendar, with its title, its time and the other guests.'

/** How a plan's event can be undone, said before he answers. */
export const CALENDAR_UNDO =
  'It is a new event: nothing already in your calendar is changed. To undo it, delete it in Google Calendar (if it has guests, choose not to notify them); the office never changes or deletes an event.'

/** What he is shown, word for word. */
export const eventShown = (event: CalendarEvent, now: Date): string =>
  'This is exactly the event that will be added to your own Google Calendar (the main calendar of the Google ' +
  `account the office is connected to):\n\nTitle: ${event.title}\nWhen: ${whenInWords(event, now)}\nGuests: ${
    event.attendees.length === 0 ? 'nobody but you' : event.attendees.join(', ')
  }\n\n${event.attendees.length === 0 ? 'Nobody else is invited, and nothing is sent.' : CALENDAR_NO_INVITES}\n\n${CALENDAR_UNDO}`

/** The question, short: it becomes the to-do title "Say yes or no: …". */
export const eventAsked = (event: CalendarEvent): string => {
  const start = new Date(event.start)
  const day = new Intl.DateTimeFormat('en-GB', {
    timeZone: event.timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(start)
  const guests =
    event.attendees.length === 0
      ? ''
      : ` with ${event.attendees.length === 1 ? 'one guest' : `${String(event.attendees.length)} guests`}`
  return `add “${event.title.slice(0, 80)}” on ${day} at ${localClock(start, event.timeZone)} to your Google Calendar${guests}`
}

export interface PlanEventWrite {
  readonly jobId: string
  readonly held?: Claimed
  readonly event: CalendarEvent
  /** The job, the step and the exact content: the claim's name and the event's private tag. */
  readonly key: string
  readonly fetchImpl?: typeof fetch
}

export type PlanEventResult =
  | { readonly ok: true; readonly eventId: string | null; readonly existed: boolean }
  | { readonly ok: false; readonly note: string }
  | { readonly ok: 'paused'; readonly pause: Paused }

/** A Google answer that may or may not have created the event: the connection dropped, or Google failed mid-way. */
const AMBIGUOUS = new Set(['network', 'transient'])

/** Add the approved event to the office's own calendar, once. */
export const writePlanEvent = async (
  db: SqlExecutor,
  write: PlanEventWrite,
): Promise<PlanEventResult> => {
  const on = await db
    .execute(
      `select coalesce((select value::text::boolean from public.system_config where key = 'calendar.enabled'), false) as on`,
    )
    .then(({ rows }) => (rows[0] as { on?: unknown } | undefined)?.on === true)
    .catch(() => false)
  if (!on) {
    return { ok: false, note: 'the calendar is switched off in Settings, so nothing was added' }
  }
  const fetchImpl = write.fetchImpl ?? fetch
  // On the claimed job's authority: the Google connection its office holds, never the deployment acting for itself.
  const access = await withJobScope(write.jobId, () => googleAccess(db, fetchImpl)).catch(
    () => null,
  )
  if (access === null) {
    return { ok: false, note: 'the Google connection could not be read, so nothing was added' }
  }
  if (!access.ok) return { ok: false, note: `Google is not connected (${access.reason})` }
  const granted = access as GoogleAccess
  if (
    !granted.scopes.some((s) => s.includes('auth/calendar.events') || s.endsWith('auth/calendar'))
  ) {
    return {
      ok: false,
      note: 'the Google connection was not given permission to add calendar events: reconnect Google in Settings and leave that box ticked',
    }
  }
  const token = granted.accessToken
  // A run that crashed after Google took the event finds it here, by its own tag, and writes nothing.
  const found = await findPlanEvent(token, PLAN_CALENDAR, write.key, { fetchImpl })
  if (!found.ok) {
    return { ok: false, note: `the calendar could not be checked first, so nothing was added` }
  }
  if (found.externalId !== null) return { ok: true, eventId: found.externalId, existed: true }

  const { name, gate, claimedOn } = await claimExternal(
    db,
    write.jobId,
    write.key,
    'perform.calendar.write@1',
    write.jobId,
    write.held,
  )
  if (gate.kind === 'skip') {
    // Made before, and not in the calendar now: he deleted it. It is not made again.
    const outcome = gate.outcome as { event?: unknown }
    return {
      ok: true,
      eventId: typeof outcome.event === 'string' ? outcome.event : null,
      existed: true,
    }
  }
  if (gate.kind === 'paused') return { ok: 'paused', pause: gate.pause }
  const made = await insertPlanEvent(token, PLAN_CALENDAR, write.event, write.key, { fetchImpl })
  if (!made.ok) {
    if (AMBIGUOUS.has(made.kind)) {
      // It may be in the calendar. The claim stays open, so no run adds a second one; the next run looks for it.
      return {
        ok: false,
        note: 'Google did not say whether the event was added. It will not be added again; the office looks for it by its tag next time, or a person checks the calendar',
      }
    }
    await failedCleanly(db, claimedOn, name, `${made.kind}: ${made.message}`)
    return { ok: false, note: `Google did not take it (${made.message.slice(0, 160)})` }
  }
  await finishStep(db, claimedOn, name, { event: made.externalId }, made.externalId)
  return { ok: true, eventId: made.externalId, existed: false }
}
