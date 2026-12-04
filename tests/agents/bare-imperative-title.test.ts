import { describe, expect, it } from 'vitest'
import { taskTitle } from '../../src/agents/tasks.ts'

/*
  #321: a bare imperative's verb IS the work. "Chase the caterers" was filed as the to-do "the caterers".
  #307: "put a to-do ON to check the numbers" left "on to check the numbers".
  The verb is dropped only when the rest shows it asked for a record, found by structure (#254 forbids a verb list).
*/
describe('#321 #307 — a bare imperative keeps its verb; a request for a record does not', () => {
  it.each([
    ['chase the caterers', 'chase the caterers'],
    ['review the onboarding copy', 'review the onboarding copy'],
    ['put a to-do on to check the numbers', 'check the numbers'],
    ['add a task to call Priya tomorrow', 'call Priya tomorrow'],
    ['remind me to chase the caterers', 'chase the caterers'],
    [
      'stick something down so I do not forget to ring Kevin about the quote',
      'ring Kevin about the quote',
    ],
  ])('%s -> %s', (say, want) => {
    expect(taskTitle(say)).toBe(want)
  })
})
