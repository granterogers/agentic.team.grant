/*
  QA round of 2 December 2026, handover §5 item 13: Search results showed internal labels ("office.instruction" as a title,
  "connector" as a label). Driven through officeHits with the office read stubbed.
*/
import { describe, expect, it, vi } from 'vitest'

const rows = [
  {
    kind: 'job',
    title: 'office.instruction',
    snippet: '',
    project_slug: 'venue',
    at: '2026-12-02T10:00:00Z',
  },
  {
    kind: 'connector',
    title: 'Google Drive',
    snippet: '',
    project_slug: 'venue',
    at: '2026-12-02T10:00:00Z',
  },
  {
    kind: 'research',
    title: 'office.pursue',
    snippet: '',
    project_slug: 'venue',
    at: '2026-12-02T10:00:00Z',
  },
  {
    kind: 'research',
    title: 'Venue <b>options</b>',
    snippet: '',
    project_slug: 'venue',
    at: '2026-12-02T10:00:00Z',
  },
]
vi.mock('../../web/studio/office.js', () => ({ canWrite: () => true, read: async () => rows }))
vi.mock('../../web/studio/bc/layout.js', () => ({}))

const WHERE = '../../web/studio/bc/finder.js'
const finder = (await import(WHERE)) as {
  officeHits: (q: string, env: unknown) => { kind: string; title: string }[]
}
const env = { projects: () => [{ slug: 'venue', name: 'Venue' }] }

describe('search shows no machine names (item 13)', () => {
  it('says a job and a connector in words, and never prints a dotted kind as a title', async () => {
    finder.officeHits('venue', env)
    await new Promise((r) => setTimeout(r, 0))
    const hits = finder.officeHits('venue', env)
    expect(hits.map((h) => h.kind)).toEqual([
      'Request',
      'Connected service',
      'Research',
      'Research',
    ])
    expect(hits.map((h) => h.title)).toEqual([
      'Your message',
      'Google Drive',
      'Research',
      'Venue options',
    ])
    for (const h of hits) expect(h.title).not.toMatch(/^[a-z_]+(\.[a-z_]+)+$/)
  })
})
