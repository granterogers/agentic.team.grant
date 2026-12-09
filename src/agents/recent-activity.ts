/**
 * The team reads its own Activity history when asked what happened (#425 b).
 *
 * "What happened on Riverside this week?" and "what has the team produced lately?" were answered "no record": Activity
 * is derived for the page, and nothing put it in front of the model. `app.activity_read` (1061) is the page's own read
 * model, and nothing in the worker called it. It is called here, only when the question is about recent work, for the
 * job's own office, scoped to the project the question is about (the one it names, else the one the conversation is
 * in, else the whole office), over the last seven days, at the visibility a person sees ('user'), newest twenty.
 *
 * What the read already guarantees, and this file relies on rather than repeats (replica proof
 * scripts/isolated/ux-be/22-the-team-reads-its-own-activity.sql): one office's rows only (every source is filtered by
 * the office passed in), no suite's or fixture's rows (synthetic and fixture jobs, fixture projects and harness jobs are
 * left out), and nothing at all while the ledger is switched off for the office (`enabled: false`), in which case no
 * brief is added and the turn is answered as it was before.
 *
 * Stated as a record, never as an order: what the team did and said at the time, which is not proof that it is still
 * true. Summaries are the read model's own, already redacted and short; they are trimmed again here.
 */
import type { SqlExecutor } from '../db/executor.ts'

export const ACTIVITY_DAYS = 7
export const ACTIVITY_LIMIT = 20

/** A recent span of time, said the way people say it. */
const RECENT =
  /\b(?:this|last|past|previous)\s+(?:week|month|fortnight|few\s+days|couple\s+of\s+days|\d+\s+days)\b|\b(?:today|yesterday|lately|recently|so\s+far)\b|\bsince\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|yesterday|last\s+\w+|the\s+\d+\w*)\b|\bin\s+the\s+(?:last|past)\s+(?:few\s+)?(?:days?|weeks?|\d+\s+days)\b/i

/** Words that can only ask what was done. */
const PAST =
  /\b(?:happened|happening|going\s+on|been\s+(?:doing|up\s+to|working\s+on|busy\s+with)|got\s+done|did|produced|worked\s+on|finished|delivered|achieved|accomplished|completed|changed)\b/i

/** Words that ask what was done, or what is still to do: they count only when nothing says it is the second. */
const WEAK = /\b(?:done|new|progress|recap|activity|updates?)\b/i
const STILL_TO_DO =
  /\b(?:needs?|has|have|ought|got)\s+to\s+(?:be\s+)?(?:done|do|finish|deliver)\b|\b(?:left|still)\s+to\s+(?:do|be\s+done)\b|\bto\s+be\s+done\b|\bdue\b|\bplanned\b|\bscheduled\b|\bcoming\s+up\b/i

/** Asked, not told: a question, or a request to be told. */
const ASKED =
  /\?\s*$|^\s*(?:so\s+|and\s+|ok(?:ay)?,?\s+|hey,?\s+)?(?:what|what's|what’s|whats|who|which|any|anything|has|have|had|did|was|were|how|is\s+there|tell\s+me|give\s+me|show\s+me|summari[sz]e|recap|catch\s+me\s+up|bring\s+me\s+up|walk\s+me\s+through|remind\s+me\s+what)\b/i

/** Asked outright, with no time said: these only ever mean recent work. */
const OUTRIGHT =
  /\bcatch\s+me\s+up\b|\bbring\s+me\s+up\s+to\s+speed\b|\bwhat(?:'s|’s|\s+has|\s+have)\s+(?:been\s+)?(?:happening|going\s+on)\b|\bwhat(?:'s|’s|\s+has)?\s+happened\s+(?:on|with)\b|\bwhat\s+(?:has|have|did)\s+(?:the\s+team|everyone|everybody|you\s+all|you\s+guys|the\s+office)\s+(?:been\s+)?(?:doing|done|up\s+to|produced|worked\s+on|working\s+on|finished|delivered|achieved)\b|\b(?:recent|latest)\s+(?:activity|work|progress)\b|\bactivity\s+(?:history|log|feed)\b/i

/** Not about what was done: what WILL happen, or what happens IF. */
const HYPOTHETICAL =
  /\bwhat\s+(?:happens|will\s+happen|would\s+happen|should\s+happen)\b|\bwhat\s+(?:do|should|would|can)\s+(?:i|we)\s+do\b/i

/** Asked about what the person themself said in the chat: that has its own reader (said-earlier). */
const OWN_WORDS =
  /\b(?:i|we)\s+(?:said|told|asked|mentioned|say|tell)\b|\bwhat\s+did\s+i\b|\b(?:said|told)\s+you\b/i

/**
 * Whether a message asks about the team's recent work. A question (or a request to be told) that says a recent span
 * and asks what was done, or one of a few phrasings that only ever mean that. Never a hypothetical, and never a
 * question about the person's own earlier words.
 */
export function asksAboutRecentWork(text: string): boolean {
  const t = text.trim()
  if (t === '' || HYPOTHETICAL.test(t) || OWN_WORDS.test(t)) return false
  if (OUTRIGHT.test(t)) return true
  if (!ASKED.test(t) || !RECENT.test(t)) return false
  return PAST.test(t) || (WEAK.test(t) && !STILL_TO_DO.test(t))
}

export interface ActivityEvent {
  readonly at: string
  readonly type: string
  readonly status: string | null
  readonly actor_kind: string | null
  readonly actor: string | null
  readonly agent: string | null
  readonly project: string | null
  readonly summary: string | null
}

export interface ActivityRead {
  readonly events: readonly ActivityEvent[]
  /** More matched than were listed. */
  readonly more: boolean
  /** The project the read was narrowed to, by name, or null for the whole office. */
  readonly project: string | null
}

const clip = (s: string, n: number): string => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length <= n ? one : `${one.slice(0, n - 1).trimEnd()}…`
}

/** "Wed 9 Dec, 14:05" in the office's zone. */
const when = (iso: string, timeZone: string): string => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d)
  const get = (k: string): string => parts.find((p) => p.type === k)?.value ?? ''
  return `${get('weekday')} ${get('day')} ${get('month')}, ${get('hour')}:${get('minute')}`
}

const who = (e: ActivityEvent): string => {
  if (e.actor_kind === 'user') return 'You'
  const name = (e.actor ?? '').trim() || (e.agent ?? '').trim()
  return name === '' ? 'The office' : name
}

/** One event as a line: when, where, who, what, and how it ended when that is not plain. */
export function activityLine(e: ActivityEvent, timeZone: string, scoped: boolean): string {
  const where = scoped || e.project === null || e.project === '' ? '' : ` · ${clip(e.project, 60)}`
  const what = clip(e.summary ?? e.type.replace(/[._]/g, ' '), 180)
  const ended =
    e.status === null || ['recorded', 'completed', 'confirmed'].includes(e.status)
      ? ''
      : ` (${e.status})`
  return `- ${when(e.at, timeZone)}${where} · ${who(e)}: ${what}${ended}`
}

/**
 * The brief. Empty when nothing was read (the ledger off, or the read failed), so the caller adds nothing and the turn
 * is answered as before; a read that found nothing says so, because that is a fact about the record.
 */
export function activityBrief(read: ActivityRead | null, timeZone: string): string {
  if (read === null) return ''
  const span = `the last ${String(ACTIVITY_DAYS)} days`
  const scope = read.project === null ? 'across the office' : `on the project "${read.project}"`
  if (read.events.length === 0)
    return `The office's Activity history holds nothing ${scope} in ${span}. That is the record of what the team did; it does not say nothing else exists.`
  const head =
    `What the team has done ${scope} in ${span}, from the office's own Activity history (the same record as the Activity page), newest first, ` +
    `times in ${timeZone}:`
  const tail = read.more
    ? `Only the newest ${String(read.events.length)} are listed; there is more in ${span} that is not shown here.`
    : `That is everything the Activity history holds ${scope} in ${span}.`
  return `${head}\n${read.events.map((e) => activityLine(e, timeZone, read.project !== null)).join('\n')}\n${tail}\nIt records what was done and said at the time; an answer listed here is what the team said then, not proof that it is still true.`
}

const asObject = (raw: unknown): Record<string, unknown> | null => {
  try {
    const v = typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/**
 * Read the office's recent Activity through `app.activity_read`, for the JOB's office, narrowed to one project when
 * one is given. Null on a failed read or a ledger switched off for the office: "not read", never "nothing happened".
 */
export async function readRecentActivity(
  db: SqlExecutor,
  jobId: string,
  project: { readonly id: string; readonly name: string } | null,
  lit: (v: string) => string,
): Promise<ActivityRead | null> {
  try {
    const { rows } = await db.execute(
      `select app.activity_read(
                p_office => app.job_office(${lit(jobId)}::uuid),
                p_project => ${project === null ? 'null' : `${lit(project.id)}::uuid`},
                p_since => app.now_utc() - make_interval(days => ${String(ACTIVITY_DAYS)}),
                p_visibility => 'user',
                p_limit => ${String(ACTIVITY_LIMIT)}) as a`,
    )
    const a = asObject((rows[0] as { a?: unknown } | undefined)?.a)
    if (a === null || a.enabled !== true || !Array.isArray(a.events)) return null
    const events = (a.events as unknown[])
      .map(asObject)
      .filter((e): e is Record<string, unknown> => e !== null && typeof e.at === 'string')
      .map(
        (e): ActivityEvent => ({
          at: String(e.at),
          type: typeof e.type === 'string' ? e.type : 'activity',
          status: typeof e.status === 'string' ? e.status : null,
          actor_kind: typeof e.actor_kind === 'string' ? e.actor_kind : null,
          actor: typeof e.actor === 'string' ? e.actor : null,
          agent: typeof e.agent === 'string' ? e.agent : null,
          project: typeof e.project === 'string' ? e.project : null,
          summary: typeof e.summary === 'string' ? e.summary : null,
        }),
      )
    return {
      events,
      more: a.next !== null && a.next !== undefined,
      project: project?.name ?? null,
    }
  } catch {
    return null
  }
}
