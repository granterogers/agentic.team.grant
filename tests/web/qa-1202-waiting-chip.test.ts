/*
  2 December 2026: the 20 October top bar removed the "need you / late / stuck" counters, and with them the only place a
  project's home said the team had finished work waiting for the person. The chip returns, and only when there is some.
*/
import { describe, expect, it } from 'vitest'
// @ts-expect-error - a browser module with no type declarations
import { waitingChip } from '../../web/studio/bc/miniatures.js'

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
