import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  forgetsBareThat,
  forgetTheRuleJustStored,
  withdrawsARule,
} from '../../src/agents/preference.ts'
import { readTeaching } from '../../src/agents/teaching.ts'

/*
  QA round of 2 December 2026, B11-66 and B11-67 (Team_HQ_QA_report_v0.117.27).
  B11-66, 15:05:43: "Remember that I prefer short answers." -> stored ("Noted as a standing preference").
  B11-67, 15:07:53: "Forget that I prefer short answers." -> a NEW proposed rule, body "Forget that I prefer short answers.",
  offered "on the Governance page" (read on production: suggestions, kind standing_rule, because "a reader recognised it as
  a preference" / "it did not say it was lasting"). The original preference stayed in force.
*/
const B11_67 = 'Forget that I prefer short answers.'
const SAY_BACK =
  'Noted as a standing preference for this project: “Remember that I prefer short answers.” Tell me if I have taken it too broadly.'

describe('B11-67: forgetting a preference retires it', () => {
  it('the exact sentence is a withdrawal of the answer-length rule', () => {
    expect(withdrawsARule(B11_67)).toBe('answer-length')
  })

  it('so the teaching reader hands remember() a MARKED withdrawal, even when the model called it a preference', () => {
    expect(readTeaching(B11_67)).toEqual({ body: B11_67, kind: 'lesson', marked: true })
    expect(readTeaching(B11_67, true)).toEqual({ body: B11_67, kind: 'lesson', marked: true })
  })

  it.each([
    'Stop remembering that I like bullet points',
    'Forget about my preference for bullet points',
    'Drop that I want short answers',
  ])('other ways of saying it: %s', (s) => {
    expect(withdrawsARule(s)).not.toBeNull()
  })

  it('a sentence that opens by forgetting is never offered as a new rule', () => {
    expect(readTeaching('Forget that I asked for the report', true)).toBeNull()
    expect(readTeaching('Disregard the last message, it was a mistake', true)).toBeNull()
  })

  it('control: a preference he states is still read as one', () => {
    expect(readTeaching('Remember that I prefer short answers.')).toEqual({
      body: 'Remember that I prefer short answers.',
      kind: 'lesson',
      marked: true,
    })
  })
})

describe('B11-67 as the brief wrote it: a bare "Forget that." after a stored preference', () => {
  it('is a withdrawal of the preference the office just stored, by its own say-back', () => {
    const body = forgetTheRuleJustStored('Forget that.', SAY_BACK)
    expect(body).toBe('Forget what I said: Remember that I prefer short answers.')
    expect(withdrawsARule(body ?? '')).toBe('answer-length')
    expect(readTeaching(body ?? '')).toMatchObject({ kind: 'lesson', marked: true })
  })

  it.each(['Forget that.', 'forget it', 'Okay, scrap that', 'Drop that rule please'])(
    'bare forms are recognised: %s',
    (s) => {
      expect(forgetsBareThat(s)).toBe(true)
    },
  )

  it('control: after any other reply, a bare "forget that" drops no rule', () => {
    expect(forgetTheRuleJustStored('Forget that.', 'Here are your overdue tasks: none.')).toBeNull()
    expect(forgetTheRuleJustStored('Forget that.', null)).toBeNull()
  })

  it('control: a longer sentence is not a bare "forget that"', () => {
    expect(forgetsBareThat('Forget that meeting, it moved to Friday')).toBe(false)
    expect(forgetTheRuleJustStored('Forget that meeting, it moved to Friday', SAY_BACK)).toBeNull()
  })

  it('the handler reads the previous reply only for a bare "forget that"', () => {
    const src = readFileSync(new URL('../../src/handlers/instruction.ts', import.meta.url), 'utf8')
    expect(src).toMatch(
      /const forgotten = forgetsBareThat\(turn\.kept\)\s*\?\s*forgetTheRuleJustStored/,
    )
  })
})

describe('no reply sends him to a page that does not exist', () => {
  it('"the Governance page" is gone from what the office says; Settings › Requests is linked instead', () => {
    for (const f of ['../../src/agents/remember.ts', '../../src/handlers/propose.ts']) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8')
      const said = src.split('\n').filter((l) => !/^\s*(?:\*|\/\/|\/\*)/.test(l) && /['`"]/.test(l))
      expect(said.filter((l) => l.includes('Governance page'))).toEqual([])
      expect(src).toContain('https://ai-team-hq.vercel.app/settings/requests')
    }
  })
})
