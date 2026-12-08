/**
 * What work is IN a project, as canonical state a model can read (#408).
 *
 * The office retrieved a project's documents and the person's own to-do list and read a project's tasks from nowhere,
 * so "what is overdue on the trip" was answered, truthfully, with "I don't see any". The reader is
 * `app.project_work_brief` (0869): one office, one project, bounded, most pressing first.
 *
 * Which projects, and why only those:
 *   - the project the turn is filed under, when it is a real one (the reserved catch-all holds conversations, not
 *     work, so it contributes nothing and is never searched as though it did);
 *   - a project the question NAMES, by name or alias, which is the clearest sign the question is about it. A person
 *     asking from a different project about "the Japan trip" has said which one they mean;
 *   - never the rest. A project that is not asked about is not put in front of a model, so a Wellness question is not
 *     answered from the Finance project's tasks.
 *
 * Stated as a FACT and never as an order (CLAUDE.md, `projectSpine`): a block with "do not invent" in it is one a
 * model over-obeys. The block is either accurate or says the project holds no tasks, and both are facts.
 */
import { executeAll, type SqlExecutor, type SqlResult } from '../db/executor.ts'

/** Most projects whose work one turn may carry. The asking project plus one named elsewhere is a conversation; more is a dump. */
export const MAX_PROJECTS_OF_WORK = 2

export interface WorkTask {
  readonly title: string
  readonly state: string
  readonly due_on: string | null
  readonly starts_on: string | null
  readonly late: boolean
  readonly who: string | null
  readonly milestone: boolean
  readonly under: string | null
  readonly labels: readonly string[] | null
  readonly blocked_on: string | null
  readonly note: string | null
}

export interface WorkBrief {
  readonly project_id: string
  readonly name: string
  readonly today: string
  readonly counts: {
    readonly open: number
    readonly done: number
    readonly overdue: number
    readonly blocked: number
    readonly total: number
  }
  readonly shown: number
  readonly tasks: readonly WorkTask[]
  /** True for the project this conversation is filed under, so "this project" has a referent in front of the model. */
  readonly here?: boolean
  /**
   * What else the project holds (A20): its document count with the most recent titles, and the permanent team. Read by
   * app.project_context_brief (1101). Absent when that read failed, which is "not read", never "none".
   */
  readonly context?: ProjectContext
}

export interface ProjectEvent {
  readonly title: string
  /** The local calendar day in the office's zone, ISO. */
  readonly day: string
  /** The local start, HH:MM, or null for an all-day event. */
  readonly time: string | null
  readonly all_day: boolean
  readonly location: string | null
}

export interface ProjectContact {
  readonly name: string
  readonly role: string | null
  readonly org: string | null
  readonly email: string | null
  readonly phone: string | null
}

export interface ProjectContext {
  readonly documents: { readonly total: number; readonly titles: readonly string[] }
  readonly team: readonly { readonly name: string; readonly role: string }[]
  /** The Schedule module, from yesterday on (1151, QA F66). Absent from an older read, which is "not read". */
  readonly events?: { readonly total: number; readonly items: readonly ProjectEvent[] }
  /** The Contacts module, with email and phone as stored (1151, QA F33). Absent from an older read. */
  readonly contacts?: { readonly total: number; readonly items: readonly ProjectContact[] }
}

/*
  Each task's state in the words of the Card Table's columns (QA F52, 7 December 2026): asked which episode tasks were
  "in progress", the team said their status "isn't stored in the data I can see", while the board showed the column. A
  task with no state word read as having no status, so every state is now named, and named as the board names it.
*/
const COLUMN: Readonly<Record<string, string>> = {
  todo: 'not started',
  doing: 'in progress',
  blocked: 'stuck',
  done: 'done',
}

const sentence = (t: WorkTask): string => {
  const bits: string[] = []
  if (t.state === 'blocked')
    bits.push(t.blocked_on !== null && t.blocked_on !== '' ? `stuck: ${t.blocked_on}` : 'stuck')
  else if (COLUMN[t.state] !== undefined) bits.push(String(COLUMN[t.state]))
  if (t.starts_on !== null && t.due_on !== null && t.starts_on !== t.due_on)
    bits.push(`${t.starts_on} to ${t.due_on}`)
  else if (t.due_on !== null) bits.push(`due ${t.due_on}${t.late ? ' (late)' : ''}`)
  if (t.who !== null && t.who !== '') bits.push(`with ${t.who}`)
  if (t.under !== null && t.under !== '') bits.push(`under "${t.under}"`)
  if (t.labels !== null && t.labels.length > 0) bits.push(`[${t.labels.join(', ')}]`)
  return `- ${t.milestone ? 'Milestone: ' : ''}${t.title}${bits.length === 0 ? '' : ` (${bits.join('; ')})`}${
    t.note === null ? '' : ` - ${t.note}`
  }`
}

/** The documents line: a count, and the most recent titles so a question about a named document has something to match. */
const documentsLine = (b: WorkBrief): string => {
  const d = b.context?.documents
  if (d === undefined) return ''
  if (d.total === 0) return `The project "${b.name}" holds no documents.`
  const titles =
    d.titles.length === 0 ? '' : ` Most recent: ${d.titles.map((t) => `"${t}"`).join('; ')}.`
  return `The project "${b.name}" holds ${String(d.total)} document${d.total === 1 ? '' : 's'}.${titles}`
}

/** "Tue 15 Dec 14:00 Record ep 4 (Studio B)": one schedule entry, its day in words (F44). */
const eventSentence = (e: ProjectEvent): string => {
  const at = new Date(`${e.day}T12:00:00Z`)
  const day = Number.isNaN(at.getTime())
    ? e.day
    : at.toLocaleDateString('en-GB', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      })
  return `- ${day}${e.all_day || e.time === null ? ' (all day)' : ` ${e.time}`}: ${e.title}${
    e.location === null ? '' : ` (${e.location})`
  }`
}

/** The Schedule module (F66): what is on it from yesterday on, or that it is empty. Nothing when it was not read. */
const scheduleLine = (b: WorkBrief): string => {
  const ev = b.context?.events
  if (ev === undefined) return ''
  if (ev.total === 0) return `The Schedule of "${b.name}" holds no events from yesterday onwards.`
  const more =
    ev.total > ev.items.length
      ? ` The first ${String(ev.items.length)} are listed; ${String(ev.total - ev.items.length)} more follow.`
      : ''
  return `The Schedule of "${b.name}" (events from yesterday onwards, office time; ${String(ev.total)} in all):${more}\n${ev.items
    .map(eventSentence)
    .join('\n')}`
}

/** The Contacts module (F33): each contact with email and phone as stored, and "none stored" said only of an empty field. */
const contactsLine = (b: WorkBrief): string => {
  const cs = b.context?.contacts
  if (cs === undefined) return ''
  if (cs.total === 0) return `The project "${b.name}" holds no contacts.`
  const one = (c: ProjectContact): string => {
    const who = [c.role, c.org].filter((x) => x !== null && x !== '').join(', ')
    return `- ${c.name}${who === '' ? '' : ` (${who})`}: email ${c.email ?? 'none stored'}; phone ${c.phone ?? 'none stored'}`
  }
  const more =
    cs.total > cs.items.length ? ` ${String(cs.total - cs.items.length)} more are not listed.` : ''
  return `Contacts on the project "${b.name}" (${String(cs.total)}), as stored on their cards:${more}\n${cs.items.map(one).join('\n')}`
}

/** The team, once: each permanent role and the person in it, so "who handles finance" has an answer in front of the model. */
const teamLine = (c: ProjectContext): string =>
  c.team.length === 0
    ? 'No team roles are recorded.'
    : `The team, and who holds each role: ${c.team.map((m) => `${m.name} (${m.role})`).join('; ')}.`

/** One project's work as a prompt fragment. Empty for nothing, so the caller can tell a project with no tasks from no read. */
export function projectWorkSpine(briefs: readonly WorkBrief[]): string {
  if (briefs.length === 0) return ''
  /*
    "This project" has ONE referent (QA round of 2 December 2026, B8-48/B8-50): the conversation is in a project, and a
    project named earlier in it that is not listed here does not exist. Said first, before any project's work.
  */
  const here = briefs.find((b) => b.here === true)
  const anchor =
    here === undefined
      ? ''
      : `This conversation is in the project "${here.name}". "This project", "the project" and "the team" mean "${here.name}" and its team, whatever other names came up earlier in the conversation. A project named earlier that is not listed below does not exist: never answer about it as if it did.\n\n`
  return `${anchor}${briefs
    .map((b) => {
      const c = b.counts
      const head =
        c.total === 0
          ? `The project "${b.name}"${b.here === true ? ' (the project this conversation is about)' : ''} holds no tasks.`
          : `Tasks on the project "${b.name}"${b.here === true ? ' (the project this conversation is about)' : ''} (today is ${b.today}): ${String(c.open)} open, ${String(c.done)} done` +
            `${c.overdue > 0 ? `, ${String(c.overdue)} overdue` : ''}${c.blocked > 0 ? `, ${String(c.blocked)} blocked` : ''}.` +
            (b.shown < c.total
              ? ` The ${String(b.shown)} most pressing are listed; the other ${String(c.total - b.shown)} are not shown here.`
              : ' All of them are listed.')
      const tasks =
        c.total === 0
          ? head
          : `${head} Each task's status is its column on the Card Table: not started, in progress, stuck or done.\n${b.tasks.map(sentence).join('\n')}`
      if (b.context === undefined) return tasks
      return [
        tasks,
        documentsLine(b),
        scheduleLine(b),
        contactsLine(b),
        ...(b.here === true ? [teamLine(b.context)] : []),
      ]
        .filter((s) => s !== '')
        .join('\n')
    })
    .join(
      '\n\n',
    )}\n\nOnly the project${briefs.length === 1 ? '' : 's'} above ${briefs.length === 1 ? 'was' : 'were'} read on this turn (QA F51). What any other project holds was not read, so it is not known here: whether it has open tasks, documents or dates is unknown, not none.`
}

interface Named {
  readonly project_id: string
  readonly name: string
}

/**
 * The work of the projects this turn is about, read for the job's own office.
 *
 * `[]` on any failure, and the caller treats that as "not read", never as "empty": a failed read must not become the
 * claim that a project has no tasks (the list that could not be read is not the list that is empty).
 */
export async function readProjectWork(
  db: SqlExecutor,
  jobId: string,
  projectId: string | null,
  question: string,
  lit: (v: string) => string,
): Promise<readonly WorkBrief[]> {
  try {
    const office = `app.job_office(${lit(jobId)}::uuid)`
    const asking = projectId === null ? 'null' : `${lit(projectId)}::uuid`
    /*
      The two lookups need only the question and the project, so they are sent together (cowork round, 2 December). Any failure
      here fails the read, as it did when they ran one after another.
    */
    const unnamedSql = `select app.unnamed_project(${office})::text as p`
    const namedSql = `select project_id::text as project_id, name from app.projects_named_in(${office}, ${lit(question)}, ${asking})`
    const [reservedRows, namedRows] = await executeAll(db, [unnamedSql, namedSql])
    const reserved = reservedRows?.rows[0] as { p?: string } | undefined
    const own = projectId !== null && projectId !== reserved?.p ? [projectId] : []
    const named = (namedRows?.rows ?? []) as unknown as Named[]
    const ids = [
      ...own,
      ...named.map((n) => n.project_id).filter((id) => id !== projectId && id !== reserved?.p),
    ].slice(0, MAX_PROJECTS_OF_WORK)
    if (ids.length === 0) return []
    /*
      Every brief in one request. A failed brief fails the read, as before. The contexts follow in their own request: a failed
      context leaves that project's `context` absent (below), so it is read apart from the briefs.
    */
    const briefSqls = ids.map(
      (id) =>
        `select app.project_work_brief(${office}, ${lit(id)}::uuid, 40, app.harness_job(${lit(jobId)}::uuid)) as b`,
    )
    const briefResults = await executeAll(db, briefSqls)
    let contextResults: SqlResult[] | null = null
    try {
      contextResults = await executeAll(
        db,
        ids.map((id) => `select app.project_context_brief(${office}, ${lit(id)}::uuid) as c`),
      )
    } catch {
      contextResults = null
    }
    const out: WorkBrief[] = []
    ids.forEach((id, i) => {
      const raw = (briefResults[i]?.rows[0] as { b?: unknown } | undefined)?.b
      if (raw === null || raw === undefined) return
      const brief = (typeof raw === 'string' ? JSON.parse(raw) : raw) as WorkBrief
      /*
        The documents and the team (A20). A failed read leaves `context` absent, which the prompt says is "not read"
        rather than "none": a read that failed is not the claim that a project holds no documents.
      */
      let context: ProjectContext | undefined
      try {
        const cr = (contextResults?.[i]?.rows[0] as { c?: unknown } | undefined)?.c
        if (cr !== null && cr !== undefined)
          context = (typeof cr === 'string' ? JSON.parse(cr) : cr) as ProjectContext
      } catch {
        context = undefined
      }
      out.push({ ...brief, here: id === projectId, ...(context === undefined ? {} : { context }) })
    })
    return out
  } catch {
    return []
  }
}

/**
 * The reply says there is no record of this project (0.116.1). A Cowork test of 24 November 2026 asked for a status of the Legacy
 * Coaching Course, which holds 46 documents, and was told "I have no record of this project". The reply is checked against what
 * the project's own read holds, and when that read has documents or tasks the claim is replaced by what the read shows.
 */
export const claimsNoRecord = (reply: string): boolean =>
  /\b(?:no|any)\s+record\s+of\s+(?:this|the|that)\s+project\b|\bcan(?:'|’)?t\s+(?:locate|find)\s+any\s+(?:documents|tasks)\b|\bno\s+record\s+of\s+(?:this|the|that)\b|\bno\s+record\s+of\s+any\s+(?:tasks?|items?|documents?)\b|\bI\s+have\s+no\s+record\s+of\s+any\b/i.test(
    reply,
  )

/*
  "Nobody is on it", said of a project whose Team page lists people (cowork round, 1 December: the team said nobody was on Legacy
  Coaching Course while the page listed eight). Checked against the team the brief holds, and replaced with that team.
*/
export const claimsNobodyOnTeam = (reply: string): boolean =>
  /\bnobody\s+is\s+(?:on|assigned\s+to|working\s+on)\s+(?:it|this|the\s+team|this\s+project|the\s+project)\b|\bno\s+one\s+is\s+(?:on|assigned\s+to|working\s+on)\s+(?:it|this|the\s+project)\b|\bno\s+(?:team\s+members|people|roles)\s+(?:(?:are|is|have\s+been)\s+)?(?:recorded|listed|on)\b/i.test(
    reply,
  ) ||
  /*
    QA round of 2 December 2026, B8-48: "I have no record of who's on the QA 7 Ghost team or their roles", with eight
    people on the Team page.
  */
  /\bno\s+record\s+of\s+(?:who(?:'|’)?s?\s+(?:is\s+)?(?:on|in)\b|the\s+team\b|(?:the\s+)?team\s+members\b|(?:their\s+|the\s+)?roles\b)|\b(?:don(?:'|’)?t|do\s+not)\s+(?:have\s+(?:a\s+)?record\s+of|know)\s+who(?:'|’)?s?\s+(?:is\s+)?on\s+(?:the|this)\b/i.test(
    reply,
  )

/*
  "Who handles finance?" answered "I have no record of who handles finance" while the team the model was shown holds the
  Finance & Data Director (QA round of 2 December 2026, B8-49). The duty is read from the reply, the person from the team.
*/
const NO_ROLE_HOLDER =
  /\b(?:no\s+record\s+of|(?:don(?:'|’)?t|do\s+not)\s+(?:know|have\s+a\s+record\s+of))\s+who\s+(?:handles|does|runs|looks\s+after|manages|leads|owns|covers|is\s+(?:responsible\s+for|in\s+charge\s+of))\s+(?:the\s+)?([a-z][a-z&-]+)/i

/** The person on the project's team whose role names the duty the reply said nobody holds, as one sentence; else null. */
export function roleHolderLine(reply: string, brief: WorkBrief): string | null {
  const duty = NO_ROLE_HOLDER.exec(reply)?.[1]?.toLowerCase()
  if (duty === undefined || duty.length < 3) return null
  const stem = duty.replace(/(?:ing|s)$/, '')
  const holders = (brief.context?.team ?? []).filter((m) => m.role.toLowerCase().includes(stem))
  if (holders.length === 0) return null
  const who = holders.map((m) => `${m.name} (${m.role})`).join(' and ')
  return `${who} ${holders.length === 1 ? 'handles' : 'handle'} ${duty} on ${brief.name}'s team.`
}

// No-break, figure and narrow no-break spaces (a model writes "QA 7 Ghost" with them), named by code point so no
// invisible character sits inside a pattern.
const SPACE_LIKE = new RegExp(`[${String.fromCharCode(0xa0, 0x2007, 0x202f)}]`, 'g')
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The reply answered about a project the conversation named earlier instead of the one it is in (QA round of
 * 2 December 2026, B8-48 and B8-50). B10-65 asked to create a project called "QA 7 Ghost"; nothing was created, and the
 * next questions about "this project", asked in QA throwaway 7, were answered about "the QA 7 Ghost team" and "0
 * documents in the QA 7 Ghost project".
 *
 * A name is replaced by the current project's only when all of these hold: the reply calls it a project or a team, it is
 * not the current project, it is not a project this turn read, he did not name it in THIS message, and it was said
 * earlier in the conversation (so it is the conversation's word leaking forward, never an invention of the check).
 * Returns the reply with the name corrected, or null when there is nothing to correct.
 */
export function answerAboutAnotherProject(
  reply: string,
  here: string,
  asked: string,
  earlier: string,
  readNames: readonly string[] = [],
): string | null {
  const text = reply.replace(SPACE_LIKE, ' ')
  const lower = (s: string): string =>
    s.replace(SPACE_LIKE, ' ').replace(/\s+/g, ' ').trim().toLowerCase()
  const hereL = lower(here)
  const askedL = lower(asked)
  const earlierL = lower(earlier)
  const read = readNames.map(lower)
  const candidates = new Set<string>()
  for (const m of text.matchAll(
    /((?:[A-Z0-9][\w'’&-]*\s+){0,4}[A-Z0-9][\w'’&-]*)\s+(?:project|team)\b/g,
  )) {
    candidates.add((m[1] ?? '').trim())
  }
  for (const m of text.matchAll(
    /\bproject\s+(?:called\s+|named\s+)?["“']([^"”'\n]{2,40})["”']/gi,
  )) {
    candidates.add((m[1] ?? '').trim())
  }
  let out = text
  let changed = false
  for (const name of candidates) {
    const n = lower(name)
    if (n.length < 3 || hereL === '' || n === hereL || hereL.includes(n) || n.includes(hereL))
      continue
    if (read.includes(n) || askedL.includes(n) || !earlierL.includes(n)) continue
    out = out.replace(new RegExp(escapeRe(name), 'g'), here)
    changed = true
  }
  return changed ? out : null
}

/** The team the project's own page lists, as one plain sentence, or null when it lists nobody. */
export function teamReadingLine(brief: WorkBrief): string | null {
  const team = brief.context?.team ?? []
  if (team.length === 0) return null
  const people = team.map((m) => `${m.name} (${m.role})`)
  const names =
    people.length === 1
      ? people[0]
      : `${people.slice(0, -1).join(', ')} and ${String(people[people.length - 1])}`
  return `${brief.name} has ${String(team.length)} ${team.length === 1 ? 'person' : 'people'} on its team: ${names}.`
}

/** What the project's own read holds, as one plain sentence, or null when it holds nothing. */
export function projectReadingLine(brief: WorkBrief): string | null {
  const docs = brief.context?.documents.total ?? 0
  const titles = brief.context?.documents.titles ?? []
  const tasks = brief.tasks.length
  if (docs === 0 && tasks === 0) return null
  const docPart =
    docs === 0
      ? 'no documents'
      : `${String(docs)} document${docs === 1 ? '' : 's'}${
          titles.length > 0 ? ` (for example ${titles.slice(0, 3).join(', ')})` : ''
        }`
  const taskPart =
    tasks === 0
      ? 'no open tasks on the project page'
      : `${String(tasks)} task${tasks === 1 ? '' : 's'}`
  return `${brief.name} holds ${docPart} and ${taskPart}.`
}

/**
 * The reply asks which project is meant (0.116.1). From a project's own page the project is known, so asking is wrong; the Cowork
 * test of 24 November 2026 was asked "which project?" on the Conversations page more than once.
 */
export const asksWhichProject = (reply: string): boolean =>
  /\b(?:which|what)\s+project\b|\bproject\s+name\b|\bwhich\s+(?:one|project)\s+you\s+mean\b/i.test(
    reply,
  )

/**
 * The reply says nothing is overdue or blocked, and the project's own read says otherwise (0.116.1). Cowork tests of 24 November 2026
 * were told "No overdue items are recorded" and "There are no blocked tasks recorded" for a project whose page showed both. The sentence
 * written from the read names the tasks; null when the reply agrees with the read.
 */
/** Wordings the team has used for "none blocked" or "none overdue" (live check, 25 November 2026: "nothing is flagged as blocked"). */
const CLAIMS_NONE_BLOCKED =
  /\bno\s+(?:tasks?\s+|items?\s+)?(?:(?:are|is)\s+)?(?:(?:currently|recorded|flagged)\s+)*blocked\b|\bnothing\s+(?:is\s+|are\s+)?(?:(?:currently|recorded)\s+)*(?:flagged\s+as\s+)?blocked\b|\bno\s+blocked\s+(?:tasks?|items?)\b/i
const CLAIMS_NONE_OVERDUE =
  /\bno\s+(?:tasks?\s+|items?\s+)?(?:(?:are|is)\s+)?(?:(?:currently|recorded)\s+)*overdue\b|\bnothing\s+(?:is\s+|are\s+)?(?:(?:currently|recorded)\s+)*overdue\b|\bnone\s+(?:are|is)\s+overdue\b/i

/*
  A MODULE SAID TO BE EMPTY THAT IS NOT (QA F33, F66, 7 December 2026).

  "Email: no email on record" for Dana Fields, whose card holds dana@example.com; "I have no record of a detailed recording
  schedule" over a Schedule holding two recording events. Both are absence claims about something the brief now holds, so
  the sentence that makes the claim is replaced by what the store says. A sentence is replaced only when the store
  contradicts it: an empty field, or an empty Schedule, leaves the reply alone.
*/
const NO_FIELD =
  /\b(?:no|without\s+an?|missing\s+(?:an?|the|their))\s+(e-?mail|phone(?:\s+number)?|number)(?:\s+address)?(?:\s+(?:is\s+)?(?:on\s+(?:record|file)|recorded|stored|listed|saved|available))?\b|\b(?:don(?:'|’)?t|do\s+not)\s+have\s+(?:an?\s+|their\s+|(?:his|her)\s+)?(e-?mail|phone(?:\s+number)?)/i
const NO_SCHEDULE =
  /\b(?:no\s+record\s+of\s+(?:a|an|any|the)?\s*(?:[a-z-]+\s+){0,3}(?:schedule|events?|dates?|sessions?)|(?:the\s+)?schedule\s+is\s+empty|nothing\s+(?:is\s+)?(?:on|in)\s+the\s+schedule|no\s+(?:events?|sessions?)\s+(?:are\s+|is\s+)?(?:scheduled|recorded|on\s+the\s+schedule))\b/i

const sentencesOf = (text: string): string[] => text.match(/[^.!?\n]+[.!?]*\s*/g) ?? [text]

const fieldOf = (word: string): 'email' | 'phone' => (/mail/i.test(word) ? 'email' : 'phone')

export function correctedModuleDenials(reply: string, briefs: readonly WorkBrief[]): string | null {
  const contacts = briefs.flatMap((b) => b.context?.contacts?.items ?? [])
  const scheduled = briefs.filter((b) => (b.context?.events?.total ?? 0) > 0)
  let changed = false
  const names = (s: string): ProjectContact | undefined =>
    contacts.find((c) =>
      new RegExp(`\\b${escapeRe(c.name.split(/\s+/)[0] ?? c.name)}\\b`, 'i').test(s),
    )
  // "Get Dana Fields's email. We have the name but no email on record.": the contact named last is the one meant.
  let lastNamed: ProjectContact | undefined
  const out = sentencesOf(reply).map((s) => {
    const inThis = names(s)
    const field = NO_FIELD.exec(s)
    if (field !== null) {
      const which = fieldOf(String(field[1] ?? field[2] ?? ''))
      const subject = inThis ?? lastNamed ?? (contacts.length === 1 ? contacts[0] : undefined)
      const who = subject !== undefined && subject[which] !== null ? subject : undefined
      if (inThis !== undefined) lastNamed = inThis
      if (who !== undefined) {
        changed = true
        return `${who.name}'s ${which} is on their contact card: ${String(who[which])}. `
      }
    }
    if (inThis !== undefined) lastNamed = inThis
    if (NO_SCHEDULE.test(s) && scheduled.length > 0) {
      const b = scheduled[0] as WorkBrief
      const ev = b.context?.events
      const items = (ev?.items ?? []).slice(0, 4).map((e) => eventSentence(e).replace(/^- /, ''))
      changed = true
      return `The Schedule of ${b.name} holds ${String(ev?.total ?? 0)} event${ev?.total === 1 ? '' : 's'} from yesterday on: ${items.join('; ')}. `
    }
    return s
  })
  return changed ? out.join('').trim() : null
}

/*
  "NO OPEN TASKS" ABOUT A PROJECT THAT WAS NOT READ (QA F51, 7 December 2026).

  A Monday briefing across the QA projects said four of them had "no open tasks or updates recorded"; they held 5, 7, 5
  and 8. At most MAX_PROJECTS_OF_WORK projects are read on a turn, and the others were simply not in front of the model,
  which wrote their absence as a fact. A sentence that says a project has nothing, where that project is one the office
  has but this turn did not read, is replaced by the truth: it was not read from here.
*/
const SAYS_NOTHING =
  /\bno\s+(?:recorded\s+|open\s+|outstanding\s+|current\s+|new\s+|active\s+)*(?:tasks?|to-?dos?|updates?|activity|work|items?)\b|\bnothing\s+(?:is\s+)?(?:open|outstanding|recorded|on\s+(?:it|the\s+list)|new)\b|\b(?:has|have)\s+nothing\b/i

/** A project's name as it is said: "QA – Home Office Move" is also "Home Office Move". */
const spokenNames = (name: string): string[] => {
  const tail = name.replace(/^[^–—:-]{1,12}\s*[–—:-]\s*/, '').trim()
  return tail !== '' && tail !== name ? [name, tail] : [name]
}

export function unreadProjectClaims(
  reply: string,
  briefs: readonly WorkBrief[],
  officeProjects: readonly string[],
): string | null {
  const read = new Set(briefs.map((b) => b.name.toLowerCase()))
  const unread = officeProjects.filter((n) => !read.has(n.toLowerCase()))
  if (unread.length === 0) return null
  let changed = false
  // A line of a list ("Home Office Move – no open tasks") is its own claim, so lines are split as well as sentences.
  const out = reply.split(/(\n)/).map((line) =>
    sentencesOf(line)
      .map((s) => {
        if (!SAYS_NOTHING.test(s)) return s
        const named = unread.find((n) =>
          spokenNames(n).some((spoken) => new RegExp(`\\b${escapeRe(spoken)}\\b`, 'i').test(s)),
        )
        if (named === undefined) return s
        changed = true
        return `${named}: I have not read its tasks from here, so I am not saying it has none. `
      })
      .join(''),
  )
  return changed ? out.join('').trim() : null
}

export function contradictedCounts(reply: string, brief: WorkBrief): string | null {
  const overdue = brief.tasks.filter((t) => t.late === true && t.state !== 'done')
  const blocked = brief.tasks.filter((t) => t.state === 'blocked')
  if (overdue.length > 0 && CLAIMS_NONE_OVERDUE.test(reply)) {
    const list = overdue
      .slice(0, 5)
      .map((t) => `${t.title}${t.due_on === null ? '' : ` (due ${t.due_on})`}`)
      .join('; ')
    return `${String(overdue.length)} task${overdue.length === 1 ? ' is' : 's are'} overdue on ${brief.name}: ${list}.`
  }
  if (blocked.length > 0 && CLAIMS_NONE_BLOCKED.test(reply)) {
    const list = blocked
      .slice(0, 5)
      .map(
        (t) =>
          `${t.title}${t.blocked_on === null || t.blocked_on === '' ? '' : ` (waiting for: ${t.blocked_on})`}`,
      )
      .join('; ')
    return `${String(blocked.length)} task${blocked.length === 1 ? ' is' : 's are'} blocked on ${brief.name}: ${list}.`
  }
  return null
}
