/**
 * #286: the suite runner passes the words after `--` to the suite it starts, and keeps its own words for itself.
 */
import { describe, expect, it } from 'vitest'
import { splitSuiteArgs } from '../../scripts/suite.ts'

describe('R286: the suite runner forwards the suite its own arguments', () => {
  it('passes the words after -- through, and only those', () => {
    expect(splitSuiteArgs(['plan-stability', '--production', '--', '--runs', '2'])).toEqual({
      own: ['plan-stability', '--production'],
      passed: ['--runs', '2'],
    })
  })

  it('passes nothing when there is no --', () => {
    expect(splitSuiteArgs(['wired', '--production'])).toEqual({
      own: ['wired', '--production'],
      passed: [],
    })
  })

  it('a suite argument cannot be mistaken for the runner flag that permits production', () => {
    const { own } = splitSuiteArgs(['plan-stability', '--', '--production'])
    expect(own.includes('--production')).toBe(false)
  })
})
