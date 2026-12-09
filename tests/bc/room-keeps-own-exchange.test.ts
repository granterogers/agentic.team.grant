/*
  The chat room is the chief of staff's (Grant, 14 October 2026), and the person's own exchange is always in it.

  chat.js labels the row that waits for an answer with a keyword guess ("book" is Marcus), and the room filter dropped that row,
  so a message with such a word showed no "working on it", no failure and no answer. A row this browser still holds for its own
  message (`inflight`) is kept whoever it names; a specialist's settled message from the office is still left out.
*/
import { describe, expect, it } from 'vitest'

// Through a variable, as tests/bc does: the studio is plain JavaScript with no types.
const WHERE = '../../web/studio/bc/miniatures.js'
const { roomVoices } = (await import(WHERE)) as {
  roomVoices: (list: Record<string, unknown>[]) => Record<string, unknown>[]
}
const ids = (list: Record<string, unknown>[]) => roomVoices(list).map((m) => m.id)

describe('the room keeps the person and the chief, and the person’s own exchange', () => {
  it('keeps the person, the office and Claire, and leaves a specialist’s settled message out', () => {
    expect(
      ids([
        { id: 'a', from: 'you', text: 'Hello' },
        { id: 'b', from: 'chief-of-staff', text: 'Hi' },
        { id: 'c', from: 'the-office', text: 'Refused' },
        { id: 'd', from: 'marcus', text: 'A specialist talking' },
      ]),
    ).toEqual(['a', 'b', 'c'])
  })

  it('keeps the row waiting on the person’s own message even when the guess named a specialist', () => {
    expect(
      ids([
        { id: 'mine', from: 'you', text: 'Can you book the next interview?', inflight: true },
        { id: 'wait', from: 'marcus', text: '', waiting: 'thinking', inflight: true },
        {
          id: 'failed',
          from: 'marcus',
          text: 'I could not reach the office: x',
          waiting: 'failed',
          bad: true,
          inflight: true,
        },
      ]),
    ).toEqual(['mine', 'wait', 'failed'])
  })

  it('CONTROL: without inflight the same specialist row is left out, so the keep is the inflight rule and nothing wider', () => {
    expect(ids([{ id: 'wait', from: 'marcus', text: '', waiting: 'thinking' }])).toEqual([])
  })
})
