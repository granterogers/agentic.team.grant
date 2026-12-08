/**
 * "What projects have I got?" is answered from the office's project list, in code (QA F50 live check, 8 December 2026).
 *
 * With 1152 a two-sentence turn reaches the team instead of the canned quick answer, and on the TEST office the team
 * answered "This is a QA check. What projects have I got?" with one real project and three TASK tags from it ("g0sm –
 * cash-float … project", "h7x1 – venue-booking project"). The list of projects is a fact the worker already reads
 * (`openNow`, active and not reserved), so a question that asks only for that list gets it, written from that read.
 * A question that asks for more ("… and which is most urgent?") is left to the team.
 */

const ASKS_LIST =
  /\b(?:what|which|how\s+many|list)\b[^.?!]{0,24}\bprojects?\b[^.?!]{0,24}\b(?:have\s+I\s+got|do\s+I\s+have|have\s+I|are\s+there|are\s+open|are\s+active|is\s+there|have\s+we\s+got|do\s+we\s+have)\b|\b(?:list|show)\s+(?:me\s+)?(?:my|all|the|our)\s+(?:active\s+|open\s+)?projects\b/i
const ASKS_MORE =
  /\b(?:and|but|also)\s+(?:which|what|how|who|when|why|is|are|do|does|can|tell|show|give)\b|\b(?:tasks?|overdue|late|due|budget|status|urgent|blocked|progress|on\s+track)\b/i

/** The person asks only for the list of their projects. */
export const asksForProjectList = (text: string): boolean => {
  const questions = text.split(/(?<=[.?!])\s+/).filter((s) => ASKS_LIST.test(s))
  return questions.length > 0 && !questions.some((s) => ASKS_MORE.test(s))
}

/** The list, from the office's own read of its active projects. */
export function projectListReply(names: readonly string[]): string {
  const shown = names.map((n) => n.trim()).filter((n) => n !== '')
  if (shown.length === 0) {
    return 'You have no active projects. I wrote that from the office’s own project list.'
  }
  const list =
    shown.length === 1
      ? `“${shown[0]}”`
      : `${shown
          .slice(0, -1)
          .map((n) => `“${n}”`)
          .join(', ')} and “${shown[shown.length - 1]}”`
  return (
    `You have ${String(shown.length)} active project${shown.length === 1 ? '' : 's'}: ${list}. ` +
    'I wrote that from the office’s own project list. Ask about any one of them for what it holds.'
  )
}
