import { describe, expect, it } from 'vitest'
import { datesSaid, datesSaidLine, slashDate, wrongWeekday } from '../../src/agents/derivable.ts'
import { metadataProblems } from '../../src/agents/quality.ts'

/**
 * F41, F44 (QA handoff, 7 December 2026). On Monday 7 December "Schedule the tasting next Thursday at 3pm" was answered
 * "next Thursday, 2026-12-12" (a Saturday), and "Pay the deposit - due 12/11" quoted a due date the task does not have,
 * in a form a UK reader takes as 12 November.
 */
const MON = new Date('2026-12-07T10:00:00Z')

describe('F41: the dates a message says are worked out in code before the reply is written', () => {
  it('F41_next_thursday_is_the_date_the_writer_files_and_names_this_weeks_too', () => {
    const got = datesSaid('Schedule the tasting next Thursday at 3pm.', MON, 'Europe/London')
    expect(got).toEqual([
      { phrase: 'next Thursday', iso: '2026-12-17', alsoThisWeek: '2026-12-10' },
    ])
    const line = datesSaidLine('Schedule the tasting next Thursday at 3pm.', MON, 'Europe/London')
    expect(line).toContain('Thursday, 17 December 2026 (2026-12-17)')
    expect(line).toContain('Thursday, 10 December 2026 (2026-12-10)')
    expect(line).toContain('do not work out a weekday or a date yourself')
  })

  it('F41_tomorrow_and_the_28th_resolve_and_a_message_with_no_date_adds_nothing', () => {
    const got = datesSaid('Book it tomorrow and pay by the 28th', MON, 'Europe/London')
    expect(got.map((d) => d.iso)).toEqual(['2026-12-08', '2026-12-28'])
    expect(datesSaidLine('What is the status of the venue?', MON, 'Europe/London')).toBe('')
  })

  it('F41_a_weekday_before_an_iso_date_it_does_not_fall_on_is_caught', () => {
    expect(wrongWeekday('for next Thursday, 2026‑12‑12 at 3 pm', MON)).toBe('Thursday, 2026-12-12')
    expect(wrongWeekday('Tuesday 2026-12-12', MON)).toBe('Tuesday 2026-12-12')
    expect(wrongWeekday('Thursday 2026-12-10', MON)).toBeNull()
  })
})

describe('F44: a date in numbers and slashes is not written to a reader', () => {
  it('F44_due_12_11_is_caught_and_refused_by_the_answer_gate', () => {
    expect(slashDate('Pay the deposit – due 12/11')).toBe('due 12/11')
    expect(slashDate('Edit the trailer by Fri 12/18')).toBe('by Fri 12/18')
    const problems = metadataProblems({
      body: 'Pay the deposit – due 12/11',
      confidence: 'medium',
      evidence: 'inferred',
      sources: [],
      contradictions: null,
      path: 'inference',
    } as never)
    expect(problems.some((p) => /writes a date as numbers/.test(p.problem))).toBe(true)
  })

  it('F44_fractions_and_round_the_clock_are_not_dates', () => {
    expect(slashDate('We are open 24/7')).toBeNull()
    expect(slashDate('Cut 1/2 the budget')).toBeNull()
    expect(slashDate('due 31/31')).toBeNull()
  })
})
