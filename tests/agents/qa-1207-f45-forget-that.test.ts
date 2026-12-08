import { describe, expect, it } from 'vitest'
import { forgottenReply, restated, whatThatWas } from '../../src/agents/forget-just-said.ts'
import { readTeaching } from '../../src/agents/teaching.ts'

/*
  QA 7 December 2026, F45: "I prefer morning meetings." then "Forget that." was answered by the stop reader ("Nothing
  was still running - 4 had already finished..."). A bare "forget that" right after a preference forgets the preference.
*/
const OFFER =
  'I have not changed anything, but I could make that a standing rule:\n\n  "I prefer morning meetings."\n\nAccept or decline it in Settings › Requests (https://ai-team-hq.vercel.app/settings/requests).'

describe('F45: "Forget that" after a preference is about the preference', () => {
  it('the exact QA pair, with no reply in between, is read from his own sentence', () => {
    expect(whatThatWas('Forget that.', 'I prefer morning meetings.', null)).toEqual({
      rule: 'I prefer morning meetings.',
      how: 'said',
    })
  })

  it('an offered rule is read from the office’s own offer', () => {
    expect(whatThatWas('Forget that.', 'I prefer morning meetings.', OFFER)).toEqual({
      rule: 'I prefer morning meetings.',
      how: 'offered',
    })
  })

  it('a stored rule is left to the B11-67 path, named as stored', () => {
    expect(
      whatThatWas(
        'forget that',
        'x',
        'Noted as a standing preference: “Keep answers short.” Tell me if…',
      )?.how,
    ).toBe('stored')
  })

  it('confirms in the person’s own words', () => {
    expect(restated('I prefer morning meetings.')).toBe('you prefer morning meetings')
    expect(forgottenReply('I prefer morning meetings.', { declined: 1, retracted: 0 })).toMatch(
      /^Forgotten: you prefer morning meetings\. I declined the offer/,
    )
    expect(forgottenReply('I prefer morning meetings.', { declined: 0, retracted: 0 })).toMatch(
      /^Forgotten: you prefer morning meetings\. It was not kept anywhere/,
    )
    expect(forgottenReply('Always use British spelling', { declined: 0, retracted: 1 })).toBe(
      'Forgotten: “Always use British spelling”. It is no longer a standing preference, and nothing has replaced it.',
    )
  })

  it('NEGATIVE CONTROL: "forget that" after a request is still a call-off, not this reader', () => {
    expect(
      whatThatWas('Forget that.', 'Draft the launch email for Dana.', 'Started on it.'),
    ).toBeNull()
    expect(whatThatWas('Forget the van booking.', 'I prefer morning meetings.', null)).toBeNull()
  })

  it('the handler asks this reader before the stop reader and skips the stop when it answered', async () => {
    const { readFileSync } = await import('node:fs')
    const code = readFileSync(new URL('../../src/handlers/instruction.ts', import.meta.url), 'utf8')
    const forget = code.indexOf('whatThatWas(turn.kept')
    const stop = code.indexOf('const calledOff =')
    expect(forget).toBeGreaterThan(0)
    expect(forget).toBeLessThan(stop)
    expect(code.slice(stop, stop + 200)).toContain('forgettingThat !== null')
  })
})

describe('F45: a one-sentence "I prefer ..." is offered in code, not left to the model', () => {
  it('reads as an unmarked lesson, so the office offers it without a model reply (live, the model invented "9:00")', () => {
    expect(readTeaching('I prefer morning meetings.')).toMatchObject({
      kind: 'lesson',
      marked: false,
    })
    expect(readTeaching('We generally prefer short replies.')).toMatchObject({ kind: 'lesson' })
  })

  it('a question, a second sentence, or "just this once" is not taken as a standing preference', () => {
    expect(readTeaching('I prefer morning meetings, can you book one?')).toBeNull()
    expect(readTeaching('I prefer morning meetings. Book one for Tuesday.')).toBeNull()
    expect(readTeaching('I prefer a short reply just this once.')).toBeNull()
  })
})
