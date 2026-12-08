import { describe, expect, it } from 'vitest'
import { claimsCompletion } from '../../src/agents/commitment.ts'
import { personalTaskChange, pickByName } from '../../src/agents/mine.ts'
import { dayInWords } from '../../src/agents/reminder-say.ts'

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

  it('F59_a_field_reported_as_changed_with_no_subject_is_caught (live on v1185)', () => {
    expect(
      claimsCompletion('Deadline updated to Thursday 10 December 2026. Noted per your request.')
        ?.marker,
    ).toMatch(/^Deadline updated/)
    expect(claimsCompletion('The due date has been moved to Friday.')?.marker).toMatch(/moved/)
    expect(claimsCompletion('Owner set to Emma.')?.marker).toMatch(/set to/)
  })

  it('F59_honest_refusals_offers_and_plain_facts_are_left_alone', () => {
    expect(claimsCompletion('Nothing has changed yet.')).toBeNull()
    expect(claimsCompletion("I haven't changed the deadline.")).toBeNull()
    expect(claimsCompletion('Shall I change it so it is now due Friday?')).toBeNull()
    expect(claimsCompletion('The venue is now in Leeds according to the brief.')).toBeNull()
    expect(claimsCompletion('The deadline has not been moved.')).toBeNull()
    expect(claimsCompletion('Once the deadline is set to Friday I will tell Emma.')).toBeNull()
  })
})

describe('F59 "the deadline for X is now the 10th" changes X', () => {
  const now = new Date('2026-12-08T19:30:00Z')
  const tz = 'Europe/London'
  it('F59_the_qa_sentence_is_a_dated_change_to_a_named_task', () => {
    expect(
      personalTaskChange('The deadline for booking the venue h7x1 is now the 10th.', now, tz),
    ).toEqual({
      due: '2026-12-10',
      priority: null,
      title: null,
      matched: ['a new date'],
      name: 'booking the venue h7x1',
    })
    expect(
      personalTaskChange('Actually the due date for the van one is Friday', now, tz),
    ).toMatchObject({
      due: '2026-12-11',
      name: 'van',
    })
    expect(personalTaskChange('Move the venue one to the 10th', now, tz)).toMatchObject({
      due: '2026-12-10',
      name: 'venue',
    })
  })
  it('F59_a_deadline_with_no_readable_date_is_not_a_change', () => {
    expect(personalTaskChange('The deadline for the bid is tight.', now, tz)).toBeNull()
    expect(personalTaskChange('What is the deadline for the bid?', now, tz)).toBeNull()
  })
  it('F59_a_gerund_names_its_task_by_the_stem_and_still_needs_every_word', () => {
    const tasks = [{ title: 'Book the venue h7x1' }, { title: 'Book the van' }]
    expect(pickByName('booking the venue h7x1', tasks)?.title).toBe('Book the venue h7x1')
    expect(pickByName('booking the hall', tasks)).toBeNull()
    expect(pickByName('booking', tasks)).toBeNull()
  })
})

describe('F44 the code-written confirmation says the day in words', () => {
  it('F44_dayInWords', () => {
    expect(dayInWords('2026-12-17')).toBe('Thursday 17 December')
    expect(dayInWords('not a date')).toBe('not a date')
  })
})
