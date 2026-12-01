import { describe, expect, it } from 'vitest'
import { claimsNobodyOnTeam, teamReadingLine } from '../../src/agents/project-work.ts'

const brief = {
  name: 'Legacy Coaching Course',
  tasks: [],
  here: true,
  context: {
    documents: { total: 46, titles: [] },
    team: [
      { name: 'Claire', role: 'Chief of staff' },
      { name: 'Emma', role: 'Coach' },
    ],
  },
} as never

describe('a claim that nobody is on a project is checked against its team (cowork round, 1 December)', () => {
  it.each([
    'Nobody is on it at the moment.',
    'No one is assigned to this project.',
    'There are no people recorded on the team.',
  ])('is recognised: %s', (said) => expect(claimsNobodyOnTeam(said)).toBe(true))
  it('an ordinary answer about a person is not a claim of nobody', () => {
    expect(claimsNobodyOnTeam('Emma is on the drafting tasks.')).toBe(false)
  })
  it('the team line names the people and their roles', () => {
    expect(teamReadingLine(brief)).toBe(
      'Legacy Coaching Course has 2 people on its team: Claire (Chief of staff) and Emma (Coach).',
    )
  })
  it('no line when the team is empty', () => {
    expect(
      teamReadingLine({
        ...(brief as object),
        context: { documents: { total: 0, titles: [] }, team: [] },
      } as never),
    ).toBeNull()
  })
})
