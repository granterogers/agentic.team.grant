import { describe, expect, it } from 'vitest'
import { callsItOff } from '../../src/agents/calloff.ts'
import { clauses, spoken } from '../../src/agents/clauses.ts'
import { classifyIntent } from '../../src/agents/intent.ts'
import { personalTaskRequest } from '../../src/agents/mine.ts'
import { asksForChange } from '../../src/agents/request.ts'
import { taskRequest, taskTitle } from '../../src/agents/tasks.ts'

describe('#301 — "&" is "and" to every reader', () => {
  const amp = 'is the match funding still due the tenth & can you move the write-up to next week'
  const and = amp.replace(' & ', ' and ')
  it('splits and classifies exactly as the spelled-out word does', () => {
    expect(clauses(amp)).toEqual(clauses(and))
    expect(classifyIntent(amp).intent).toBe(classifyIntent(and).intent)
    expect(classifyIntent(amp).recognised).toBe(true)
  })
  it('CONTROL: a name with "&" inside it keeps it', () => {
    expect(spoken('book the R&D review with B&Q')).toBe('book the R&D review with B&Q')
  })
})

describe('#293 — a question with a task request attached files the task', () => {
  const ask = (s: string) => taskRequest(s, classifyIntent(s), s)?.title ?? null
  it.each([
    ['what is left on the bid and stick a task on coaching to book the venue', 'book the venue'],
    ['what is left on the bid and can you add a task to call the printer', 'call the printer'],
  ])('%s', (said, want) => {
    expect(ask(said)).toBe(want)
  })
  it.each([
    'what tasks are left on the bid',
    'find the two most overdue tasks on this project and list them',
    'what is left on the bid and then add it up',
  ])('CONTROL: %s files nothing', (said) => {
    expect(ask(said)).toBeNull()
  })
})

describe('#303 — the framing and a stutter are not the title', () => {
  it.each([
    [
      'jot down that I need to get back to Priya about the venue',
      'get back to Priya about the venue',
    ],
    ['stick something down to to ring Kevin about the quote', 'ring Kevin about the quote'],
  ])('%s', (said, want) => {
    expect(taskTitle(said)).toBe(want)
  })
})

describe('live check, 4 December — the personal writer reads a question beside a request', () => {
  it.each([
    ['What is on my list & add a to-do to ring the venue', 'Ring the venue'],
    ['What is on my list and add a to-do to ring the venue', 'Ring the venue'],
    ['What is on my list? Add a to-do to ring the venue.', 'Ring the venue'],
    ['put it on my list to call the bank', 'Call the bank'],
  ])('%s -> %s', (said, want) => {
    expect(personalTaskRequest(said)?.title).toBe(want)
  })
  it.each([
    ['remind me to call Kevin and Priya', 'Call Kevin and Priya'],
    ['stick chasing the invoice on my list', 'Chasing the invoice'],
  ])('CONTROL: %s -> %s', (said, want) => {
    expect(personalTaskRequest(said)?.title).toBe(want)
  })
  it('CONTROL: a question alone files nothing', () => {
    expect(personalTaskRequest('what is on my list')).toBeNull()
  })
})

describe('#305 — a withdrawal is not work asked for', () => {
  // The composition the instruction handler uses for "does the office owe a 'not done' sentence".
  const owes = (s: string) => asksForChange(s, clauses) && callsItOff(s) === null
  it('"forget the email to the roofer" owes no "not done" sentence', () => {
    expect(owes('forget the email to the roofer')).toBe(false)
  })
  it.each(['send the email to the roofer', 'forget the email and book the venue'])(
    'CONTROL: %s still does',
    (said) => {
      expect(owes(said)).toBe(true)
    },
  )
})
