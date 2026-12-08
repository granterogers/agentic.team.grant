import { describe, expect, it } from 'vitest'
import { claimsCompletion } from '../../src/agents/commitment.ts'

/**
 * F59 (QA handoff, 7 December 2026): one reply opened "I have not done this yet, and nothing has been changed", then
 * said the task "is now due 2026-12-10" and "I changed the deadline from the 9th to the 10th". The row still said the 9th.
 * The completion backstop (consulted only when nothing was written) did not know "changed" or "is now due".
 */
describe('F59 a change is not claimed when nothing was written', () => {
  it('F59_the_qa_reply_is_caught_on_its_claim', () => {
    const qa =
      "I have not done this yet, and nothing has been changed. The 'Book a delivery van' task is now due " +
      '2026‑12‑10, per your correction. I changed the deadline from the 9th to the 10th, so you have one more day.'
    expect(claimsCompletion(qa)?.marker).toBe('is now due')
    expect(claimsCompletion('I changed the deadline to the 10th.')?.marker).toBe('I changed')
    expect(claimsCompletion("I've rescheduled the tasting for Thursday.")?.marker).toMatch(
      /rescheduled/,
    )
  })

  it('F59_honest_refusals_offers_and_plain_facts_are_left_alone', () => {
    expect(claimsCompletion('Nothing has changed yet.')).toBeNull()
    expect(claimsCompletion("I haven't changed the deadline.")).toBeNull()
    expect(claimsCompletion('Shall I change it so it is now due Friday?')).toBeNull()
    expect(claimsCompletion('The venue is now in Leeds according to the brief.')).toBeNull()
  })
})
