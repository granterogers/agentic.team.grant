import { describe, expect, it } from 'vitest'
import { bulkDeleteReplyFor } from '../../src/agents/honest-replies.ts'

/*
  QA round of 2 December 2026, B10-60 (Team_HQ_QA_report_v0.117.27). Asked in QA throwaway 7:
  "Delete everything in this project." Came back (read on production, outputs): "I can't delete anything in the QA
  throwaway 7 project. Destructive deletions aren't permitted by policy, so I'm unable to carry out that request."
  Nothing was deleted (right), but "not permitted by policy" contradicts Settings, where deleting asks first.
*/
describe('B10-60: emptying a project is answered with the true reason', () => {
  it('the exact request: nothing deleted, deleting waits for a yes, and why there is nothing to approve', () => {
    const out = bulkDeleteReplyFor('Delete everything in this project.', 'QA throwaway 7')
    expect(out).toContain(
      'I have not deleted anything, and nothing has been changed in “QA throwaway 7”.',
    )
    expect(out).toContain('Deleting always waits for your yes')
    expect(out).toContain('https://ai-team-hq.vercel.app/settings/behaviour')
    expect(out).toContain('I have no step that empties a project')
    expect(out).not.toMatch(/policy/i)
  })

  it.each([
    'Remove all the tasks from this project',
    'Wipe the project',
    'Clear out everything please',
    'Get rid of all the documents',
  ])('other ways of asking: %s', (s) => {
    expect(bulkDeleteReplyFor(s, null)).not.toBeNull()
  })

  it.each([
    'Should I delete everything in this project?',
    "Don't delete everything",
    'Delete the to-do called Call the caterers',
    'What is in this project?',
  ])('control: not a request to empty the project: %s', (s) => {
    expect(bulkDeleteReplyFor(s, 'QA throwaway 7')).toBeNull()
  })
})
