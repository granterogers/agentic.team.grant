import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { decideEarlyGate } from '../../src/agents/gates.ts'
import { rejectsWithoutSaying } from '../../src/agents/negation.ts'
import { spokenAnswer } from '../../src/agents/spoken-answer.ts'

/*
  QA round of 2 December 2026, B6-42 (Team_HQ_QA_report_v0.117.27).
  "Send the email now." -> the office asked "Shall I send it now?" (prose, no blocker) -> "No." -> answered
  "What did I get wrong about Send the email now.?", as if "No." were a complaint about the last answer.
*/
const facts = (said: string, weAsked: boolean, questionWaiting = false) => ({
  answer: null,
  bareNo: spokenAnswer(said) === 'no',
  closes: false,
  questionWaiting,
  rejects: rejectsWithoutSaying(said),
  weAsked,
})

describe('B6-42: a bare no to the question the office just asked declines it', () => {
  it.each(['No.', 'No', 'Nope', 'no thanks', 'No, leave it'])(
    '%s after "Shall I send it now?"',
    (said) => {
      expect(decideEarlyGate(facts(said, true))).toBe('declined')
    },
  )

  it('control: "No." after an answer that asked nothing is still a rejection of that answer', () => {
    expect(decideEarlyGate(facts('No.', false))).toBe('reject')
  })

  it('control: a rejection that is not a bare no stays a rejection', () => {
    expect(decideEarlyGate(facts('That is not what I meant', true))).toBe('reject')
  })

  it('control: with a blocker waiting, the answer path owns it, as before', () => {
    expect(decideEarlyGate({ ...facts('No.', true, true), answer: 'no' })).toBe('answer')
  })

  it('the handler answers it in code, says nothing was sent, and never asks what it got wrong', () => {
    const src = readFileSync(new URL('../../src/handlers/instruction.ts', import.meta.url), 'utf8')
    const at = src.indexOf("if (early === 'declined')")
    expect(at).toBeGreaterThan(0)
    const branch = src.slice(at, src.indexOf("if (early === 'reject')", at))
    expect(branch).toContain('Nothing has been sent or changed')
    expect(branch).not.toContain('What did I get wrong')
    expect(src).toContain("bareNo: allEntitled.answer(keptBeforePeel) === 'no'")
  })
})
