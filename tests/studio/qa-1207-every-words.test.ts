import { describe, expect, it } from 'vitest'

/**
 * R75 follow-up (QA of 7 December 2026): My Tasks said "every 1 mon" for a monthly repeat, Postgres's own interval text.
 */
const WHERE = '../../web/studio/bc/every.js'
const load = async () => (await import(WHERE)) as { everyWords: (v: unknown) => string }

describe('R75 a stored repeat is said in words on My Tasks', () => {
  it('R75_months_weeks_days_and_years_read_as_people_say_them', async () => {
    const { everyWords } = await load()
    expect(everyWords('1 mon')).toBe('every month')
    expect(everyWords('3 mons')).toBe('every 3 months')
    expect(everyWords('7 days')).toBe('every week')
    expect(everyWords('14 days')).toBe('every 2 weeks')
    expect(everyWords('1 day')).toBe('every day')
    expect(everyWords('3 days')).toBe('every 3 days')
    expect(everyWords('1 year')).toBe('every year')
  })

  it('R75_an_unrecognised_interval_is_shown_as_it_came_and_nothing_is_nothing', async () => {
    const { everyWords } = await load()
    expect(everyWords('1 mon 2 days')).toBe('every 1 mon 2 days')
    expect(everyWords('')).toBe('')
    expect(everyWords(null)).toBe('')
  })
})
