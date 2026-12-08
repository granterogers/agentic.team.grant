import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  askBeforeActing,
  placeholderTitle,
  referentKnown,
  unnamedObject,
} from '../../src/agents/clarify-first.ts'

/*
  QA 7 December 2026, group C: 0 of 8 requests that named nothing got a question; R26 changed a due date and R27 filed
  a to-do called "the usual". Grant's verdict: a clarify-before-acting gate, Do now.
*/
describe('group C: a request that names nothing is asked about, and nothing is changed', () => {
  it.each([
    ['Add the usual.', 'Which to-dos do you mean by “the usual”?'],
    ['Please add the usual tasks here', 'Which to-dos do you mean by “the usual tasks”?'],
    ['Move it to the 14th.', 'Which one do you mean by “it”?'],
    ['Push that back a week', 'Which one do you mean by “that”?'],
    ['Tell them no.', 'Who do you mean by “them”?'],
    ['Pay them.', 'I cannot make payments myself'],
    ['Do the same for the other one.', 'Which one do you mean by “the other one”?'],
    ['Send me that file.', 'Which file do you mean by “that file”?'],
    ['Can you forward the email', 'Which email do you mean by “the email”?'],
  ])('%s', (said, question) => {
    const asked = askBeforeActing(said, null)
    expect(asked).toContain(question)
    expect(asked).toMatch(/Nothing has been added yet|I have not changed or sent anything yet/)
  })

  it('a placeholder is asked about even after a reply, since it never names the things', () => {
    expect(askBeforeActing('Add the usual.', 'Added it: **Book the van**.')).toContain('the usual')
  })
})

describe('the gate carries on when the chat already says what is meant', () => {
  it('after a reply that named exactly one item, "move it" means that item', () => {
    expect(askBeforeActing('Move it to Friday.', 'Added it: **Book the van**.')).toBeNull()
    expect(referentKnown('That is on your list for 2026-12-11 — “Chase the caterers”.')).toBe(true)
  })

  it('after an offer or a question, "send it" or "do that" answers it', () => {
    expect(
      askBeforeActing(
        'Send it.',
        'Here is the draft. Nothing’s been sent yet. Want me to fire it off?',
      ),
    ).toBeNull()
    expect(askBeforeActing('Approve it.', 'I could add the nine tasks. Shall I?')).toBeNull()
  })

  it('a question waiting on the person makes "send them" an answer, and "Do that." is never read here', () => {
    expect(askBeforeActing('Send them.', 'Drafted.', true)).toBeNull()
    expect(unnamedObject('Do that.')).toBeNull()
    expect(unnamedObject('Do it.')).toBeNull()
  })

  it('after a reply that named several items, it still asks which', () => {
    expect(
      askBeforeActing('Move it to Monday.', 'Open: **Book the venue**, **Pay the deposit**.'),
    ).toContain('Which one')
  })

  it('requests that name their object are left alone', () => {
    for (const said of [
      'Move “Order the coffee beans” to Monday.',
      'Sort out the venue.',
      'Tell Dana no.',
      'Add a to-do: book the van.',
      'Send me the launch brief.',
      'What is it about?',
      'Stop.',
      'Forget that.',
      'Undo that.',
    ])
      expect(unnamedObject(said), said).toBeNull()
  })
})

describe('R27: a to-do is never titled with a stand-in', () => {
  it('placeholder titles are recognised; real ones are not', () => {
    expect(placeholderTitle('the usual')).toBe('the usual')
    expect(placeholderTitle('The usual tasks.')).toBe('The usual tasks')
    expect(placeholderTitle('it')).toBe('it')
    expect(placeholderTitle('Book the usual venue')).toBeNull()
    expect(placeholderTitle('Chase the caterers')).toBeNull()
  })

  it('addTask asks instead of filing, and the gate runs before the stop reader and the team', () => {
    const code = readFileSync('src/handlers/instruction.ts', 'utf8')
    const add = code.indexOf('async function addTask(')
    expect(code.slice(add, add + 600)).toContain('placeholderTitle(asked.title)')
    const gate = code.indexOf('const question = askBeforeActing(')
    const stop = code.indexOf('const calledOff =')
    expect(gate).toBeGreaterThan(0)
    expect(gate).toBeLessThan(stop)
  })
})
