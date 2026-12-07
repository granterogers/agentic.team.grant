/*
  Cowork session, 7 December 2026, F03: a chat answer is written in markdown, and the command palette printed its marks as
  typed ("**The new Monday re…"). A result is plain words: the marks go, the words stay. Driven through the chats provider,
  which is what the palette and the Search page both ask.
*/
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../web/studio/office.js', () => ({ canWrite: () => false, read: async () => [] }))
vi.mock('../../web/studio/bc/layout.js', () => ({ doc: () => ({ postits: [] }) }))

const WHERE = '../../web/studio/bc/finder.js'
type Hit = { title: string }
const finder = (await import(WHERE)) as {
  plainWords: (s: string) => string
  extra: (q: string, kind: string, only: null, env: unknown) => Hit[]
}

describe('F03: palette results are plain words', () => {
  it('takes out bold, italics, code, headings, bullets and quote marks, and keeps every word', () => {
    expect(finder.plainWords('**The new Monday report** is _ready_')).toBe(
      'The new Monday report is ready',
    )
    expect(finder.plainWords('## Plan\n- call the `venue`\n> noted')).toBe(
      'Plan\ncall the venue\nnoted',
    )
    expect(finder.plainWords('See [the brief](https://example.test/brief) first')).toBe(
      'See the brief first',
    )
    expect(finder.plainWords('1. First\n2) Second')).toBe('First\nSecond')
  })

  it('leaves words that only look like marks alone', () => {
    expect(finder.plainWords('snake_case_name and 3 * 4 = 12')).toBe(
      'snake_case_name and 3 * 4 = 12',
    )
    expect(finder.plainWords('Budget: £1,200 — confirmed')).toBe('Budget: £1,200 — confirmed')
  })

  it('a chat hit found in a markdown answer is drawn without its marks', () => {
    const hits = finder.extra('monday', 'Everything', null, {
      projects: () => [{ slug: 'venue', name: 'Venue' }],
      knownEvents: () => [],
      chatFor: () => [
        { text: '**The new Monday report** is ready for you to read.', who: 'claire', when: '' },
      ],
    })
    const chat = hits.find((h) => /Monday/.test(h.title))
    expect(chat?.title).toBe('The new Monday report is ready for you to read.')
  })
})
