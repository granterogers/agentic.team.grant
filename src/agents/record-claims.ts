/**
 * A claim that a record exists is said only when the record does (QA round of 2 December 2026).
 *
 * The owner's rule, from the round's first suggested fix: never say "done", "set" or "on your list" unless the write
 * returned a record id, and show the link.
 *
 * What the round found (Team_HQ_QA_report_v0.117.27, test ids in brackets):
 *   - [B5-37] "Reminder set: 'Venue deposit' on the 15th at 10:00. It's been created as a task." Nothing was written: no
 *     task, no event, nothing on the schedule.
 *   - [B4-28] "That is on your list for 2026-12-04" was true, but the task had been filed where nobody could see it
 *     (fixed in migration 1124 and `mine.ts`); the sentence itself is the office's own and passes this check.
 *   - [B3-21] "Writing that up as a PDF… I will send you the file" beside "I have not made a file".
 *
 * `quality.ts` `claimsToHaveMade` already refuses such sentences, but only when the job did NOTHING (`acted === 0`), and
 * a turn that handed anything to a colleague, or wrote a document, licensed every kind of claim. This module asks the
 * narrower question per KIND: a task claim needs a task row, a document claim a document row, a notebook claim a
 * notebook the connector confirmed. It runs last, in code, on the text the person will read, so no retry of the model
 * can put the claim back.
 *
 * Pure: the caller reads the rows and passes them in. Deliberately conservative about what is a claim (past tense or a
 * stated present fact, in the office's own voice); a question, a plan, a condition or a denial is left alone.
 */

export type RecordKind = 'task' | 'document' | 'notebook'

export interface MadeRecord {
  readonly kind: RecordKind
  readonly id: string
  readonly title: string
  /** The project's slug, when the record belongs to one. */
  readonly slug: string | null
}

export interface RecordEvidence {
  /** Records this turn (and its colleagues) wrote: these are the ones a reply may link. */
  readonly made: readonly MadeRecord[]
  /**
   * Records of each kind the same conversation wrote in the last half hour. "That is already on your list from a moment
   * ago" is about one of these, and is true.
   */
  readonly recent: Readonly<Record<RecordKind, number>>
}

export interface RecordClaim {
  readonly kind: RecordKind
  readonly sentence: string
}

const SITE = 'https://ai-team-hq.vercel.app'

/** Where a person opens the record. A personal task with no project lives on My Tasks. */
export const recordLink = (r: MadeRecord): string => {
  if (r.kind === 'task') {
    return r.slug === null || r.slug === ''
      ? `${SITE}/tasks`
      : `${SITE}/p/${encodeURIComponent(r.slug)}/tasks/${encodeURIComponent(r.id)}`
  }
  if (r.kind === 'document') {
    return r.slug === null || r.slug === ''
      ? `${SITE}/`
      : `${SITE}/p/${encodeURIComponent(r.slug)}/documents`
  }
  return r.slug === null || r.slug === ''
    ? `${SITE}/`
    : `${SITE}/p/${encodeURIComponent(r.slug)}/sources`
}

// Typography is straightened before matching: a model writes curly apostrophes.
const straight = (s: string): string =>
  s.replace(/[‘’‛]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―]/g, '-')

const I = String.raw`\b(?:I|we)(?:'ve|\s+have|'d|\s+had)?\s+(?:(?:now|just|also|already|successfully|gone\s+ahead\s+and|went\s+ahead\s+and)\s+)*`
const TASKY = String.raw`(?:task|to-?do|reminder|action\s+item)`
const LIST = String.raw`(?:list|to-?do\s+list|to-?dos|tasks|task\s+list|my\s+tasks|schedule|calendar)`

const SHAPES: readonly { readonly kind: RecordKind; readonly re: RegExp }[] = [
  // ---- tasks and reminders ----
  // "That is on your list for 2026-12-04", "It's now in your tasks", "it's on the schedule".
  {
    kind: 'task',
    re: new RegExp(
      String.raw`\b(?:it|that|this|they|both|all\s+(?:three|four|five|of\s+them))(?:'s|'re|\s+is|\s+are)\s+(?:now\s+|already\s+|all\s+)*(?:on|in)\s+(?:your|the)\s+(?:own\s+)?${LIST}\b`,
      'i',
    ),
  },
  // "Reminder set", "Your reminder is set", "reminder has been set up".
  {
    kind: 'task',
    re: /\breminders?\s+(?:is\s+|are\s+|has\s+been\s+|have\s+been\s+|was\s+)?(?:now\s+|all\s+)?set(?:\s+up)?\b/i,
  },
  // "I've set a reminder", "I set you a reminder".
  {
    kind: 'task',
    re: new RegExp(
      String.raw`${I}set\s+(?:you\s+)?(?:up\s+)?(?:a|an|the|your|that)\s+(?:\w+\s+){0,2}?reminders?\b`,
      'i',
    ),
  },
  // "It's been created as a task", "added it as a to-do".
  {
    kind: 'task',
    re: new RegExp(
      String.raw`\b(?:created|added|logged|saved|filed|set\s+up|recorded)\s+(?:it\s+|this\s+|that\s+)?as\s+an?\s+(?:new\s+)?${TASKY}\b`,
      'i',
    ),
  },
  // "Task created", "the to-do has been added", "A reminder was scheduled".
  {
    kind: 'task',
    re: new RegExp(
      String.raw`\b${TASKY}s?\b[^.!?\n]{0,80}?\b(?:has\s+been|have\s+been|was|were|is\s+now)\s+(?:now\s+|just\s+)?(?:created|added|logged|filed|set\s+up|scheduled|put\s+on)\b|^\s*(?:new\s+)?${TASKY}\s+(?:created|added|logged|filed|scheduled)\b`,
      'i',
    ),
  },
  // "I've created a task", "I've added the to-do", "I put it on your list".
  {
    kind: 'task',
    re: new RegExp(
      String.raw`${I}(?:created|added|logged|filed|set\s+up|scheduled|made)\s+(?:you\s+)?(?:a|an|the|your|that|this|five|four|three|two)\s+(?:\w+\s+){0,3}?${TASKY}s?\b`,
      'i',
    ),
  },
  {
    kind: 'task',
    re: new RegExp(
      String.raw`(?:${I}|^\s*)(?:added|put)\s+(?:it|that|this|them|those)\s+(?:on|to|in)\s+(?:your|the)\s+${LIST}\b`,
      'i',
    ),
  },
  // The second verb of a first-person claim: "I've written the brief and added a to-do to review it".
  {
    kind: 'task',
    re: new RegExp(
      String.raw`${I}\w+[^.!?\n]{0,80}?\b(?:and|then)\s+(?:also\s+)?(?:created|added|logged|filed|set\s+up|scheduled)\s+(?:you\s+)?(?:a|an|the|your)\s+(?:\w+\s+){0,3}?${TASKY}s?\b`,
      'i',
    ),
  },
  // ---- documents ----
  {
    kind: 'document',
    re: new RegExp(
      String.raw`${I}(?:created|saved|made|written|wrote|put\s+together|added|uploaded|exported)\s+(?:you\s+)?(?:a|an|the|your|it|that|this)\s+(?:[\w'-]+\s+){0,3}?(?:document|doc|brief|pdf|report|file|agenda|summary\s+document)\b`,
      'i',
    ),
  },
  {
    kind: 'document',
    re: /\b(?:the|a|your)\s+(?:[\w'-]+\s+){0,3}?(?:document|doc|brief|pdf|file)\s+(?:has\s+been|was|is\s+now)\s+(?:now\s+)?(?:created|saved|added|made|uploaded|exported|attached)\b/i,
  },
  {
    kind: 'document',
    re: /\bsaved\s+(?:it\s+|this\s+|that\s+)?(?:as\s+a\s+(?:document|doc|pdf)|(?:to|in)\s+(?:docs(?:\s*(?:&|and)\s*files)?|the\s+project'?s?\s+documents))\b/i,
  },
  // ---- notebooks ----
  {
    kind: 'notebook',
    re: new RegExp(
      String.raw`${I}(?:created|made|set\s+up|built|started)\s+(?:you\s+)?(?:a|an|the|your)\s+(?:[\w'-]+\s+){0,4}?notebook\b`,
      'i',
    ),
  },
  {
    kind: 'notebook',
    re: /\b(?:the|a|your)\s+(?:[\w'-]+\s+){0,4}?notebook\s+(?:has\s+been|was|is\s+now|is)\s+(?:now\s+)?(?:created|ready|set\s+up|made|live)\b/i,
  },
]

const QUESTION = /\?\s*$/
const LEADING_CONDITION =
  /^(?:if|once|when|after|before|unless|until|as\s+soon\s+as|whenever|should|whether|assuming|provided)\b/i
const MODAL =
  /\b(?:will|'ll|shall|can|could|would|should|might|may|must|going\s+to|about\s+to|want\s+me\s+to|happy\s+to|ready\s+to|able\s+to|plan\s+to|try\s+to)\b/i
const DENIED =
  /\b(?:not|never|no|nothing|none|neither|nor|without|yet\s+to|unable|failed\s+to|couldn't|didn't|haven't|hasn't|wasn't|isn't|aren't|won't|can't)\b/i
const REPORTED =
  /\b(?:you|he|she|they|emma|daniel|tom|marcus|ruby|oliver|grace|claire)\s+(?:said|asked|told|mentioned|wrote|added|created|set)\b/i

/** The office's claims that a record exists, one per sentence, with the kind each claims. */
export function recordClaims(text: string): RecordClaim[] {
  const out: RecordClaim[] = []
  for (const sentence of sentencesWithin(straight(String(text ?? '')))) {
    const plain = sentence.replace(/"[^"\n]{2,}"/g, '"…"').trim()
    if (plain === '' || QUESTION.test(plain) || LEADING_CONDITION.test(plain)) continue
    // Every kind the sentence claims, once each: "I've written the brief and added a to-do" claims two.
    const kinds = new Set<RecordKind>()
    for (const { kind, re } of SHAPES) {
      if (kinds.has(kind)) continue
      const hit = re.exec(plain)
      if (hit === null) continue
      const before = plain.slice(0, hit.index)
      if (MODAL.test(before) || DENIED.test(before) || DENIED.test(hit[0]) || REPORTED.test(before))
        continue
      kinds.add(kind)
      out.push({ kind, sentence })
    }
  }
  return out
}

/** Sentences, inside lines, so a rewrite keeps the reply's lines and lists. */
const SPLIT = /(?<=[.!?…])\s+(?=["'(]?[A-Z0-9])/
const sentencesWithin = (text: string): string[] =>
  text
    .split(/\n/)
    .flatMap((line) => line.split(SPLIT))
    .map((s) => s.trim())
    .filter((s) => s !== '')

const SAY_NOT_MADE: Record<RecordKind, string> = {
  task: 'No to-do or reminder was created this time, so nothing new is on your list or the schedule. To add one, say “Add a to-do:” followed by what it should say, and the date if it has one.',
  document:
    'No document was created this time, so nothing new is in Docs & Files. Tell me what the document should cover and I will write it there.',
  notebook:
    'No Google Notebook was created this time. Ask “Create a Google Notebook called …” and I will make it and give you the link.',
}

const LINK_HEAD: Record<RecordKind, string> = {
  task: 'On the list',
  document: 'In Docs & Files',
  notebook: 'Notebook',
}

/**
 * The reply as it may be sent, or null when it needs no change.
 *
 *  - A claim of a kind with no record behind it is taken out, and one plain sentence says what was not made.
 *  - A claim of a kind this turn did write keeps its words and gains the link to each record, unless the reply already
 *    links it.
 */
export function honestAboutRecords(reply: string, ev: RecordEvidence): string | null {
  const claims = recordClaims(reply)
  if (claims.length === 0) return null
  const unbacked = new Set<RecordKind>()
  for (const c of claims) {
    const madeNow = ev.made.some((m) => m.kind === c.kind)
    if (!madeNow && (ev.recent[c.kind] ?? 0) === 0) unbacked.add(c.kind)
  }

  let text = straight(reply)
  if (unbacked.size > 0) {
    const drop = new Set(claims.filter((c) => unbacked.has(c.kind)).map((c) => c.sentence))
    text = text
      .split(/\n/)
      .map((line) => {
        const parts = line.split(SPLIT)
        const kept = parts.filter((p) => !drop.has(p.trim()))
        return kept.length === parts.length ? line : kept.join(' ').trim()
      })
      // A line emptied by the cut goes; a blank line the reply had stays.
      .filter(
        (line, i, all) =>
          line.trim() !== '' || all[i] === '' || reply.split(/\n/)[i]?.trim() === '',
      )
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }

  const links = ev.made
    .filter(
      (m) =>
        claims.some((c) => c.kind === m.kind) &&
        !text.includes(m.id) &&
        !text.includes(recordLink(m)),
    )
    .slice(0, 5)
    .map((m) => `${LINK_HEAD[m.kind]}: “${m.title}” ${recordLink(m)}`)

  const notes = [...unbacked].map((k) => SAY_NOT_MADE[k])
  if (notes.length === 0 && links.length === 0) return null
  const body = text.length >= 20 ? text : ''
  return [body, ...notes, ...links].filter((s) => s !== '').join('\n\n')
}
