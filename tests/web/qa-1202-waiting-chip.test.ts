/*
  2 December 2026: the 20 October top bar removed the "need you / late / stuck" counters, and with them the only place a
  project's home said the team had finished work waiting for the person. The chip returns, and only when there is some.
*/
import { describe, expect, it } from 'vitest'
// @ts-expect-error - a browser module with no type declarations
import { sourceNames, waitingChip } from '../../web/studio/bc/miniatures.js'

describe('sourceNames (an open output says what it read in words)', () => {
  it('drops the office reference and keeps the name', () => {
    expect(
      sourceNames([
        'unknown:ca692cde-6ed3-42f7-8ef2-6cc724b6a65c financial-plan-2027.md',
        'b057bd1f-543f-4070-a90b-a0d82052ecb0 insurance-renewal-comparison.md',
        'https://example.com/page',
      ]),
    ).toEqual([
      'financial-plan-2027.md',
      'insurance-renewal-comparison.md',
      'https://example.com/page',
    ])
  })
  it('names a source with no name, and says a repeated name once', () => {
    expect(sourceNames(['unknown:ca692cde-6ed3-42f7-8ef2-6cc724b6a65c', 'a.md', 'a.md'])).toEqual([
      'a document',
      'a.md',
    ])
    expect(sourceNames(undefined)).toEqual([])
  })
})

describe('waitingChip', () => {
  it('draws nothing when nothing is waiting, so a quiet project keeps a clean bar', () => {
    expect(waitingChip({ waiting: [] })).toBe('')
    expect(waitingChip({})).toBe('')
  })
  it('says one thing waiting in the singular, and opens the team surface', () => {
    const html = waitingChip({ waiting: [{}] })
    expect(html).toContain('needs you')
    expect(html).toContain('data-bc-waiting="1"')
    expect(html).toContain('1 thing from the team waiting for you')
  })
  it('says several in the plural and caps a large count', () => {
    expect(waitingChip({ waiting: [{}, {}] })).toContain('need you')
    expect(waitingChip({ waiting: Array.from({ length: 120 }, () => ({})) })).toContain('99+')
  })
})
