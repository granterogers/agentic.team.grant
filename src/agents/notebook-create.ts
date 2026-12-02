/**
 * Asking for a NEW NOTEBOOK FOR THIS PROJECT (QA round of 2 December 2026, B2-13).
 *
 * "Create a Google Notebook called 'QA 7 research notebook' for this project." went to WEB SEARCH: "Google" is a web word
 * and "Create" is a making verb, so `researchRequest` took it, searched for the sentence and reported http 202. The only
 * door to a new notebook was the planner's "a new notebook PROJECT called X", which makes a project as well.
 *
 * This reader takes the narrower request: a notebook, named, made for the project the conversation is in. It declines a
 * request for a new PROJECT (that is the planner's), a question, a prohibition and somebody else's words relayed.
 */

export interface NotebookCreateRequest {
  /** The name he gave it, as he gave it. */
  readonly title: string
}

const MAKE = String.raw`(?:create|make|start|set\s+up|open|add|spin\s+up)`
const KIND = String.raw`(?:google\s+)?(?:notebook\s*lm(?:\s+notebook)?|notebook)`
const NAMED = String.raw`(?:called|named|titled|entitled)`

const ASKS = new RegExp(
  String.raw`\b${MAKE}\s+(?:me\s+|us\s+)?(?:a|an|one)\s+(?:new\s+)?${KIND}\s+${NAMED}\s+["“‘']?(.+?)["”’']?(?=\s+(?:for|in|on|under|inside)\s+(?:this|the|my|our)\b|[.!?]*\s*$|[.!?]\s)`,
  'i',
)

/** "a new notebook project called X" makes a project: the planner's request, not this one. */
const A_NEW_PROJECT =
  /\bnotebook\s+project\b|\bnew\s+project\b|\bproject\s+(?:called|named|titled)\b/i

const NOT_ASKING = [
  /^\s*(?:should|shall|do|did|would)\s+(?:i|we)\b[^.!]*\?\s*$/i,
  /^\s*(?:is|are|was|were|does|did|has|have)\s+(?:there|it|they|you)\b[^.!]*\?\s*$/i,
  /\b(?:don'?t|do\s+not|never|no\s+need\s+to|stop)\s+(?:\w+\s+){0,2}?(?:create|make|start|set\s+up|open|add)\b/i,
  /\b(?:said|says|told\s+(?:me|us)|suggested|wrote|mentioned|reckons?)\b[^.!?]{0,40}?\b(?:create|make|start|set\s+up)\b/i,
  /^\s*(?:if|when|once|unless)\b/i,
]

export function notebookCreateRequest(text: string): NotebookCreateRequest | null {
  const said = text.replace(/\s+/g, ' ').trim()
  if (said === '' || said.length > 400) return null
  if (A_NEW_PROJECT.test(said)) return null
  if (NOT_ASKING.some((r) => r.test(said))) return null
  const m = ASKS.exec(said)
  if (m === null) return null
  const title = String(m[1] ?? '')
    .replace(/^["“‘'\s]+|["”’'\s.,;:!?]+$/g, '')
    .trim()
  if (title === '' || title.length > 120) return null
  return { title }
}

/**
 * Product names that carry the word "Google" and are not the web: "Create a Google Notebook", "my Google Drive",
 * "a Google Doc". `researchRequest` reads the sentence with these taken out, so "Google" alone still means search.
 */
export const GOOGLE_PRODUCT =
  /\bgoogle\s+(?:notebook\s*lm|notebooks?|drive|docs?|sheets?|slides|calendar|meet|forms?|chat|workspace|account)\b/gi
