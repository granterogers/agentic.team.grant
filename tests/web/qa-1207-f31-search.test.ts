/*
  QA handoff of 7 December 2026, F31: search did not find words inside an uploaded document. The office's own search found
  "Launch Brief.md" by the word "zephyrlatte" (checked live), and the page dropped it as "already covered" because the page's own
  search holds documents, but only their titles. Also: result types read "doc" and "Output", chat flooded the results, and the
  empty state offered nothing. Driven through finder.js with the office read stubbed.
*/
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

const rows = [
  {
    kind: 'document',
    title: 'Launch Brief.md',
    snippet: 'the <b>zephyrlatte</b> blend',
    project_slug: 'cafe',
    url_hint: '/p/cafe/documents?focus=d1',
    at: '2026-12-07T20:07:34Z',
  },
  {
    kind: 'document',
    title: 'Zephyrlatte menu.md',
    snippet: 'menu',
    project_slug: 'cafe',
    url_hint: '/p/cafe/documents?focus=d2',
    at: '2026-12-07T20:07:34Z',
  },
  {
    kind: 'task',
    title: 'Order zephyrlatte cups',
    snippet: '',
    project_slug: 'cafe',
    url_hint: '/p/cafe/tasks',
    at: '2026-12-07T20:07:34Z',
  },
  {
    kind: 'answer',
    title: 'Claire',
    snippet: 'About zephyrlatte',
    project_slug: 'cafe',
    url_hint: '/p/cafe/chat',
    at: '2026-12-07T20:07:34Z',
  },
  {
    kind: 'message',
    title: 'office.instruction',
    snippet: 'zephyrlatte?',
    project_slug: 'bid',
    url_hint: '/p/bid/chat',
    at: '2026-12-07T20:07:34Z',
  },
  {
    kind: 'doc',
    title: 'Notes',
    snippet: 'zephyrlatte',
    project_slug: 'cafe',
    url_hint: '/p/cafe',
    at: '2026-12-07T20:07:34Z',
  },
]
vi.mock('../../web/studio/office.js', () => ({ canWrite: () => true, read: async () => rows }))
vi.mock('../../web/studio/bc/layout.js', () => ({ doc: () => ({ postits: [] }) }))

const WHERE = '../../web/studio/bc/finder.js'
const finder = (await import(WHERE)) as {
  officeHits: (q: string, env: unknown) => { kind: string; title: string; slug: string }[]
  extra: (
    q: string,
    kind: string,
    only: string | null,
    env: unknown,
  ) => { kind: string; title: string; slug: string }[]
  keepOfficeRow: (r: { kind: string; title: string; url_hint?: string }, needle: string) => boolean
  filterOf: (k: string) => string | null
  isChat: (h: { kind: string }) => boolean
  KINDS: string[]
}
const env = {
  projects: () => [
    { slug: 'cafe', name: 'Cafe' },
    { slug: 'bid', name: 'Bid' },
  ],
  knownEvents: () => [],
  chatFor: () => [],
}
const settle = async (q: string) => {
  finder.officeHits(q, env)
  await new Promise((r) => setTimeout(r, 0))
}

describe('F31: search finds words inside a document', () => {
  it('keeps a document the office found by its words, and drops one the page already finds by title', async () => {
    await settle('zephyrlatte')
    const hits = finder.officeHits('zephyrlatte', env)
    const titles = hits.map((h) => h.title)
    expect(titles).toContain('Launch Brief.md')
    expect(titles).not.toContain('Zephyrlatte menu.md')
    expect(titles).not.toContain('Order zephyrlatte cups')
  })

  it('still keeps a document found by date, and still drops a task found by its title', () => {
    expect(
      finder.keepOfficeRow(
        { kind: 'document', title: 'Plan', url_hint: '/p/x/documents?on=2026-12-02' },
        '2 Dec 2026',
      ),
    ).toBe(true)
    expect(finder.keepOfficeRow({ kind: 'task', title: 'Plan the bid' }, 'plan')).toBe(false)
    expect(
      finder.keepOfficeRow({ kind: 'document', title: 'Launch Brief.md' }, 'launch brief'),
    ).toBe(false)
    expect(
      finder.keepOfficeRow({ kind: 'document', title: 'Launch Brief.md' }, 'zephyrlatte'),
    ).toBe(true)
  })

  it('shows the document under the Documents filter, not only under Everything', async () => {
    await settle('zephyrlatte')
    const docs = finder.extra('zephyrlatte', 'Documents', null, env)
    expect(docs.map((h) => h.title)).toContain('Launch Brief.md')
    expect(docs.every((h) => h.kind === 'Document')).toBe(true)
    expect(finder.extra('zephyrlatte', 'Documents', 'bid', env)).toEqual([])
  })
})

describe('F31: result types are plain words', () => {
  it('says "doc" as Document, and a message and an answer both as Chat', async () => {
    await settle('zephyrlatte')
    const kinds = finder.officeHits('zephyrlatte', env).map((h) => h.kind)
    expect(kinds).not.toContain('Doc')
    expect(kinds).not.toContain('Answer')
    expect(kinds.filter((k) => k === 'Chat')).toHaveLength(2)
    expect(finder.filterOf('Chat')).toBe('Chats')
    expect(finder.isChat({ kind: 'Chat' })).toBe(true)
  })

  it('the page names what the team made "Team work", never "Output"', () => {
    const shell = readFileSync('web/studio/bc/shell.js', 'utf8')
    expect(shell).toContain("'Team work', 'Projects', ...finder.KINDS]")
    expect(shell).not.toMatch(/kind: 'Output'/)
    expect(finder.KINDS).toEqual(['Notes', 'Events', 'Chats'])
  })
})

describe('F31: chats are grouped and the empty state offers the team', () => {
  const shell = readFileSync('web/studio/bc/shell.js', 'utf8')
  it('puts chat hits under one Chats heading, three shown and the rest on request', () => {
    expect(shell).toContain('data-bc-chatgroup')
    expect(shell).toMatch(/const CHATS_SHOWN = 3/)
    expect(shell).toMatch(/more chats/)
  })
  it('offers "Ask the team" with the words, which only fills the chat box', () => {
    expect(shell).toMatch(/button\('Ask the team', \{ 'data-bc-asksearch': q\.trim\(\) \}\)/)
    const wire = readFileSync('web/studio/bc/wire.js', 'utf8')
    expect(wire).toMatch(/data-bc-asksearch[\s\S]{0,200}ctx\.askTeamAbout/)
    const app = readFileSync('web/studio/app.js', 'utf8')
    const ask = app.slice(
      app.indexOf('askTeamAbout: (text, slug) =>'),
      app.indexOf('askTeamAbout: (text, slug) =>') + 400,
    )
    expect(ask).toContain('state.dockDraft = { slug: slug ?? null, text }')
    expect(ask).not.toMatch(/chat\.send/)
  })
})
