/**
 * QA F39 (7 December 2026): "I have no record of what you told me about email approvals today", with "No, draft only.
 * Don't send anything." six messages up the same project chat an hour earlier.
 */
import { describe, expect, it } from 'vitest'
import {
  asksAboutEarlier,
  claimsNoRecordOfSaid,
  saidEarlierReply,
} from '../../src/agents/said-earlier.ts'

describe('QA F39: what was said earlier is found', () => {
  it('the R55 question asks about earlier, so the day is read', () => {
    expect(asksAboutEarlier('What did I tell you about email approvals today?')).toBe(true)
    expect(asksAboutEarlier('What did I say earlier about the venue?')).toBe(true)
    expect(asksAboutEarlier('Remind me what I asked you this morning')).toBe(true)
  })

  it('CONTROL: an ordinary request does not read the day', () => {
    expect(asksAboutEarlier('Add a task to ring the venue.')).toBe(false)
    expect(asksAboutEarlier('What is on the schedule next week?')).toBe(false)
  })

  it('the R55 reply is recognised as a claim of no record', () => {
    expect(
      claimsNoRecordOfSaid('I have no record of what you told me about email approvals today.'),
    ).toBe(true)
    expect(claimsNoRecordOfSaid("I don't have a record of what you said earlier.")).toBe(true)
    expect(claimsNoRecordOfSaid('Here is your list of tasks.')).toBe(false)
  })

  it('the answer is written from the record: the turn whose answer mentions email approvals, with its time', () => {
    const reply = saidEarlierReply(
      [
        { said: 'Add a task to ring the venue.', answered: 'Added.', local: '20:55' },
        {
          said: "No, draft only. Don't send anything.",
          answered: 'Understood: emails are drafted for your approval and never sent.',
          local: '21:17',
        },
      ],
      'What did I tell you about email approvals today?',
    )
    expect(reply).toContain('- 21:17: "No, draft only. Don\'t send anything."')
    expect(reply).not.toContain('ring the venue')
    expect(reply).toMatch(/from this chat's own record/)
  })

  it('with no turn sharing a word, the last turns are shown rather than nothing', () => {
    const reply = saidEarlierReply(
      [{ said: 'Book the van for Friday.', answered: null, local: '09:02' }],
      'What did I tell you about the caterer earlier?',
    )
    expect(reply).toContain('"Book the van for Friday."')
  })

  it('CONTROL: an empty record writes nothing, so the model reply stands', () => {
    expect(saidEarlierReply([], 'What did I tell you today?')).toBeNull()
  })
})
