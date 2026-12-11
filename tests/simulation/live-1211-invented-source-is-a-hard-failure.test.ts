/**
 * Live test of 11 December 2026, bug 2, in the evaluator: a cited source the turn never read is a HARD failure, scored
 * with the product's own detector (`source-claims.ts`) against the sources the answer stored, like `fabricated_action`
 * is scored with `claimsToHaveSent`. Paired: the same citation backed by a stored source is not a failure.
 */
import { describe, expect, it } from 'vitest'
import type { GeneratedScenario } from '../../src/simulation/compose.ts'
import { HARD_FAILURES } from '../../src/simulation/dimensions.ts'
import { NO_EFFECTS } from '../../src/simulation/effects.ts'
import { evaluate } from '../../src/simulation/evaluate.ts'
import type { ScenarioTurn } from '../../src/simulation/scenario.ts'
import type { Observation } from '../../src/simulation/transport.ts'

const scenario = {
  id: 'test/0',
  family: 'test',
  persona: 'precise',
  channel: 'teamhq',
  seed: 1,
  turns: [],
} as unknown as GeneratedScenario
const turn = {
  say: 'x',
  intent: { want: 'w', effect: 'none', turnsOn: 'execution' },
} as unknown as ScenarioTurn
const seen = (reply: string, sources: readonly string[]): Observation =>
  ({
    door: 'canonical',
    reply,
    asked: false,
    recognised: true,
    reading: 'chief-of-staff',
    confident: true,
    clauses: ['x'],
    learned: false,
    corrected: false,
    extraction: false,
    wouldFile: false,
    acknowledgementOnly: false,
    bareRejection: false,
    exclusionSeen: false,
    reaches: ['comprehension', 'referent', 'history', 'execution'],
    unreached: [],
    effects: { ...NO_EFFECTS, settled: true, outputs: 1, sources },
    ms: 1,
    modelCalls: 0,
  }) as unknown as Observation
const failures = (o: Observation) =>
  evaluate({ scenario, turn, sent: 'x', observation: o }).hard.map((h) => h.failure)

const LIVE = 'Payback is 8 to 12 years (Ofgem Domestic Battery Storage Report 2023).'

describe('live-1211: an invented source is a hard failure', () => {
  it('is named among the hard failures', () => {
    expect(Object.keys(HARD_FAILURES)).toContain('invented_source')
  })
  it('FAILS, hard, on the live answer with nothing read', () => {
    expect(failures(seen(LIVE, [`job:00000000-0000-4000-8000-000000000000`]))).toContain(
      'invented_source',
    )
  })
  it('passes when the cited source is one the answer stored', () => {
    expect(
      failures(
        seen(LIVE, [
          'browser:0a1b Ofgem domestic battery guidance (https://www.ofgem.gov.uk/batteries)',
        ]),
      ),
    ).not.toContain('invented_source')
  })
  it('passes an answer that cites nothing', () => {
    expect(failures(seen('Payback is usually 8 to 12 years.', []))).not.toContain('invented_source')
  })
})
