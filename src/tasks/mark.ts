/**
 * What every provider's copy of a task carries from the office, and how its text is read back (ADR-0103).
 *
 * These were Vikunja's file's until Microsoft To Do became the second provider; nothing in them was ever Vikunja-shaped,
 * so they live here and both providers use the same three functions. `src/tasks/vikunja.ts` re-exports them, so every
 * existing caller and test reads them where it always did.
 */

/**
 * The office's own mark on a task it wrote: the canonical id, in the description (Vikunja) or the note (To Do).
 *
 * The recorded crash hazard is a crash between the remote create and `app.task_pushed`: the task then has no
 * `external_id`, the next round creates it again, and the board holds two. A mark the office can read back turns that
 * second create into an adoption (the round looks for its own mark before it creates). It is stripped when a task is
 * read, so the detail Grant sees and the detail compared on a pull are what he wrote, not what the mark adds.
 */
const MARK = /\s*\[agentic:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]\s*/i
export const markerOf = (description: string | undefined): string | null =>
  MARK.exec(String(description ?? ''))?.[1]?.toLowerCase() ?? null
export const withMark = (detail: string, id: string): string =>
  `${detail.replace(MARK, ' ').trim()}\n\n[agentic:${id.toLowerCase()}]`.trim()

/**
 * A description as plain text, keeping what a person wrote.
 *
 * Vikunja's editor writes HTML, and To Do's note can be HTML too; an API stores whatever it is sent. Two things must both
 * hold: HTML from an editor becomes readable text (block ends become line breaks, entities are decoded), and PLAIN text
 * the office pushed comes back exactly as it went. The first version collapsed every run of whitespace, so a
 * two-paragraph note was one line after its first round trip and the flattened copy was then written back over the
 * original; and it removed anything between a "<" and a ">", so "stock < 5 and price > 3" lost its middle. Only
 * something shaped like a tag is a tag.
 */
export const plainText = (description: string | undefined): string =>
  String(description ?? '')
    .replace(MARK, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|blockquote|pre)\s*>/gi, '\n')
    .replace(/<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/gi, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
