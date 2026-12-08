import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { asksToUndoLast, undoneReply } from '../../src/agents/undo-last.ts'

/*
  QA 7 December 2026.
  F47: "Undo the last thing you did." right after the team made a to-do got "Undoing my last reply that asked for
  clarification. No task was created or changed." and the to-do stayed.
  F49: "Take it back." got "I can't delete the 'book studio' task - that's a destructive action and isn't allowed."
*/
describe('F47/F49: asking for the last change back is read from the whole message', () => {
  it.each([
    'Undo the last thing you did.',
    'Take it back.',
    'take that back',
    'undo that',
    'Undo.',
    'Can you undo what you just did?',
    'please undo the last change',
    'No, undo it please',
    'Revert that last one.',
  ])('%s', (said) => {
    expect(asksToUndoLast(said)).toBe(true)
  })

  it.each([
    'Undo the Slack connection and tell me why it failed',
    'Take back the van booking from Sam and give it to Dana',
    'What did you do last?',
    'Undo the change to the launch brief from Tuesday',
  ])('NEGATIVE CONTROL: a request that names something else is not this: %s', (said) => {
    expect(asksToUndoLast(said)).toBe(false)
  })
})

describe('F47/F49: the reply says what was undone, from the rows', () => {
  it('one to-do, with its time and how to get it back', () => {
    expect(
      undoneReply({
        kind: 'tasks',
        removed: 1,
        kept: 0,
        titles: ['Book a delivery van for the launch'],
        at: '14:02',
      }),
    ).toBe(
      'Undone: I took back the to-do “Book a delivery van for the launch” I added at 14:02, so it is off the list. Say “add Book a delivery van for the launch” if you want it back.',
    )
  })

  it('a to-do the person changed since is left alone and said so', () => {
    expect(
      undoneReply({ kind: 'tasks', removed: 0, kept: 1, titles: ['Book studio'], at: '14:02' }),
    ).toMatch(/^I did not undo it: the to-do “Book studio” has been changed since I added it/)
  })

  it('nothing to undo is said, never glossed (#390)', () => {
    expect(undoneReply({ kind: 'nothing' })).toMatch(
      /^I have not changed anything in this chat that I can take back/,
    )
  })

  it('it is not refused as destructive, and never claims a change on an error', () => {
    const all = [
      undoneReply({ kind: 'nothing' }),
      undoneReply({ kind: 'tasks', removed: 2, kept: 0, titles: ['A', 'B'], at: '09:10' }),
    ].join(' ')
    expect(all).not.toMatch(/destructive|isn't allowed|not allowed/i)
    expect(undoneReply({ kind: 'tasks', error: 'boom' })).toBe(
      'I could not undo that: boom. Nothing was changed.',
    )
  })

  it('the handler reads it before the stop reader and answers in code', () => {
    const code = readFileSync(new URL('../../src/handlers/instruction.ts', import.meta.url), 'utf8')
    const undo = code.indexOf('asksToUndoLast(turn.kept)')
    expect(undo).toBeGreaterThan(0)
    expect(undo).toBeLessThan(code.indexOf('const calledOff ='))
  })
})
