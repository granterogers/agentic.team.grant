/**
 * The margin `verify:plan-stability` prints beside its crossing rate (#286).
 *
 * Reference values computed independently from the Wilson score formula at
 * z = 1.959964, to four places.
 */
import { describe, expect, it } from 'vitest'
import { describeRate, parseRuns, wilson } from '../../scripts/lib/wilson.ts'

describe('#286 — wilson', () => {
  it('gives the two passes the Issue recorded intervals that overlap, which is the whole point', () => {
    const first = wilson(1, 15)
    const second = wilson(4, 15)
    expect(first?.low).toBeCloseTo(0.0119, 4)
    expect(first?.high).toBeCloseTo(0.2982, 4)
    expect(second?.low).toBeCloseTo(0.109, 4)
    expect(second?.high).toBeCloseTo(0.5195, 4)
    // The intervals overlap widely (11%-30% is in both), so the two passes are consistent with one rate.
    expect(first?.high ?? 0).toBeGreaterThan(second?.low ?? 1)
    expect(4 / 15).toBeLessThan(first?.high ?? 0) // the second pass's rate is inside the first's interval
  })

  it('keeps a width at 0/n and n/n, where the textbook interval collapses to a point', () => {
    const none = wilson(0, 10)
    const all = wilson(10, 10)
    expect(none?.low).toBe(0)
    expect(none?.high).toBeCloseTo(0.2775, 4)
    expect(all?.low).toBeCloseTo(0.7225, 4)
    expect(all?.high).toBe(1)
  })

  it('narrows as the trials grow, at the same rate', () => {
    const few = wilson(5, 75)
    const half = wilson(50, 100)
    expect(few?.low).toBeCloseTo(0.0288, 4)
    expect(few?.high).toBeCloseTo(0.1468, 4)
    expect(half?.low).toBeCloseTo(0.4038, 4)
    expect(half?.high).toBeCloseTo(0.5962, 4)
    const wide = wilson(1, 15)
    const narrow = wilson(5, 75)
    expect((narrow?.high ?? 0) - (narrow?.low ?? 0)).toBeLessThan(
      (wide?.high ?? 0) - (wide?.low ?? 0),
    )
  })

  it('has no rate for no trials, rather than reporting 0%', () => {
    expect(wilson(0, 0)).toBeNull()
    expect(describeRate(0, 0)).toContain('no rate')
  })

  it('refuses counts that cannot be counts', () => {
    expect(() => wilson(3, 2)).toThrow(RangeError)
    expect(() => wilson(-1, 5)).toThrow(RangeError)
    expect(() => wilson(1.5, 5)).toThrow(RangeError)
  })

  it('describes a rate with its count and its margin together', () => {
    expect(describeRate(4, 75)).toBe('4/75 = 5.3% (95% CI 2.1%–12.9%)')
  })
})

describe('#286 — --runs', () => {
  it('defaults when absent and reads a whole number when present', () => {
    expect(parseRuns(['node', 'x.ts'], 5)).toBe(5)
    expect(parseRuns(['node', 'x.ts', '--runs', '8'], 5)).toBe(8)
  })

  it('refuses a value that would quietly become zero or NaN runs', () => {
    for (const bad of [
      ['--runs'],
      ['--runs', '0'],
      ['--runs', 'five'],
      ['--runs', '2.5'],
      ['--runs', '-3'],
    ]) {
      expect(() => parseRuns(bad, 5), bad.join(' ')).toThrow(RangeError)
    }
  })
})
