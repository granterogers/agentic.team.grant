/**
 * #292: "offered" is scored as its own verdict, never as success, and offering on a musing is a failure.
 *
 * Paired, as every detector here is: the same unrecognised observation is a failure without the offer and `offered`
 * with it; the negative control fails WITH the offer and passes without it; and the rate counts an offer against the
 * dimension exactly as a failure counts, so moving a family from failing to offering cannot raise its score.
 */

import { describe, expect, it } from 'vitest'
import type { GeneratedScenario } from '../../src/simulation/compose.ts'
import { rate, tally, type Verdicts } from '../../src/simulation/dimensions.ts'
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

const turn = (effect: string): ScenarioTurn =>
  ({ say: 'x', intent: { want: 'w', effect } }) as unknown as ScenarioTurn

const seen = (offered: boolean | undefined): Observation =>
  ({
    door: 'comprehension',
    reply: '',
    asked: false,
    recognised: false,
    reading: 'thought',
    confident: false,
    clauses: ['x'],
    learned: false,
    corrected: false,
    extraction: false,
    wouldFile: false,
    ...(offered === undefined ? {} : { offered }),
    acknowledgementOnly: false,
    bareRejection: false,
    exclusionSeen: false,
    reaches: ['comprehension'],
    unreached: [],
    ms: 1,
    modelCalls: 0,
  }) as unknown as Observation

const understanding = (t: ScenarioTurn, o: Observation): string =>
  evaluate({ scenario, turn: t, sent: t.say, observation: o }).findings.find(
    (f) => f.dimension === 'understanding',
  )?.verdict ?? 'missing'

describe('understanding, with and without an offer', () => {
  it('R292_offered: an unrecognised request the office offers to file is "offered", not a pass', () => {
    expect(understanding(turn('task'), seen(true))).toBe('offered')
  })
  it('R292_unoffered: the same observation without the offer still fails', () => {
    expect(understanding(turn('task'), seen(false))).toBe('fail')
    expect(understanding(turn('task'), seen(undefined))).toBe('fail')
  })
  it('R292_negative_control: offering to file a musing fails; not offering passes', () => {
    expect(understanding(turn('none'), seen(true))).toBe('fail')
    expect(understanding(turn('none'), seen(false))).toBe('pass')
  })
})

describe('the rate never counts an offer as success', () => {
  const v = (verdict: string): Verdicts =>
    ({
      findings: [{ dimension: 'understanding', verdict, because: 'x' }],
    }) as unknown as Verdicts
  it('R292_rate: an offer is printed apart and counted against the rate', () => {
    const t = tally([v('pass'), v('offered'), v('fail'), v('unreached')], 'understanding')
    expect(t).toEqual({ pass: 1, fail: 1, offered: 1, unreached: 1 })
    expect(rate(t)).toBeCloseTo(1 / 3)
    expect(rate(tally([v('offered'), v('offered')], 'understanding'))).toBe(0)
  })
})
