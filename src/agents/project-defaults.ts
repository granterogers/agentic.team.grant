/*
  INSIDE A PROJECT, THE PROJECT'S OWN MODULES ARE THE DEFAULT, AND THE PROJECT IS NEVER ASKED FOR (QA 7 December 2026,
  F53 and the second half of F41).

  F53, inside project chats:
    "Add Priya Shah, the signage contact" -> "Where should Priya's contact information be stored? (e.g., the Riverside
      Pop-up Café Notion contacts page, a shared Google Sheet, an internal CRM...)"
    "Add a checklist for move day." -> "Tell me where you want the checklist (e.g., a Notion page, Google Doc...)"
    "Make a card for each supplier" -> "Which board (e.g., the 'Bid Tasks' board)?", a board that does not exist.
  F41: "No, draft only. Don't send anything." in a project chat -> asked which project the draft should be attached to.

  Team HQ states the project a chat is in, and a project has Contacts, To-dos and a Card Table. So a reply written in a
  project that asks where to keep something and offers outside tools the person never named, or asks which board or
  which project, has its question replaced by the project's own answer. Outside tools stay available when the person
  names one: then the question was theirs.
*/

export type Module = 'Contacts' | 'To-dos' | 'Card Table'

const OUTSIDE =
  /\b(?:notion|google\s+(?:docs?|sheets?|drive|keep)|spreadsheet|excel|crm|trello|asana|airtable|monday(?:\.com)?|clickup|hubspot|salesforce|evernote|onenote)\b/i
const ASKS_WHICH_PROJECT =
  /\b(?:which|what)\s+project\b|\btell\s+me\s+(?:which|the)\s+project\b|\b(?:attach|add|file|link|put)\b[^.?!]{0,60}\bto\s+which\b/i
const ASKS_WHICH_BOARD = /\b(?:which|what)\s+(?:board|list|column|kanban)\b/i
const ASKS_WHERE =
  /\bwhere\s+(?:should|would|do|shall|can|to)\b|\bwhere\s+you\s+want\b|\b(?:which|what)\s+(?:tool|app|system|place|page|database|sheet|document|doc)\b/i

/** Which of the project's modules the request is about, from its own words, or null. */
export function moduleFor(request: string): Module | null {
  const r = String(request ?? '')
  if (/\b(?:cards?|card\s+table|board|kanban|columns?)\b/i.test(r)) return 'Card Table'
  if (
    /\b(?:contacts?|phone|email|address\s+book)\b/i.test(r) ||
    /^\s*(?:please\s+)?add\s+[A-Z][a-z]+\s+[A-Z][a-z]+\b/.test(r)
  )
    return 'Contacts'
  if (/\b(?:check\s*lists?|to-?dos?|tasks?|reminders?|list\s+of\s+things)\b/i.test(r))
    return 'To-dos'
  return null
}

/*
  Sentences, with "e.g." and "i.e." kept inside theirs, and an "(e.g., ...)" aside written just after a question mark
  moved inside the question it belongs to, so the two go together.
*/
const ABBR = '\u0000'
const sentences = (text: string): string[] => {
  const held = text
    .replace(/\b(e|i)\.(g|e)\./gi, (_m, a: string, b: string) => `${a}${ABBR}${b}${ABBR}`)
    .replace(/\?\s*(\([^)]*\))/g, ' $1?')
  return (held.match(/[^.?!\n]+[.?!…]*\s*|\n+/g) ?? [held]).map((s) => s.replaceAll(ABBR, '.'))
}

const MODULE_SENTENCE: Record<Module, (project: string) => string> = {
  Contacts: (p) =>
    `In “${p}” that goes in the project’s Contacts: tell me the name and anything you have (role, email, phone) and I will add it there.`,
  'To-dos': (p) =>
    `In “${p}” that goes in the project’s To-dos (a checklist is a list of to-dos): tell me the items and I will add each one there.`,
  'Card Table': (p) =>
    `In “${p}” that goes on the project’s Card Table, one card each: tell me the items and I will add a card for each.`,
}

/**
 * The reply with its "where should I put it" / "which project" / "which board" questions replaced by this project's
 * answer, or null when nothing needed replacing. Pure.
 */
export function withProjectDefaults(
  reply: string,
  request: string,
  project: string | null,
): string | null {
  if (project === null || project.trim() === '') return null
  const asked = String(request ?? '')
  const namesOutside = OUTSIDE.test(asked)
  const module = moduleFor(asked)
  let changed = false
  let saidModule = false
  const out = sentences(String(reply ?? '')).map((s) => {
    if (!/\?/.test(s) && !/\b(?:tell\s+me|let\s+me\s+know)\b/i.test(s)) return s
    const whichProject = ASKS_WHICH_PROJECT.test(s) && !/\bnew\s+project\b/i.test(s)
    const outside = !namesOutside && OUTSIDE.test(s) && (ASKS_WHERE.test(s) || /\?/.test(s))
    const whichBoard = ASKS_WHICH_BOARD.test(s)
    const where = module !== null && ASKS_WHERE.test(s)
    if (!whichProject && !outside && !whichBoard && !where) return s
    changed = true
    const trail = /\s*$/.exec(s)?.[0] ?? ''
    if (whichProject && module === null)
      return `This chat is in “${project}”, so it belongs there.${trail || ' '}`
    if (saidModule) return ''
    saidModule = true
    return `${MODULE_SENTENCE[module ?? (whichBoard ? 'Card Table' : 'To-dos')](project)}${trail || ' '}`
  })
  if (!changed) return null
  // An "(e.g., ... Notion ...)" aside left behind on a line of its own goes with the question it belonged to.
  return out
    .join('')
    .replace(/^\s*\(e\.g\.[^)]*\)\s*$/gim, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/*
  "Add Priya Shah, the signage contact" in a project, read in code: a person's two-word name, and the role when the
  sentence gives one. Narrow: the message must start with "add" and a capitalised first and last name, and say "contact"
  or give a role after a comma; "Add Book a van" is a to-do, not a person.
*/
const ADD_PERSON =
  /^\s*(?:[Pp]lease\s+)?[Aa]dd\s+([A-Z][a-z'’-]+(?:\s+[A-Z][a-z'’-]+){1,2})\s*(?:,\s*(?:the|our|a|my)?\s*([^,.;]{3,60}?))?(?:\s+(?:to\s+(?:the\s+)?(?:contacts|project))|\s+as\s+(?:a\s+)?contact)?\s*(?:[,.;].*)?$/

export interface PersonToAdd {
  readonly name: string
  readonly role: string | null
}

export function personToAdd(request: string): PersonToAdd | null {
  const text = String(request ?? '').trim()
  const m = ADD_PERSON.exec(text)
  if (m?.[1] === undefined) return null
  const saysContact = /\bcontacts?\b/i.test(text)
  const role =
    m[2]
      ?.replace(/\bcontact\b/i, '')
      .replace(/\s+/g, ' ')
      .trim() ?? ''
  if (!saysContact && role === '') return null
  // A to-do that happens to start with two capitalised words ("Add Book Club to the calendar") is not a person.
  if (/\b(?:to-?do|task|reminder|calendar|event|meeting|card|list)\b/i.test(text) && !saysContact)
    return null
  return { name: m[1].trim(), role: role === '' ? null : role }
}

export const personAddedReply = (p: PersonToAdd, project: string): string =>
  `Added ${p.name}${p.role === null ? '' : ` (${p.role})`} to the Contacts of “${project}”. Open the project’s Contacts to add an email or phone.`
