/*
  PROJECT-WIDE FIND: the providers.

  Grant, 4 October 2026: search as many real stores as can be searched safely -
  documents, tasks, chats, Post-its, calendar events, saved web pages, sources,
  agent research - and never fabricate a result. Each store is a PROVIDER: a
  small function from a query to hits. The page's search and the command
  palette both ask the same list, so the next store somebody wires in appears in
  both and there is no second place that knows what can be searched.

  A hit is { kind, project, title, excerpt, who, when, to, open? }. `to` is
  where the press goes; `open` names the record to open once there.

  What is searched is what this browser already holds (the studio payload, the
  calendar's loaded window, the Post-its, the loaded conversation) plus whatever
  the office adds through the `project_search` section. It is not a claim about
  what exists anywhere else, and the page says so.
*/

import { canWrite, read } from '../office.js'
import * as grid from './layout.js'

const at = (p) => p

const norm = (...bits) =>
  bits
    .filter((b) => b !== undefined && b !== null && b !== '')
    .join(' ')
    .toLowerCase()

/** Is every word of the query in the haystack. */
export const matches = (q, ...bits) => {
  const words = String(q).trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return false
  const hay = norm(...bits)
  return words.every((w) => hay.includes(w))
}

/*
  A RESULT IS PLAIN WORDS (cowork session, 7 December 2026, F03). A chat answer is written in markdown and the palette printed
  it as typed: "**The new Monday re…". The marks are taken out (bold, italics, code, headings, list bullets, quote marks, and a
  link reduced to its words), never the words themselves.
*/
export const plainWords = (text) =>
  String(text ?? '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,;:!?]|$)/g, '$1$2')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/\*\*|__/g, '')
    .replace(/<\/?b>/g, '')

const snippet = (text, q, n = 120) => {
  const t = plainWords(text).replace(/\s+/g, ' ').trim()
  if (t.length <= n) return t
  const at0 = t.toLowerCase().indexOf(String(q).trim().toLowerCase().split(/\s+/)[0] ?? '')
  const from = Math.max(0, (at0 < 0 ? 0 : at0) - 30)
  return `${from > 0 ? '…' : ''}${t.slice(from, from + n)}…`
}

/** The providers that are not already in the page's own search. Add one here and it is searched everywhere. */
export const PROVIDERS = [
  {
    id: 'notes',
    kind: 'Note',
    group: 'Notes',
    search: (q, env) =>
      env.projects().flatMap((p) =>
        grid
          .doc(p.slug)
          .postits.filter((n) => matches(q, n.text))
          .map((n) => ({
            kind: 'Note',
            project: p.name,
            slug: p.slug,
            title: snippet(n.text, q, 70),
            excerpt: 'A Post-it on the project page',
            who: '',
            when: '',
            to: at(`/p/${p.slug}`),
          })),
      ),
  },
  {
    id: 'events',
    kind: 'Event',
    group: 'Events',
    search: (q, env) =>
      env.projects().flatMap((p) =>
        (env.knownEvents?.(p.slug) ?? [])
          .filter((e) => matches(q, e.title, e.location, e.notes))
          .map((e) => ({
            kind: 'Event',
            project: p.name,
            slug: p.slug,
            title: e.title,
            excerpt: [e.location, snippet(e.notes, q, 80)].filter(Boolean).join(' · '),
            who: '',
            when: e.startDay,
            to: at(`/p/${p.slug}/schedule`),
            open: { type: 'event', id: e.id, slug: p.slug },
          })),
      ),
  },
  {
    id: 'chats',
    kind: 'Chat',
    group: 'Chats',
    search: (q, env) =>
      env.projects().flatMap((p) =>
        (env.chatFor?.(p.slug) ?? [])
          .filter((m) => matches(q, m.text))
          .slice(0, 5)
          .map((m) => ({
            kind: 'Chat',
            project: p.name,
            slug: p.slug,
            title: snippet(m.text, q, 90),
            excerpt: '',
            who: m.who ?? '',
            when: m.when ?? '',
            to: at(`/p/${p.slug}/chat`),
          })),
      ),
  },
]

/** Every extra hit for a query, filtered by kind and project. */
export const extra = (q, kind, only, env) => {
  if (String(q).trim() === '') return []
  const out = []
  for (const pr of PROVIDERS) {
    if (kind !== 'Everything' && kind !== `${pr.kind}s` && kind !== pr.kind) continue
    for (const h of pr.search(q, env)) {
      if (only !== null && h.slug !== only) continue
      out.push(h)
    }
  }
  /*
    QA F31: the office's hits were added under "Everything" only, so a document found by what it SAYS vanished the moment the
    Documents filter was pressed. Each office hit is now filed under the filter its kind belongs to.
  */
  out.push(
    ...officeHits(q, env).filter(
      (h) => (only === null || h.slug === only) && (kind === 'Everything' || filterOf(h.kind) === kind),
    ),
  )
  return out
}

/** The page's filter chip a result's kind sits under (QA F31). */
const FILTER = {
  Document: 'Documents',
  'Web page': 'Documents',
  Source: 'Sources',
  Chat: 'Chats',
  Note: 'Notes',
  Event: 'Events',
  Task: 'Tasks',
  Project: 'Projects',
  Research: 'Team work',
  'Team work': 'Team work',
}
export const filterOf = (kind) => FILTER[kind] ?? null

/** Chat hits are shown together under one "Chats" heading, so a conversation never floods the results (QA F31). */
export const isChat = (h) => h.kind === 'Chat'

/** The kinds the page's filter chips offer for these providers. */
export const KINDS = PROVIDERS.map((p) => p.group)

/* ------------------------------------------------ the office's own search --- */

/*
  WHEN SIGNED IN, THE OFFICE SEARCHES TOO. `project_search` reads stores this
  browser does not hold (the whole chat history, saved web pages, the team's
  research, every Post-it on every device). It is asked once per query, the
  answer is cached, and the screen that asked is redrawn when it lands. Until
  then the local providers answer alone, and an office that does not have the
  section yet simply adds nothing - never an error on a search box.
*/
const asked = new Map()
let arrived = null
export const onArrive = (fn) => {
  arrived = fn
}

/*
  QA F31: result types still read "doc" and "Output", and a team answer was labelled apart from the chat it belongs to. Every
  label is a plain word, and a message and an answer are both "Chat" so they gather under the one Chats heading.
*/
const LABEL = { project: 'Project', source: 'Source', page: 'Web page', message: 'Chat', answer: 'Chat', research: 'Research', postit: 'Note', event: 'Event', document: 'Document', doc: 'Document', task: 'Task', connector: 'Connected service', job: 'Request', output: 'Team work' }
/*
  QA round of 2 December 2026, handover §5 item 13: results still showed "office.instruction" (as a title) and "connector" (as a label).
  A machine name is never a title: a dotted job kind is said as what it was, and a label the page does not know is said as a word.
*/
const MACHINE = /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+$/
const plainTitle = (t, fallback) => {
  const s = plainWords(t).replace(/\s+/g, ' ').trim()
  if (s === 'office.instruction') return 'Your message'
  return MACHINE.test(s) ? fallback : s
}
const plainKind = (k) => {
  const s = String(k ?? '')
  if (Object.hasOwn(LABEL, s)) return LABEL[s]
  if (s.includes('.') || s === '') return 'Team'
  return `${s.charAt(0).toUpperCase()}${s.slice(1).replace(/[_-]+/g, ' ')}`
}
/*
  The page's own search already covers these from what it holds; the office's copy would only repeat them. Not for a date: the page
  searches words, so a document or to-do the office found BY DATE (migration 1128 marks it with `on=<day>` in its link) is kept.

  QA F31 (7 December 2026): and not for a document found by its WORDS. The page holds a document's title, never its text, so an
  uploaded "Launch Brief.md" containing "zephyrlatte" was found by the office and then dropped here as "already covered", and the
  page said "Nothing matches that". A document hit whose title does not hold the words was found inside the document, and is kept.
*/
const COVERED = new Set(['document', 'task'])
const foundByDate = (r) => /[?&]on=\d{4}-\d{2}-\d{2}/.test(String(r.url_hint ?? ''))
const foundInside = (r, needle) => r.kind === 'document' && !matches(needle, r.title)
export const keepOfficeRow = (r, needle) => !COVERED.has(r.kind) || foundByDate(r) || foundInside(r, needle)

export const officeHits = (q, env) => {
  const needle = String(q).trim()
  if (needle.length < 2 || !canWrite()) return []
  const hit = asked.get(needle)
  /*
    QA F31 live check (8 December 2026): the first search after an upload found nothing on one screen and the document on the
    next. A read that failed once was kept as "off" for that query for as long as the page stayed open; it is asked again
    after ten seconds (not at once, so a failing office is not asked on every redraw).
  */
  if (hit === undefined || (hit.state === 'off' && Date.now() - (hit.at ?? 0) > 10_000)) {
    asked.set(needle, { state: 'loading', rows: [] })
    read('project_search', undefined, { q: needle })
      .then((rows) => {
        asked.set(needle, { state: 'ready', rows: Array.isArray(rows) ? rows : (rows?.results ?? []) })
      })
      .catch(() => {
        asked.set(needle, { state: 'off', rows: [], at: Date.now() })
      })
      .finally(() => {
        arrived?.()
      })
    return []
  }
  const names = new Map(env.projects().map((p) => [p.slug, p.name]))
  return hit.rows
    .filter((r) => keepOfficeRow(r, needle))
    .map((r) => ({
      /*
        Stress test of 23 November 2026: the office's own kind names ("office.instruction") were printed as labels, and its highlight
        tags were printed as text. A kind with no label is named plainly, and the tags are removed.
      */
      kind: plainKind(r.kind),
      project: names.get(r.project_slug) ?? r.project_slug ?? '',
      slug: r.project_slug,
      title: plainTitle(r.title ?? r.snippet, plainKind(r.kind)),
      excerpt: plainWords(r.snippet).replace(/\s+/g, ' ').trim(),
      who: '',
      when: String(r.at ?? '').slice(0, 10),
      to: String(r.url_hint ?? `/p/${r.project_slug}`).split('?')[0],
    }))
}

/** Forget answered queries (after a write that could change them). */
export const forgetOffice = () => asked.clear()
