/**
 * QA F50, live check of 8 December 2026: "This is a QA check. What projects have I got?" reached the team (1152) and was
 * answered with one real project and three task tags called projects. A question that asks only for the list is answered
 * from the office's own read of its active projects.
 */
import { describe, expect, it } from 'vitest'
import { asksForProjectList, projectListReply } from '../../src/agents/projects-list.ts'

describe('QA F50: the project list is written from the office’s own list', () => {
  it('the live turn, and plain variants, ask only for the list', () => {
    for (const said of [
      'This is a QA check. What projects have I got?',
      'What projects have I got?',
      'Which projects do I have?',
      'How many projects are there?',
      'List my projects',
    ]) {
      expect(asksForProjectList(said), said).toBe(true)
    }
  })

  it('CONTROL: a question that asks for more is left to the team', () => {
    for (const said of [
      'What projects have I got and which is most urgent?',
      'Which projects have overdue tasks?',
      'What is the status of the bakery project?',
      'Add a task to ring the venue.',
    ]) {
      expect(asksForProjectList(said), said).toBe(false)
    }
  })

  it('the reply names exactly the projects it is given', () => {
    expect(projectListReply(['QA dock'])).toBe(
      'You have 1 active project: “QA dock”. I wrote that from the office’s own project list. Ask about any one of them for what it holds.',
    )
    expect(projectListReply(['A', 'B', 'C'])).toMatch(/3 active projects: “A”, “B” and “C”\./)
    expect(projectListReply([])).toMatch(/no active projects/)
  })
})
