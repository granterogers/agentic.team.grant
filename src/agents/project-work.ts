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

export interface ProjectContext {
  readonly documents: { readonly total: number; readonly titles: readonly string[] }
  readonly team: readonly { readonly name: string; readonly role: string }[]
}

const sentence = (t: WorkTask): string => {
  const bits: string[] = []
  if (t.state === 'blocked')
    bits.push(t.blocked_on !== null && t.blocked_on !== '' ? `blocked: ${t.blocked_on}` : 'blocked')
  else if (t.state === 'doing') bits.push('in progress')
  else if (t.state === 'done') bits.push('done')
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

/** The team, once: each permanent role and the person in it, so "who handles finance" has an answer in front of the model. */
const teamLine = (c: ProjectContext): string =>
  c.team.length === 0
    ? 'No team roles are recorded.'
    : `The team, and who holds each role: ${c.team.map((m) => `${m.name} (${m.role})`).join('; ')}.`

/** One project's work as a prompt fragment. Empty for nothing, so the caller can tell a project with no tasks from no read. */
export function projectWorkSpine(briefs: readonly WorkBrief[]): string {
  if (briefs.length === 0) return ''
  return briefs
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
      const tasks = c.total === 0 ? head : `${head}\n${b.tasks.map(sentence).join('\n')}`
      return b.context === undefined
        ? tasks
        : `${tasks}\n${documentsLine(b)}${b.here === true ? `\n${teamLine(b.context)}` : ''}`
    })
    .join('\n\n')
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
  )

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
