/*
  QA round of 2 December 2026, item A1: searching "2 Dec 2026" found nothing although the project was created that day.
  Migration 1128 makes the office's search answer a date with what happened that day, each hit marked `on=<day>`. The page
  drops the office's document and to-do hits for words (its own search holds them) but must keep the ones found by date.
*/
import { describe, expect, it, vi } from 'vitest'

const rows = [
  {
    kind: 'project',
    title: 'Venue',
    snippet: 'Project created',
    project_slug: 'venue',
    url_hint: '/p/venue?on=2026-12-02',
    at: '2026-12-02T10:00:00Z',
  },
  {
    kind: 'task',
    title: 'Book the venue',
    snippet: 'To-do added',
    project_slug: 'venue',
    url_hint: '/p/venue/tasks?focus=t1&on=2026-12-02',
    at: '2026-12-02T11:00:00Z',
  },
  {
    kind: 'task',
    title: 'A to-do the page already found by its words',
    snippet: '',
    project_slug: 'venue',
    url_hint: '/p/venue/tasks?focus=t2',
    at: '2026-12-01T11:00:00Z',
  },
]
vi.mock('../../web/studio/office.js', () => ({ canWrite: () => true, read: async () => rows }))
vi.mock('../../web/studio/bc/layout.js', () => ({}))

const WHERE = '../../web/studio/bc/finder.js'
const finder = (await import(WHERE)) as {
  officeHits: (
    q: string,
    env: unknown,
  ) => { kind: string; title: string; to: string; when: string }[]
}
const env = { projects: () => [{ slug: 'venue', name: 'Venue' }] }

describe('search by date (item A1)', () => {
  it('keeps what the office found on that day, a project and a to-do, and drops a to-do found by words', async () => {
    finder.officeHits('2 Dec 2026', env)
    await new Promise((r) => setTimeout(r, 0))
    const hits = finder.officeHits('2 Dec 2026', env)
    expect(hits.map((h) => [h.kind, h.title])).toEqual([
      ['Project', 'Venue'],
      ['Task', 'Book the venue'],
    ])
    expect(hits[0]?.to).toBe('/p/venue')
    expect(hits[1]?.when).toBe('2026-12-02')
  })
})
