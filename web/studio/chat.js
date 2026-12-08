/*
  Text, alongside the voice.

  Grant: *"I also want a tab to chat with the team in a text way"*.

  Voice is right when you can talk. It is wrong on a train, wrong when you want
  a record of what you asked, wrong when the thing you are sending is a document
  rather than a sentence, and wrong when the answer is a list you need to read
  twice. So this is not a downgrade of the call button — it is the other half of
  the same conversation, and it is deliberately per project, because a question
  about the Legacy course has nothing to do with the AI learning notes.

  ## Context is structured, not described

  A message can carry an item — a document, a contact, a task, a module. It
  travels as `{ kind, id, title }`, not as a sentence about the thing, because
  the point of #27 is that Grant never has to transcribe what he is looking at.
  When this is wired to the backend the job gets those ids.

  ## What is honest here

  The prototype has no team behind it. Rather than fake an answer that looks
  real, a reply says what the request WOULD become — which agent picks it up and
  what it produces — and carries a `pending` mark that the UI shows. A dead
  button is bad; a lying button is worse.
*/

import { HQ_API, UNCONFIGURED, VOICE } from './backend.js'
import * as session from './session.js'
import { CREW, PROJECTS } from './data.js'
import { noteServerDate, serverNow } from './net.js'

const KEY = 'studio.chat'

const all = () => {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') } catch { return {} }
}

/*
  What the office holds, per project slug, once it has been asked for.

  The local store below is the PROTOTYPE's thread and the optimistic tail of a
  real one. It is not the record: a message Grant sends from Slack is in the
  office's conversation and was never in this browser, and clearing site data
  must not lose a word of what was said. #192 made that conversation readable;
  this is the half that reads it.
*/
const office = new Map()

/**
 * The thread for one project, oldest first.
 *
 * Once the office's conversation has loaded it wins, with only the messages
 * still in flight appended — a reply that has landed is in the office's copy
 * already, and showing both would double it.
 */
/*
  THE PROTOTYPE'S OWN CONVERSATION, in the shape the bubble renderer expects.

  Grant, 22 September: *"The sidebar should expose useful chat history, rather
  than behaving as though every interaction starts from nothing."* It did
  start from nothing: the dock read this module and this module read the
  browser's store, while the project's seeded conversation sat in data.js
  where only the Chat SURFACE looked at it. Two readers of one fact, and the
  quieter one was the sidebar.

  Mapped here rather than at either caller, because a shape converted twice is
  a shape that will be converted differently twice.
*/
const seeded = (slug) =>
  (PROJECTS.find((p) => p.slug === slug)?.chat ?? []).map((m, i) => ({
    id: `seed-${slug}-${String(i)}`,
    from: m.who === 'grant' ? 'grant' : m.who,
    text: m.text,
    at: m.when ?? '',
    when: m.when ?? '',
    seeded: true,
  }))

/*
  THE LAST COPY OF THE OFFICE'S RECORD, kept on this browser for the first paint only (QA session of 7 December 2026, F40).

  A reload whose first read failed or was slow drew the local store, which used to hold a snapshot of the whole thread taken
  whenever a row changed: an older, shorter conversation, with nothing saying so. The local store now holds only this
  device's own rows (sent, waiting, failed), and the office's record is cached here separately, drawn while the real read is
  on its way, and marked as not fresh (`freshness`) so the dock can say "Loading newer messages".
*/
const CACHE = 'studio.chat.office'
const CACHE_ROWS = 60
const cached = (slug) => {
  try {
    const rows = JSON.parse(localStorage.getItem(CACHE) ?? '{}')[slug]
    return Array.isArray(rows) ? rows : undefined
  } catch {
    return undefined
  }
}
const saveCache = (slug, rows) => {
  try {
    const store = JSON.parse(localStorage.getItem(CACHE) ?? '{}')
    store[slug] = rows.slice(-CACHE_ROWS)
    const slugs = Object.keys(store)
    for (const s of slugs.slice(0, Math.max(0, slugs.length - 30))) delete store[s]
    localStorage.setItem(CACHE, JSON.stringify(store))
  } catch { /* a cache is a convenience */ }
}

/** 'fresh' once the office's record has been read on this visit, 'loading' while a read runs, 'stale' when it failed. */
const reading = new Map()
export const freshness = (slug) => (office.has(slug) && reading.get(slug) !== 'failed' ? 'fresh' : reading.get(slug) === 'failed' ? 'stale' : 'loading')

const when = (m) => {
  const v = Date.parse(String(m?.at ?? ''))
  return Number.isNaN(v) ? null : v
}
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()
const isStatusRow = (m) => typeof m.id === 'string' && m.id.startsWith('turn-') && m.pending === true

/*
  WHETHER THE OFFICE'S RECORD ALREADY HOLDS A LOCAL ROW (QA session of 7 December 2026, F36, F37, F62).

  Rows are matched by NAME first: the office's id for the person's message (`command`, which /turn answers with) and the job
  its answer belongs to. Words are the fallback for a row sent by an older page. A direct answer used to stay in this store
  for ever, flagged in flight, so every reload drew it twice; a sent message was taken off the screen whenever the office
  held the same words, even words said earlier. Now a local row is hidden only when its own copy is in what the office
  returned, and the office's copy is then what is drawn.
*/
const holds = (theirs) => {
  const said = theirs.filter((m) => m.kind === 'said')
  const byCommand = new Map(said.map((m) => [String(m.id), m]))
  const ids = new Set(theirs.map((m) => String(m.id)))
  const answered = theirs.filter((m) => m.kind !== 'said')
  const answeredJobs = new Set(answered.filter((m) => typeof m.job === 'string' && m.job !== '').map((m) => m.job))
  const answerTexts = new Set(answered.map((m) => norm(m.text)).filter((t) => t !== ''))
  const saidOf = (m) => {
    if (typeof m.command === 'string' && byCommand.has(m.command)) return byCommand.get(m.command)
    const words = norm(m.said ?? m.text)
    if (words === '') return undefined
    const t = when(m)
    // The same words, said no earlier than two minutes before this row: an older message with the same words is not it.
    return said.find((s) => norm(s.text) === words && (t === null || when(s) === null || (when(s) ?? 0) >= t - 120_000))
  }
  const has = (m) => {
    if (ids.has(String(m.id))) return true
    if (m.from === 'grant') return saidOf(m) !== undefined
    if (m.pending === true) return false // a waiting row is resolved by the ask or the job it follows, never hidden here
    if (typeof m.command === 'string') {
      const s = byCommand.get(m.command)
      if (s !== undefined && typeof s.job === 'string' && answeredJobs.has(s.job)) return true
    }
    return norm(m.text) !== '' && answerTexts.has(norm(m.text))
  }
  return { has, saidOf, answeredJobs }
}

export const thread = (slug) => {
  const theirs = office.get(slug) ?? cached(slug)
  const mine = all()[slug] ?? []
  // The prototype's invented conversations are for somebody with no session. A signed-in person (a Sample visitor included)
  // whose read has not landed or failed sees only their own messages, never another office's invented names (#426).
  if (theirs === undefined) {
    if (!session.signedIn()) return mine.length === 0 ? seeded(slug) : mine
    // Signed in and nothing read yet: only this device's own rows, never an old snapshot of the record (F40).
    return mine.filter((m) => m.inflight === true)
  }
  const { has } = holds(theirs)
  /*
    ONE ROW PER NAME (F62). Two sends of one message, or a job followed from two places, gave two rows under one id; the
    first copy wins, and the office's copy comes first. A person's message is also kept once per office command.
  */
  const seen = new Set()
  const merged = []
  for (const m of [...theirs, ...mine.filter((x) => x.inflight === true && !has(x))]) {
    const key = m.from === 'grant' && typeof m.command === 'string' ? `cmd:${m.command}` : `id:${String(m.id)}`
    if (seen.has(key)) continue
    seen.add(key)
    if (m.office === true && m.kind === 'said') seen.add(`cmd:${String(m.id)}`)
    merged.push(m)
  }
  /*
    IN TIME ORDER, ALWAYS (F36). A row with no readable time used to switch sorting off for the whole thread, and this
    device's rows were then appended after the office's: seven old answers drawn again under the newest question. A row with
    no time now takes the time of the row before it, so it keeps its place and the rest are still sorted.
  */
  let last = 0
  const keyed = merged.map((m, i) => {
    const t = when(m)
    if (t !== null) last = t
    return { m, i, t: t ?? last }
  })
  /*
    A WAITING LINE IS NEVER ABOVE THE MESSAGE IT ANSWERS (cowork session, 7 December 2026, F06). The waiting line is stamped
    with this page's clock when the message is sent; the office's copy of the message carries the office's own, slightly later,
    time. A line still waiting (pending) is about the newest turn, so it is placed after the newest thing the person said.
  */
  const lastSaid = Math.max(0, ...keyed.filter((k) => k.m.from === 'grant').map((k) => k.t))
  const order = (k) => (k.m.pending === true && k.m.from !== 'grant' ? Math.max(k.t, lastSaid) : k.t)
  const sorted = keyed.sort((a, b) => order(a) - order(b) || a.i - b.i).map(({ m }) => m)
  /*
    AN ANSWER SAYS WHAT IT ANSWERS WHEN IT IS NOT UNDER ITS QUESTION (F30). An answer that came minutes late sat under the
    next question and read as the answer to it. The office's answer carries its job, and the person's message carries the
    job it started; when the newest message above an answer is not the one it belongs to, the answer is marked `about`
    with the words it answers.
  */
  const saidByJob = new Map(
    theirs.filter((m) => m.kind === 'said' && typeof m.job === 'string' && m.job !== '').map((m) => [m.job, m]),
  )
  let above = null
  return sorted.map((m) => {
    if (m.from === 'grant') {
      above = m
      return m
    }
    const asked = typeof m.job === 'string' ? saidByJob.get(m.job) : undefined
    if (asked === undefined || above === null) return m
    const sameRow = String(above.id) === String(asked.id) || (typeof above.command === 'string' && above.command === String(asked.id))
    return sameRow ? m : { ...m, about: norm(asked.text).slice(0, 120) }
  })
}

/** Whether the office's own record is what is on screen for this project. */
export const isReal = (slug) => office.has(slug)

/*
  A conversation message, in the shape the bubble renderer already expects.

  `crewBy` matches on `staffSlug` as well as the studio's short slug, so the
  office's own vocabulary (`chief-of-staff`) needs no translation table here —
  which is the point: a second mapping would be the copy that drifts.
*/
const asBubble = (m) => ({
  id: String(m.message_id),
  // The office's own row, never written to this browser's store of local rows (F40), and which side of the turn it is.
  office: true,
  kind: m.kind === 'said' ? 'said' : 'answered',
  from: m.kind === 'said' ? 'grant' : String(m.from ?? 'the-office'),
  text: String(m.body ?? ''),
  at: String(m.at ?? ''),
  to: m.addressed_to ?? null,
  context: null,
  // Reconstructed history, not something the office watched happen (0340).
  // Rendered differently, because implying it was present would be a claim.
  backfilled: m.backfilled === true,
  surface: m.surface ?? null,
  /*
    Whether the answer actually reached him (#202).

    Null for an answer that was never a delivery — most of them, read here in
    the studio — and 'sent', 'sending' or 'failed' when it was. Kept as the
    office's own word rather than turned into a boolean: "sending" and "failed"
    are different things to say and a boolean would have to pick one of them to
    be the false case.
  */
  delivery: m.delivery ?? null,
  undelivered: Number(m.undelivered ?? 0),
  job: m.job ?? null,
  // W1c (QA 7 December 2026, 1155): the to-dos the job behind this answer made, read from the store, one chip each.
  chips: Array.isArray(m.changes) ? m.changes.filter((c) => c && typeof c.id === 'string' && typeof c.title === 'string') : [],
})

/**
 * Read one project's conversation from the office.
 *
 * Returns null when there is nothing to read — a prototype project with no id,
 * or no token — and the local thread stays in charge. Deliberately not an
 * error: the prototype is a supported way to look at this page.
 */
export async function load(slug, projectId, token) {
  if (!projectId || !token) return null
  const began = session.epoch()
  const tell = () => {
    for (const fn of listeners) {
      try { fn(slug) } catch { /* a screen that cannot redraw does not stop the thread */ }
    }
  }
  if (reading.get(slug) !== 'loading') {
    reading.set(slug, 'loading')
    if (!office.has(slug)) tell()
  }
  const failed = () => {
    reading.set(slug, 'failed')
    tell()
    return null
  }
  try {
    // A visitor reads only their own thread, never the office's ordinary conversation (which is empty for a sample).
    const url = session.isSample()
      ? `${API()}?section=sample_conversation&id=${encodeURIComponent(projectId)}&visitor=${encodeURIComponent(session.visitorId())}`
      : `${API()}?section=conversation&id=${encodeURIComponent(projectId)}`
    const r = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    })
    noteServerDate(r)
    if (!r.ok) return failed()
    const body = await r.json()
    if (began !== session.epoch()) return null
    if (!Array.isArray(body.data)) return failed()
    const rows = body.data.map(asBubble)
    office.set(slug, rows)
    reading.set(slug, 'fresh')
    saveCache(slug, rows)
    /*
      WHAT THE OFFICE NOW HOLDS IS TAKEN OFF THIS DEVICE'S LIST, AND NOTHING ELSE IS (F32, F37).

      Before, every row in flight whose words the office held was removed, including the waiting row of a message whose send
      was still running: the answer then had no row to land in, and the waiting line vanished with nothing in its place. Now:
      - a sent message, a finished answer or a copied output goes once the office holds its own copy (by name, else words);
      - a waiting row that is being asked right now is left to that ask;
      - a waiting row left by an earlier visit goes once the office holds the message, and the job that message started is
        followed, so its status line and answer come back from the office;
      - one the office does not hold, sent on an earlier visit, is sent again under the name it was first given (CHT-01), so
        the office files it once. A message sent on THIS visit is never re-sent from here: its own request is still running.
    */
    const { has, saidOf, answeredJobs } = holds(rows)
    const keep = []
    const lost = []
    const jobs = []
    for (const m of all()[slug] ?? []) {
      if (m.inflight !== true) continue
      if (isStatusRow(m)) {
        const j = m.id.slice('turn-'.length)
        // A finished job's line, left showing because the record could not be read when it finished: the record is read now.
        if (settledJobs.has(j) && !following.has(j)) continue
        keep.push(m)
        jobs.push(j)
        continue
      }
      if (m.pending === true && typeof m.said === 'string' && m.said !== '') {
        if (typeof m.messageId === 'string' && asking.has(m.messageId)) {
          keep.push(m)
          continue
        }
        const s = saidOf(m)
        if (s !== undefined) {
          if (typeof s.job === 'string' && s.job !== '') jobs.push(s.job)
          continue
        }
        keep.push(m)
        if (m.bad !== true && m.visit !== SESSION) lost.push(m.id)
        continue
      }
      if (has(m)) continue
      keep.push(m)
    }
    write(slug, keep)
    for (const id of lost) void retry(slug, id, token)
    resumeInFlight(slug, rows, token, jobs, answeredJobs)
    return thread(slug)
  } catch {
    return failed()
  }
}

/*
  A4. An acknowledgement that the team has the request is not stored anywhere, so a reload lost it while the work was still
  running. The thread already says which messages started a job, so a recent one whose job has not finished is followed
  again on load, and its waiting line (the acknowledgement) comes back from the office's own status. A job that has
  finished is remembered and never followed again, so a reload cannot loop. A job whose answer the record already holds is
  not followed at all: there is nothing left to wait for.
*/
const settledJobs = new Set()
const resumeInFlight = (slug, rows, token, extra = [], answered = new Set()) => {
  const cutoff = Date.now() - 60 * 60 * 1000
  const recent = rows
    .filter((r) => r.kind === 'said' && typeof r.job === 'string' && r.job !== '' && (when(r) ?? 0) >= cutoff)
    .map((r) => r.job)
    .filter((j) => !answered.has(j))
  const jobs = [...new Set([...recent.slice(-5), ...extra])].filter((j) => j !== '' && !settledJobs.has(j))
  for (const j of jobs) void follow(slug, j, token)
}

/*
  WHO IS TOLD WHEN THE THREAD CHANGES (stress test of 23 November 2026). An answer that arrived after a reload was written to the
  thread, but no screen was told, so it appeared only when the panel was closed and reopened. Every write now tells the listeners
  which project changed; the dock redraws from that.
*/
const listeners = new Set()
export const onThreadChange = (fn) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

const write = (slug, messages) => {
  try {
    const store = all()
    // Only this device's own rows: the office's record is the office's, and a snapshot of it here went stale (F40).
    // A failed turn's last word is kept a day; it is this device's note, and the record does not hold it.
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000
    store[slug] = messages
      .filter((m) => m.office !== true && m.seeded !== true)
      .filter((m) => !(typeof m.id === 'string' && m.id.startsWith('turn-failed-') && (when(m) ?? Date.now()) < dayAgo))
      .slice(-200) // a thread is not an archive
    localStorage.setItem(KEY, JSON.stringify(store))
  } catch { /* not fatal — the thread is a convenience, not the record */ }
  for (const fn of listeners) {
    try {
      fn(slug)
    } catch { /* a screen that cannot redraw does not stop the thread */ }
  }
}

export const clear = (slug) => write(slug, [])

/*
  Who answers.

  Routing on the context item first, because it is the strongest signal: a
  question about a contact is Ruby's. Words are the fallback. Claire takes
  anything unclaimed, which is what a chief of staff is for.

  Once an attachment carries its asset's provenance, a question about something
  the team made should go to whoever made it — but the attachment carries only
  kind, id and title today, so that rule would be a branch that never fires.
*/
const ROUTE = [
  [/\b(cost|price|budget|invoice|revenue|number|forecast)\b/i, 'daniel'],
  [/\b(research|compare|source|paper|find out|look into)\b/i, 'emma'],
  [/\b(write|draft|copy|email|one.?pager|post|newsletter)\b/i, 'oliver'],
  [/\b(risk|check|review|quality|proof)\b/i, 'grace'],
  [/\b(client|lead|prospect|outreach|growth|pipeline)\b/i, 'ruby'],
  [/\b(schedule|calendar|set up|organise|organize|book)\b/i, 'marcus'],
  [/\b(strategy|positioning|plan|direction)\b/i, 'tom'],
]

/**
 * Who this is for.
 *
 * An explicit addressee wins over every guess, which is #26's whole point:
 * routing by keyword is a guess and *"ask Emma"* is an instruction. The
 * keywords stay as the fallback for when Grant has not chosen — he usually has
 * not, and making him choose every time would be worse than guessing.
 *
 * `to` is a studio short name (`emma`), not a staff slug (`research-lead`).
 * The translation happens once, at the edge, in `staffSlug` below — the same
 * reason `crewBy` exists.
 */
export function routeTo(text, context, to) {
  if (to !== undefined && to !== null && to !== '' && to !== 'everyone') return to
  if (context?.kind === 'contact') return 'ruby'
  for (const [re, who] of ROUTE) if (re.test(text)) return who
  return 'claire'
}

/*
  Nothing is invented while we wait (#215).

  This used to be `replyText`, which composed a sentence in an agent's voice -
  *"Taking that on for this project. It will show up in Team as soon as there
  is something to look at."* - and wrote it into the thread the instant the
  send button was pressed, attributed to a person picked by keyword, before
  anything had been asked of anybody.

  Grant's report of it: *"a message can be sent and get no reply for minutes,
  with no state shown."* He is describing exactly this. He DID get a reply -
  immediately, confident, and made up - so nothing on screen ever said the
  request was still in the air. The fabrication was the reason the waiting was
  invisible.

  It is also the office's first invariant leaking into the interface. The
  backend spent a whole certification campaign learning not to claim what it
  had not done; the dashboard was doing it in the composer.

  So the placeholder is a STATE, not a message. It says which of four things is
  true - sending, waiting, answered, failed - and it says nothing else.
*/

/** The moment a request was handed over, for the waiting row to count from. */
const startedAt = () => serverNow()

/*
  Where a typed message goes (#103).

  The same endpoint the voice call's typing box uses, and the same one Claire's
  own tool uses — because they are the same thing: something was said, and the
  office answers or takes it on. Two implementations would drift, and the one
  that drifted would be this one, which is the one nobody reads the logs of.

  §5 of the master spec: a channel adapter may only TRANSLATE. It writes to the
  canonical layer and asks; it never decides. `/voice/turn` is that layer, so
  this posts to it rather than working anything out for itself.
*/
/**
 * The studio's short name, as the office's staff slug.
 *
 * `crewBy` already holds the mapping — the roster carries `slug` (the short
 * name the studio uses, "emma") and `staffSlug` (the office's, "research-lead")
 * — so this reads it rather than keeping a second copy that can drift. #46's
 * rule: before inventing one, check whether the office already has it.
 *
 * Returns null for "everyone" and for anything unrecognised. Null means "the
 * office decides", which is the correct outcome for both: nobody was named, so
 * the Chief of Staff takes it.
 */
const staffSlug = (short) => {
  if (short === undefined || short === null || short === '' || short === 'everyone') return null
  const found = CREW.find((c) => c.slug === short)
  return found?.staffSlug ?? found?.slug ?? null
}

const API = () => HQ_API
/*
  WHERE A TURN GOES. Derived from the gateway, with an override, because the
  experiment runs its own copy of both under different slugs (ADR-0043) and
  a regex anchored on `/hq-api` quietly returns the GATEWAY url when the slug
  is `hq-api-basecamp` -- so every turn would have been posted to the wrong
  function with no error to read.

  That derivation lives in `backend.js` now, with the rest of them, so there is
  one base and no second place to drift.
*/
const TURN = () => VOICE

/**
 * Where the voice surface lives, for anything that needs it besides a turn.
 *
 * Exported rather than re-derived by the caller: the basecamp voice note posts
 * a recording to `/note` on this same function, and two derivations of one
 * endpoint is the shape 0310 was spent undoing.
 */
export const endpoint = () => TURN()

/**
 * The project a thread belongs to, as the office knows it: its id (#373).
 *
 * Every caller already names the thread it writes into by slug, and the page
 * reads that thread back by the project's id (`load`). The office was never
 * told, so it had to guess where a message belonged and often filed it under
 * Unnamed, where its answer never appeared in the project it was sent from.
 * Only a real office id is ever sent: an example project has none, and a
 * value that is not an id would be a claim the office cannot check.
 */
export const projectIdOf = (slug) => {
  const id = PROJECTS.find((p) => p.slug === slug)?.id
  return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
    ? id
    : undefined
}

/**
 * One id per page visit. It is the DEDUPE and containment identity of a turn, not the conversation: the office derives
 * the conversation (person + office + project) from the verified login, so a reload, a second tab or another device
 * keeps the thread (H1). Do not store this or send anything else as an identity; the shape is pinned by check:voice-sessions.
 */
const SESSION = `s${Math.random().toString(36).slice(2, 12)}`

/**
 * A name for ONE user message, minted when it is sent and kept for any retry of that same message (a retry after a
 * timeout is the same message; the same words typed again later are a new one with a new name). Plain characters and
 * bounded, because the office checks the shape and ignores anything else; it carries no meaning of its own, and the
 * office scopes it to the signed-in person, office and project, so it needs no secrecy.
 */
export function newMessageId() {
  let r = ''
  try {
    r = globalThis.crypto.randomUUID().replace(/-/g, '')
  } catch {
    r = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)
  }
  return `m${Date.now().toString(36)}${r}`.slice(0, 64)
}

/*
  THE SAME WORDS SENT AGAIN WHILE THE FIRST IS STILL GOING OUT ARE ONE MESSAGE (QA round of 2 December 2026, B4-28).
  "Add a to-do: call the caterers by Friday" was filed three times in 0.7 s from one visit, each with its own message id, so
  the office rightly treated them as three commands (the same words under two message ids ARE two commands, a proven rule).
  The repeat is stopped here, where it starts: a second send of identical words to the same project within three seconds,
  while the first is still in flight, adds nothing and asks nothing.
*/
const ECHO_MS = 3_000
const lastSend = new Map()
const asking = new Set()

export function send(slug, text, context, to, also = []) {
  const prev = lastSend.get(slug)
  if (
    prev !== undefined && prev.text === text && Date.now() - prev.at < ECHO_MS &&
    thread(slug).some((m) => m.id === prev.rowId && m.pending === true)
  )
    return thread(slug)
  const now = new Date(serverNow()).toISOString()
  const mine = {
    id: `m${Date.now()}`, from: 'grant', text, at: now,
    context: context ? { kind: context.kind, id: context.id, title: context.title } : null,
    // Recorded on the message, not only on the composer, so the thread shows
    // who each thing was asked of after the composer has moved on (#26).
    to: to ?? null,
    // And who else was asked (#26). On the message, so the thread can say
    // "Emma, with Daniel" after the composer has moved on — the Issue asks
    // for the choice to be visible before sending AND to travel with it.
    also: Array.isArray(also) ? also : [],
    // Cleared the moment the office's own copy arrives (#192).
    inflight: true,
  }
  /*
    The local guess stays, as the thing on screen WHILE the office is asked.

    It is marked pending, which is what draws the "no team behind this yet"
    note. That note is now a lie only until the answer lands, and it is
    replaced by the real one — rather than being the whole of the feature,
    which is what it was.
  */
  /*
    The waiting row carries everything a retry needs.

    `said`, `context` and `to` are kept on it because a failure is the one
    moment the composer has already been cleared - #197 clears the draft on
    send, correctly - so without them the only copy of what Grant typed would
    be the bubble above, as escaped HTML. Retry has to resend the words, not a
    reconstruction of them.
  */
  const who = routeTo(text, context, to)
  const back = {
    id: `m${Date.now() + 1}`, from: who, text: '',
    at: now, pending: true, inflight: true,
    waiting: 'sending', since: startedAt(),
    said: text, to: to ?? null,
    // The person's own row above it, which is given the office's id for the message when /turn answers (F37).
    mineId: mine.id,
    // This message's own name, minted once HERE and reused by every retry, so the office files a replay of it once.
    // The visit it was sent from travels with it: the office keys a turn on both.
    messageId: newMessageId(), visit: SESSION,
    /*
      WHETHER A SLOW TURN MAY BE ASKED AGAIN (#375 item 2). A person's door files a replay of this message once (the voice
      function keys the turn on `messageId`), so asking again while the office is slow is the same request, never a second
      job. A Sample visitor's door (`sample_say`) names every call afresh and cannot tell a replay, so asking again would
      be a second job and a second of their few questions: a slow visitor's turn is left to finish. A failed one, which
      never reached the office, can still be tried again.
    */
    askAgain: !session.isSample(),
    // And who else was asked, or a retry sends the request to fewer people
    // than the first attempt did (#375).
    also: Array.isArray(also) ? also : [],
    context: context ? { kind: context.kind, id: context.id, title: context.title } : null,
  }
  const next = [...thread(slug), mine, back]
  write(slug, next)
  lastSend.set(slug, { text, at: Date.now(), rowId: back.id })
  return next
}

/**
 * Ask the office, and replace the placeholder with what it actually said.
 *
 * Separate from `send` so the message appears instantly and the round trip
 * happens behind it: a composer that waits for the network before showing what
 * you typed feels broken even when it is fast.
 *
 * A failure leaves the placeholder and says why on it. The alternative — an
 * empty thread and a thrown error — loses what you wrote.
 */
/**
 * How long the studio waits before it says so, in milliseconds.
 *
 * Not a cancellation - the office may still be working, and a turn that takes
 * two minutes has happened. It is the point at which silence stops being
 * informative and the page owes Grant a sentence. #211's rule, on the surface
 * he is looking at: anything that can end with no answer has to say so
 * somewhere he looks.
 */
const PATIENCE = 90_000

/** Move a waiting row to its next state, in place, without disturbing the rest. */
function mark(slug, id, patch) {
  const next = thread(slug).map((m) => (m.id === id ? { ...m, ...patch } : m))
  write(slug, next)
  return next
}

/**
 * The row an ask answers: the one named, else the last.
 *
 * "The last row" was the only rule, and a retry broke it (3 December 2026, chat-dock-browser): a job's progress row
 * (`turn-<job>`, written by `follow`) is re-appended at the end on every status read, so it could land after the failed
 * row `retry` had just moved there. The ask then took the progress row as the message: no name on it, so a fresh one was
 * minted and the office filed the replay as a SECOND message, and the failed row stayed on "sending" for ever.
 */
const waitingRowOf = (slug, rowId) =>
  typeof rowId === 'string' && rowId !== ''
    ? thread(slug).find((m) => m.id === rowId)
    : thread(slug).at(-1)

/** One ask per message at a time: the echo `send` refused leaves the same waiting row last, and it is not asked twice. */
export async function ask(slug, text, context, token, to, also, onState, rowId) {
  const key = waitingRowOf(slug, rowId)?.messageId
  if (typeof key === 'string' && key !== '') {
    if (asking.has(key)) return thread(slug)
    asking.add(key)
  }
  try {
    return await askOnce(slug, text, context, token, to, also, onState, rowId)
  } finally {
    if (typeof key === 'string') asking.delete(key)
  }
}

async function askOnce(slug, text, context, token, to, also, onState, rowId) {
  // The waiting row carries the message's name and the visit it was first sent from (a retry reuses both, so the
  // office sees the same message). A row with none (a direct ask) gets a fresh name for this attempt.
  const waitingRow = waitingRowOf(slug, rowId)
  const pendingId = waitingRow?.id
  const messageId =
    typeof waitingRow?.messageId === 'string' && waitingRow.messageId !== ''
      ? waitingRow.messageId
      : newMessageId()
  const visit =
    typeof waitingRow?.visit === 'string' && /^s[a-z0-9]{1,10}$/.test(waitingRow.visit)
      ? waitingRow.visit
      : SESSION
  /*
    Sending, then waiting.

    Two states rather than one spinner, because they fail differently and a
    person reads them differently: still sending is a network you can retry in
    a second, waiting is a team that has your request. The flip happens when
    the request has been handed to the browser and we are on the awaiting side
    of it - which is the only honest place to draw the line from here.
  */
  let settled = false
  const tell = (patch) => {
    /*
      A timer that fires after the answer has landed must do NOTHING.

      Both of these are set before the request goes out and the request can beat
      them: a fast reply arrives in 200ms, the row becomes the answer, and then
      the 400ms timer marks that answer as "thinking" and the thread shows a
      spinner over a finished reply for ever. The first run of this code did
      exactly that and `verify:chat` reported it as "STILL WAITING AFTER THE
      ANSWER LANDED", which is the check earning its place.

      Clearing the timers is not enough on its own - one of them can already be
      on the queue when the answer resolves - so the flag is what actually
      decides, and the clears are the tidy-up.
    */
    if (settled) return
    mark(slug, pendingId, patch)
    if (typeof onState === 'function') onState()
  }
  const late = setTimeout(() => { tell({ waiting: 'slow' }) }, PATIENCE)
  const soon = setTimeout(() => { tell({ waiting: 'thinking' }) }, 400)

  let reply = null
  try {
    /*
      NO OFFICE NAMED IS A STATE, AND IT IS NOT A NETWORK FAILURE.

      `backend.js` returns the empty string when nothing has told this
      deployment which office it belongs to (ADR-0048), and posting to
      `''/turn` is not an error -- it resolves against the page's own origin
      and asks Vercel for a conversation. `office.js` asks first for the same
      reason; this is the other door and it was left open, which
      `verify:talk` found by reporting "nothing reached the office" about a
      page that had nowhere to reach.
    */
    if (TURN() === '') throw new Error(UNCONFIGURED)
    /*
      A SAMPLE VISITOR ASKS THROUGH THE OFFICE'S OWN DOOR FOR VISITORS, not the voice function. `/turn` speaks as a person
      and refuses a guest by design (a realtime or spoken turn is a metered thing); `sample_say` is rate-limited, files the
      question in the visitor's own thread, and answers with the job to follow, the same way a delegated turn does.
    */
    const guest = session.isSample()
    const r = await fetch(guest ? API() : `${TURN()}/turn`, {
      method: 'POST',
      /*
        A MESSAGE SURVIVES A RELOAD (cowork round, 30 November). A reload within a second of sending cancelled this request, so
        the office never created the job, yet the local thread still showed the message as sent. `keepalive` lets the browser
        finish the request after the page has gone. A chat message is far below the 64 KB limit that keepalive imposes.
      */
      keepalive: true,
      headers: { Authorization: `Bearer ${token ?? ''}`, 'Content-Type': 'application/json' },
      /*
        `to` is the studio's short name; the office wants a staff slug.

        Translated here rather than sent raw, because §5 says an adapter may
        only TRANSLATE — and turning "emma" into "research-lead" is exactly
        that. What it must not do is decide: an unrecognised name is sent as
        nothing at all rather than being quietly rerouted, so the office's own
        router handles it and says why.

        "everyone" sends nothing, deliberately. With no addressee the Chief of
        Staff takes it, and #65 gave her real delegation — so asking the whole
        team is one answer from Claire naming who she brought in, rather than
        eight near-identical replies, which is #26's fourth criterion.
      */
      /*
        `also` goes as slugs, translated the same way `to` is, and an
        unrecognised name is simply not sent — §5 again: an adapter may
        translate and may not decide. 0410's trigger is what drops a name that
        is real here and retired in the office, and the office says so.
      */
      body: JSON.stringify(
        guest
          ? {
              action: 'sample_say',
              args: { p_project_id: projectIdOf(slug), p_text: text, p_visitor: session.visitorId() },
            }
          : {
              said: text,
              // D8: typed in Team HQ, so the office records it as "teamhq", not "voice" (the same endpoint serves both).
              typed: true,
              session: visit,
              message: messageId,
              // The thread's project, so the office files it there and nowhere else.
              project: projectIdOf(slug),
              to: staffSlug(to),
              also: (Array.isArray(also) ? also : [])
                .map((x) => staffSlug(x))
                .filter((x) => x !== null && x !== undefined && x !== ''),
            },
      ),
    })
    const body = await r.json()
    /*
      A TOKEN THE OFFICE WILL NOT ACCEPT IS NOT A NETWORK PROBLEM.

      This threw the server's own word - "unauthorized" - straight at the
      person, which is both meaningless and unrecoverable: the stale token
      stayed in the browser, so every following message failed the same way
      with the same word.

      `office.js` has always handled 401 properly, by clearing the token and
      saying what to do about it. The conversation goes to a different
      endpoint and had its own fetch, so it never learned. It says the same
      thing now, and clears the same token, which puts the page back into the
      signed-out state that offers a way in.

      AND IT HAS TO CLEAR BOTH. The sentence above was written when `hq.token`
      was the only credential a browser held. A person signs in with their own
      SESSION now, and clearing the legacy key alone left a dead session in
      storage -- so the page went on believing it was signed in, every message
      failed identically, and the way back in was never offered. Exactly the
      defect this block exists to fix, unfixed for the architecture that
      replaced it. `office.js` clears both for the same reason: either could
      be the thing the office refused.
    */
    if (r.status === 401) {
      session.forget()
      try {
        localStorage.removeItem('hq.token')
      } catch {
        /* Private window: nothing to clear, and the message still stands. */
      }
      throw new Error('This browser is not signed in to the office. Sign in and try again.')
    }
    if (guest) {
      // The gateway answers a refusal as { error, message } and a done thing as { result }. A limit says so in words.
      const said = body.result ?? body
      if (!r.ok || said.ok !== true) {
        // Already a sentence for a person (a limit, or "create your own office"): shown as it is, not as a network fault.
        throw Object.assign(new Error(said.error ?? body.message ?? `the office returned ${r.status}`), { plain: true })
      }
      reply = {
        text: 'Your question is with the sample team. The answer will appear here in a moment.',
        did: 'delegated',
        job: said.job ?? null,
      }
    } else {
      if (!r.ok) throw new Error(body.error ?? `the office returned ${r.status}`)
      reply = { text: body.speak, did: body.did, job: body.job_id ?? null, command: typeof body.command_id === 'string' ? body.command_id : null }
    }
  } catch (e) {
    reply = { text: e.plain === true ? e.message : `I could not reach the office: ${e.message}`, failed: true }
  }
  settled = true
  clearTimeout(late)
  clearTimeout(soon)

  /*
    The waiting row becomes the answer, or becomes a failure that can be tried
    again.

    `said`, `to` and `context` survive on a failed row and are dropped from a
    successful one - a retry button on an answer would be a control that means
    nothing, and #59's rule is that a control that cannot help should not be
    drawn.
  */
  /*
    THE ANSWER ALWAYS HAS A ROW TO LAND IN (F32). The waiting row is looked up in this device's own rows; when it is gone (an
    older page's reload took it), the result is added at the end rather than dropped, so a turn never ends with nothing on
    screen. The person's message and the result both carry the office's id for the message (`command`), which is how the
    office's copies of them are recognised later, by name (F36, F37).
  */
  const command = typeof reply.command === 'string' && reply.command !== '' ? reply.command : undefined
  const resultOf = (m) => {
    if (reply.failed === true) {
      return { ...m, text: reply.text, pending: false, bad: true, waiting: 'failed' }
    }
    /*
      SAID ONCE (cowork session, 7 December 2026, F06). A request the team has taken came back with the voice door's spoken
      sentence ("It takes a few minutes. The answer will appear in your project's chat and on its Team page…"), drawn as
      Claire's message, and the status line that follows the job said the same thing again underneath it. In a typed
      conversation the waiting row becomes that status line itself: one line, in the office's own words, removed the moment
      the answer lands. Its clock keeps counting from when the message was sent (F14): it is the same wait.
    */
    if (reply.did === 'delegated' && typeof reply.job === 'string' && reply.job !== '') {
      return {
        id: `turn-${reply.job}`, from: 'the-office', at: m.at, inflight: true, pending: true,
        waiting: 'queued', say: statusWords({ state: 'queued' }),
        since: typeof m.since === 'number' ? m.since : serverNow(), job: reply.job, command,
      }
    }
    const { said, ...rest } = m
    void said
    return {
      ...rest, text: reply.text, pending: false, bad: false, waiting: null,
      delegated: reply.did === 'delegated', command, job: reply.job ?? null,
    }
  }
  const local = all()[slug] ?? []
  const mineId = waitingRow?.mineId
  let found = false
  const next = local.map((m) => {
    if (command !== undefined && mineId !== undefined && m.id === mineId) return { ...m, command }
    if (m.id !== pendingId) return m
    found = true
    return resultOf(m)
  })
  if (!found) next.push(resultOf({ id: pendingId ?? `m${Date.now()}`, from: 'the-office', at: new Date(serverNow()).toISOString(), inflight: true }))
  write(slug, next)
  /*
    A turn that was put to the team is not finished when the page says so. The acknowledgement is all the office can say
    at once; the answer is written minutes later by somebody else, and until now it only reached a person who happened to
    open the Chat tab. Follow the job and bring the answer into this conversation (see `follow`).
  */
  /*
    Any job the reply names is followed, not only a delegated one (stress test of 23 November 2026). A direct answer can still start a
    job whose answer is written a few minutes later; when only delegations were followed, that answer reached the page only on a
    later reload, and the dock never showed it.
  */
  if (typeof reply.job === 'string' && reply.job !== '') {
    void follow(slug, reply.job, token, onState)
  }
  return next
}

/*
  FOLLOWING A TURN THE TEAM IS WORKING ON.

  Team Chat acknowledged "I have put that to the team ... the answer will be on the Team page" and then went silent: the
  answer, written minutes later, was never in the conversation unless the Chat tab was opened and the office's record
  re-read, and nothing said whether anybody was working on it, whether it was stuck, or whether it had failed.

  `turn_status` is derived from the jobs and outputs themselves (migration 0874): which of queued, working, waiting, needs
  you, done or failed the work is in, who holds a live job, and the words written so far. This asks it every few seconds,
  shows exactly that in a row of the thread, and when the work is finished removes the row and reads the office's record,
  which holds the answer in the conversation like every other message. Nothing is shown that the office did not report: no
  plan, no reasoning, and no guess at how long it will take.

  A failed read changes nothing on screen. It is neither "working" nor "failed", so it is neither said.
*/
const following = new Set()
/*
  WHAT THE WORK CHANGED IS SHOWN WHEN IT FINISHES (cowork session, 7 December 2026, F07). "Chase the caterers" was filed by
  the team from the chat, the answer said so, and the open project's To-dos and Card Table did not show it until a reload:
  finishing a job re-read the conversation and nothing else. The page registers what to re-read here (app.js), so a task, a
  document or a date the team made appears with the answer.
*/
const settledHooks = new Set()
export const whenWorkSettles = (fn) => {
  if (typeof fn === 'function') settledHooks.add(fn)
}
const STATUS_EVERY = 3_000
// Half an hour: a team turn has taken more than eight minutes, and its answer then reached nobody (QA, R15 and R16).
const FOLLOW_FOR = 30 * 60_000

const statusWords = (st) => {
  const names = Array.isArray(st.working) ? st.working.filter((n) => typeof n === 'string' && n !== '') : []
  const who = names.length === 0 ? '' : names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
  switch (st.state) {
    case 'queued':
      // The acknowledgement (A4): the same words the office gave when the request was taken.
      return 'I have put that to the team. Nobody has picked it up yet, and the answer will appear here.'
    case 'working':
      return who === '' ? 'The team is working on it.' : `${who} ${names.length === 1 ? 'is' : 'are'} working on it.`
    case 'waiting':
      return st.waiting_on ? `Waiting: ${st.waiting_on}` : 'Waiting on something before it can go on.'
    case 'needs_you':
      return 'It needs something from you. Look under Needs you.'
    default:
      return 'The team has it.'
  }
}

export async function follow(slug, job, token, onState) {
  if (following.has(job) || !token) return
  following.add(job)
  const began = session.epoch()
  const rowId = `turn-${job}`
  const upsert = (row) => {
    const rest = (all()[slug] ?? []).filter((m) => m.id !== rowId)
    write(slug, row === null ? rest : [...rest, row])
    if (typeof onState === 'function') onState()
  }
  /*
    ONE HONEST LINE THAT ONLY MOVES FORWARD (QA session of 7 December 2026, F14, F16, W1b). The line flipped between
    "Claire is working on it" and "Nobody has picked it up yet" every half minute, and its clock went back to nought, because
    every status read replaced the row with a new one and a lead's child jobs read as queued again. Now the line never steps
    back to an earlier state than one it has shown (queued, then working, then waiting or needs you), and its clock counts
    from when the message was sent, whatever the reads say.
  */
  const RANK = { queued: 0, working: 1, waiting: 2, needs_you: 2 }
  const existing = () => (all()[slug] ?? []).find((m) => m.id === rowId)
  let best = typeof existing()?.waiting === 'string' ? (RANK[existing().waiting] ?? 0) : -1
  const pid = () => PROJECTS.find((x) => x.slug === slug)?.id
  const STATUS_SLOWER = 6_000
  const STATUS_SLOWEST = 15_000
  const started = Date.now()
  const until = started + FOLLOW_FOR
  try {
    while (Date.now() < until) {
      const age = Date.now() - started
      await new Promise((ok) => setTimeout(ok, age < 60_000 ? STATUS_EVERY : age < 5 * 60_000 ? STATUS_SLOWER : STATUS_SLOWEST))
      if (began !== session.epoch()) return
      let st = null
      try {
        const r = await fetch(`${API()}?section=turn_status&id=${encodeURIComponent(job)}`, {
          headers: { Authorization: `Bearer ${token}` },
        })
        if (r.ok) st = (await r.json()).data ?? null
      } catch {
        st = null
      }
      if (st === null || typeof st.state !== 'string') continue
      // F55: a turn stopped from this chat says so where it was waiting, and nothing more is followed (1154).
      if (st.state === 'stopped') {
        settledJobs.add(job)
        const prev = existing()
        upsert({
          id: `turn-stopped-${job}`, from: 'the-office', at: prev?.at ?? new Date(serverNow()).toISOString(), job,
          text: 'Stopped, as you asked. Nothing more will be done on this request.',
          pending: false, bad: false, waiting: null, inflight: true, command: prev?.command,
        })
        return
      }
      if (st.state === 'done' || st.state === 'failed') {
        settledJobs.add(job)
        // What the work changed is re-read at once (F07); the answer is waited for below, a little longer if need be.
        for (const fn of settledHooks) {
          // A hook that fails, at once or later, must not stop the next one or reach the console as unhandled.
          void Promise.resolve()
            .then(() => fn(slug, st.state))
            .catch(() => {})
        }
        await settle(slug, job, token, st, pid, rowId)
        if (typeof onState === 'function') onState()
        return
      }
      const rank = RANK[st.state] ?? 0
      const prev = existing()
      if (rank < best && prev !== undefined) continue
      best = Math.max(best, rank)
      upsert({
        id: rowId, from: 'the-office', at: prev?.at ?? new Date(serverNow()).toISOString(), inflight: true, pending: true,
        waiting: st.state, say: statusWords(st), job, command: prev?.command,
        since: typeof prev?.since === 'number' ? prev.since : Date.parse(String(st.asked_at ?? '')) || serverNow(),
      })
    }
    /*
      Still not finished after half an hour: the line says so plainly instead of vanishing or spinning for ever (F16).
    */
    const prev = existing()
    if (prev !== undefined) {
      upsert({ ...prev, say: 'Still not finished after half an hour. The answer will appear here when it is written; Activity shows what the team is doing.' })
    }
  } finally {
    following.delete(job)
  }
}

/*
  A FINISHED TURN'S WAITING LINE GOES ONLY WHEN SOMETHING TAKES ITS PLACE (F16, F30, F32).

  The line used to be removed first and the record read after; when that read failed or did not yet hold the answer, the
  turn ended with nothing on screen, and the answer appeared only after a reload. Now the record is read (a few times, a few
  seconds apart, if the answer is not in it yet); the answer the status itself reported is drawn under the office's own ids
  meanwhile, so the record's copy replaces it without a second row; and a turn that ends with no answer at all gets a last
  word saying so. The waiting line is removed in the same write that adds what replaces it.
*/
async function settle(slug, job, token, st, pid, rowId) {
  const outputs = Array.isArray(st.outputs) ? st.outputs : []
  const answerIn = (rows) =>
    rows !== null &&
    rows.some(
      (m) =>
        m.kind === 'answered' &&
        (m.job === job || outputs.some((o) => String(o.id) === String(m.id))),
    )
  let rows = null
  for (let i = 0; i < 4; i += 1) {
    // A project with no office id (the prototype) has no record to read: what the status holds is all there is.
    const id = pid()
    const loaded = id ? await load(slug, id, token) : null
    rows = !id ? [] : loaded === null ? null : (office.get(slug) ?? null)
    if (st.state === 'failed' || answerIn(rows) || (rows !== null && outputs.length === 0 && i >= 1)) break
    await new Promise((ok) => setTimeout(ok, 3_000))
  }
  const rest = (all()[slug] ?? []).filter((m) => m.id !== rowId)
  const now = new Date(serverNow()).toISOString()
  const add = []
  if (st.state === 'failed') {
    add.push({
      id: `turn-failed-${job}`, from: 'the-office', at: now, job,
      text: 'The team could not finish that. Nothing was lost: what you asked is recorded. You can ask again.',
      pending: false, bad: true, waiting: null, inflight: true,
    })
  } else if (!answerIn(rows)) {
    if (outputs.length > 0) {
      for (const o of outputs) {
        add.push({
          id: String(o.id), from: String(o.who ?? 'the-office'), at: String(o.at ?? now), job,
          text: String(o.body ?? ''), pending: false, bad: false, waiting: null, inflight: true,
        })
      }
    } else if (rows !== null) {
      add.push({
        id: `turn-silent-${job}`, from: 'the-office', at: now, job,
        text: 'The team finished this without writing an answer here. Activity shows what was done.',
        pending: false, bad: false, waiting: null, inflight: true,
      })
    } else {
      // The record could not be read at all: the line stays, saying what is true, and the next read brings the answer.
      const prev = (all()[slug] ?? []).find((m) => m.id === rowId)
      if (prev !== undefined) {
        write(slug, [...rest, { ...prev, say: 'Finished. The answer could not be fetched just now; it will appear when the office answers.' }])
        return
      }
    }
  }
  write(slug, [...rest, ...add])
}

/**
 * Send the same words again (#215).
 *
 * Grant asked for Retry by name. It rewrites the failed row back to sending
 * rather than appending a second question, because he asked once - a thread
 * that grows a duplicate every time the network hiccups is a worse record than
 * one that says a request took two attempts.
 */
export async function retry(slug, id, token, onState) {
  const row = thread(slug).find((m) => m.id === id)
  if (row === undefined || typeof row.said !== 'string' || row.said === '') return thread(slug)
  // A slow turn is still with the office. Only a door that files a replay once may be asked again (#375 item 2, above).
  if (row.waiting === 'slow' && (row.askAgain === false || session.isSample())) return thread(slug)
  mark(slug, id, { waiting: 'sending', bad: false, pending: true, text: '', since: startedAt() })
  if (typeof onState === 'function') onState()
  /*
    `ask` keys on the LAST row in the thread, which is what a fresh send always
    is. A retry is not: the failed row may have anything after it. So the row is
    moved to the end first, which also puts the retry where a person looks for
    it - at the bottom, with the newest thing.
  */
  const moved = [...thread(slug).filter((m) => m.id !== id), thread(slug).find((m) => m.id === id)]
  write(slug, moved.filter((m) => m !== undefined))
  /*
    Every argument in its own slot (#375). This once passed `onState` where
    `ask` takes `also`, so a retry asked fewer people than the first attempt
    and never redrew while it waited.
  */
  // And the row by name: a progress row can be appended after it while this runs (see waitingRowOf).
  return ask(slug, row.said, row.context ?? null, token, row.to ?? undefined, row.also ?? [], onState, id)
}
