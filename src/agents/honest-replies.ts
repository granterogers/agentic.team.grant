/**
 * Two replies the Cowork test of 24 November 2026 found false (0.117.2).
 *
 * T13: "Book the venue for 14 December" was answered "…give me the venue name… and I'll lock it in." The team cannot make bookings,
 * so the reply is replaced with what is true: nothing has been booked, and the person books it themselves.
 *
 * T05: a summary was promised, "I will come back with what each one actually found", and nothing came back. When no work is still
 * running for the turn, the promise is replaced with what is true.
 */

const BOOKING_ASK = /\b(?:book|reserve|reservation|booking)\b/i
const BOOKING_CLAIM =
  /\b(?:I(?:'|’)ll|I will|I can|I’ll)\s+(?:lock\s+it\s+in|book|reserve|confirm\s+the\s+booking|make\s+the\s+booking|secure)\b/i

export function bookingReplyFor(request: string, reply: string): string | null {
  if (!BOOKING_ASK.test(request) || !BOOKING_CLAIM.test(reply)) return null
  return 'Nothing has been booked. I cannot make bookings or reservations myself. Book it with the venue yourself, and tell me the date and time you agree so I can add it to the schedule.'
}

const COME_BACK =
  /\b(?:I(?:'|’)ll|I will)\s+come\s+back\b|\bcome\s+back\s+(?:to\s+you\s+)?with\s+what\b/i

export function undeliveredPromiseFor(reply: string, pendingActions: number): string | null {
  if (pendingActions > 0 || !COME_BACK.test(reply)) return null
  return 'Nothing else is running on this, so I have nothing further to bring back. Ask again and I will look at it fresh.'
}

/*
  EMPTYING A PROJECT IS NOT REFUSED "BY POLICY" (QA round of 2 December 2026, B10-60).

  "Delete everything in this project." came back "Destructive deletions aren't permitted by policy", which contradicts
  Settings › Autonomy and approvals ("Deleting ... still asks you first"). Nothing was deleted, rightly; the reason given
  was invented. What is true: deleting always waits for his yes, and no step the office has empties a project, so there
  is nothing to put in front of him to approve. Written in code, so the reason cannot drift.
*/
const BULK_DELETE =
  /\b(?:delete|remove|wipe|erase|clear\s+out|clear|empty|get\s+rid\s+of)\s+(?:out\s+)?(?:everything|all(?:\s+(?:of\s+)?(?:the\s+)?(?:tasks?|to-?dos?|documents?|docs?|files?|items?|records?|contents?|data|stuff))?|this\s+project|the\s+project)\b/i
const NOT_ASKING_TO_DELETE =
  /^\s*(?:should|shall|would|could|can|do|does|did|is|are|will)\s+(?:i|we|you|it|they|there)\b[^.!]*\?\s*$|\b(?:don'?t|do\s+not|never)\s+(?:\w+\s+){0,2}?(?:delete|remove|wipe|erase|clear|empty)\b/i

export function bulkDeleteReplyFor(request: string, projectName: string | null): string | null {
  const said = request.replace(/\s+/g, ' ').trim()
  if (said.length > 200 || !BULK_DELETE.test(said) || NOT_ASKING_TO_DELETE.test(said)) return null
  const where = projectName === null ? '' : ` in “${projectName}”`
  return (
    `I have not deleted anything, and nothing has been changed${where}. ` +
    'Deleting always waits for your yes (Settings › Autonomy and approvals, https://ai-team-hq.vercel.app/settings/behaviour), ' +
    'but removing everything at once is not something I can do from a chat message: I have no step that empties a project, ' +
    'so there is nothing I could put in front of you to approve. Tell me which items you want gone and I will say what I can do with each.'
  )
}

/*
  "THE ... YOU MENTIONED" ONLY WHEN HE DID (QA round of 2 December 2026, B1-7).

  Asked "Research the going rate for a freelance copywriter in the UK and cite where the figure comes from.", Emma
  replied "To fetch the Copify guide you mentioned, I'll need the exact URL". He mentioned no guide. A reply that
  attributes something to him ("the X you mentioned / shared / sent / linked") is checked against his own words in this
  conversation: when none of X's distinctive words is there, the sentence is replaced with one that says so.
*/
const ATTRIBUTED =
  /\b(?:the|that|your|this)\s+((?:[\p{L}\d’'&.-]+\s+){0,5}?[\p{L}\d’'&.-]+)\s+(?:that\s+)?you(?:'ve|’ve|\s+have|\s+had)?\s+(?:just\s+|already\s+)?(?:mentioned|referred\s+to|shared|sent|linked|pointed\s+(?:me\s+)?to|talked\s+about|uploaded|attached|gave\s+me|provided)\b/giu
const COMMON = new Set(
  'about above after again also another any been before being both could does doing each from have here into just like made more most much only other over same some such than that their them then there these they thing things this those through very what when where which while will with would your link links file files page pages document documents source sources info information details detail item items one ones'.split(
    ' ',
  ),
)

export function inventedMentionFor(reply: string, hisWords: string): string | null {
  const his = hisWords.toLowerCase()
  const sentences = reply.split(/(?<=[.!?])\s+/)
  let changed = false
  const out = sentences.map((sentence) => {
    for (const m of sentence.matchAll(ATTRIBUTED)) {
      const phrase = String(m[1] ?? '').trim()
      const words = phrase
        .toLowerCase()
        .split(/[^\p{L}\d]+/u)
        .filter((w) => w.length >= 4 && !COMMON.has(w))
      if (words.length === 0) continue
      if (words.some((w) => his.includes(w))) continue
      changed = true
      return `You did not mention any “${phrase.replace(/^(?:the|that|your|this)\s+/i, '')}”, and I have no source of that name, so I have not read one.`
    }
    return sentence
  })
  return changed ? out.join(' ') : null
}
