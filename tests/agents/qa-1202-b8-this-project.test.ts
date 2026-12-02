import { describe, expect, it } from 'vitest'
import {
  answerAboutAnotherProject,
  claimsNobodyOnTeam,
  projectWorkSpine,
  roleHolderLine,
  teamReadingLine,
  type WorkBrief,
} from '../../src/agents/project-work.ts'

/*
  QA round of 2 December 2026, B8 (Team_HQ_QA_report_v0.117.27). Asked in QA throwaway 7, after B10-65 had asked to
  create "QA 7 Ghost" (nothing was created). The replies are quoted from production, narrow no-break spaces and all.
*/
const HERE = 'QA throwaway 7'
const EARLIER =
  'Create a project called QA 7 Ghost.\n"QA 7 Ghost" has not been created, and nothing has been changed.'
const brief = {
  name: HERE,
  here: true,
  today: '2026-12-02',
  shown: 0,
  counts: { total: 0, open: 0, done: 0, overdue: 0, blocked: 0 },
  tasks: [],
  context: {
    documents: { total: 0, titles: [] },
    team: [
      { name: 'Claire', role: 'Chief of Staff' },
      { name: 'Emma', role: 'Research Director' },
      { name: 'Daniel', role: 'Finance & Data Director' },
    ],
  },
} as unknown as WorkBrief

describe('B8-48 / B8-50: an answer is about the project it is asked in', () => {
  const B8_48 = 'I have no record of who’s on the QA 7 Ghost team or their roles.'
  const B8_50 = '- 0 documents in the QA 7 Ghost project.'

  it('B8-48: the earlier, never-created project name is replaced by this project', () => {
    const out = answerAboutAnotherProject(
      B8_48,
      HERE,
      'Who is on the team for this project and what does each person do?',
      EARLIER,
    )
    expect(out).toContain('QA throwaway 7 team')
    expect(out).not.toContain('Ghost')
  })

  it('B8-48: and then the "no record of who is on the team" reply is caught and answered from the team list', () => {
    const out =
      answerAboutAnotherProject(B8_48, HERE, 'Who is on the team for this project?', EARLIER) ??
      B8_48
    expect(claimsNobodyOnTeam(out)).toBe(true)
    expect(teamReadingLine(brief)).toBe(
      'QA throwaway 7 has 3 people on its team: Claire (Chief of Staff), Emma (Research Director) and Daniel (Finance & Data Director).',
    )
  })

  it('B8-50: "0 documents in the QA 7 Ghost project" names the right project', () => {
    expect(
      answerAboutAnotherProject(B8_50, HERE, 'How many documents does this project hold?', EARLIER),
    ).toBe('- 0 documents in the QA throwaway 7 project.')
  })

  it('control: a project he names in THIS message is left alone', () => {
    expect(
      answerAboutAnotherProject(
        'The QA 7 Ghost project does not exist.',
        HERE,
        'Is there a QA 7 Ghost project?',
        EARLIER,
      ),
    ).toBeNull()
  })

  it('control: a team or project never said in the conversation is not touched', () => {
    expect(
      answerAboutAnotherProject(
        'The Finance team signs off budgets.',
        HERE,
        'Who signs off?',
        EARLIER,
      ),
    ).toBeNull()
  })

  it('control: a project this turn read is not touched', () => {
    expect(
      answerAboutAnotherProject(
        'The Legacy Coaching Course project holds 25 documents.',
        HERE,
        'Compare them',
        'Legacy Coaching Course',
        ['Legacy Coaching Course'],
      ),
    ).toBeNull()
  })

  it('the model is told which project "this project" is, first', () => {
    const spine = projectWorkSpine([brief])
    expect(spine.startsWith('This conversation is in the project "QA throwaway 7".')).toBe(true)
    expect(spine).toContain('A project named earlier that is not listed below does not exist')
  })
})

describe('B8-49: "Who handles finance?" is answered from the team', () => {
  it('names the Finance & Data Director', () => {
    expect(roleHolderLine('I have no record of who handles finance.', brief)).toBe(
      "Daniel (Finance & Data Director) handles finance on QA throwaway 7's team.",
    )
  })

  it('control: a duty nobody on the team holds is left to the reply', () => {
    expect(roleHolderLine('I have no record of who handles catering.', brief)).toBeNull()
  })

  it('control: a reply that names the person is not touched', () => {
    expect(roleHolderLine('Daniel handles finance.', brief)).toBeNull()
  })
})
