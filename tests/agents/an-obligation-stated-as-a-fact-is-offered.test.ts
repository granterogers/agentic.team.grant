/**
 * #292: an obligation stated as a fact, and work stated as prose, are OFFERED as to-dos, never filed.
 *
 * The positives are the harness's own sentences (`task.implied`, `task.extract`). The negatives matter more: a false
 * positive files his musing as work, which #289 records costs more than a miss. `noaction.thinking-aloud` is a real
 * family, and an eight-clause musing was once filed as a procedure called "Shoulding decide".
 */

import { describe, expect, it } from 'vitest'
import { classifyIntent } from '../../src/agents/intent.ts'
import { datesInDigits, obligationIn, todoOffer, workIn } from '../../src/agents/offer-todo.ts'

// A Wednesday, so "the tenth" is tomorrow and "Friday" is two days away.
const NOW = new Date('2026-12-09T12:00:00Z')
const TZ = 'Europe/London'
const offer = (said: string) => todoOffer(said, classifyIntent(said), NOW, TZ)

describe('an obligation with a counterparty, a deliverable and a date is offered as one to-do (task.implied)', () => {
  for (const said of [
    'the funding officer is going to want that paperwork before the tenth',
    'we still owe the funding officer the paperwork and the tenth is coming up',
    'the funding officer needs the paperwork before the tenth',
  ]) {
    it(`R292_offers: "${said}"`, () => {
      expect(classifyIntent(said).recognised).toBe(false)
      const got = offer(said)
      expect(got?.kind).toBe('obligation')
      expect(got?.todos).toEqual([
        { title: 'Send the funding officer the paperwork', due_on: '2026-12-10' },
      ])
      expect(got?.sentence).toBe(
        'Shall I make that a to-do: send the funding officer the paperwork, due the 10th?',
      )
    })
  }

  it('R292_owed_to: "we owe the report to the board by 3 January" names who it is owed to', () => {
    expect(offer('we owe the report to the board by 3 January')?.todos).toEqual([
      { title: 'Send the board the report', due_on: '2027-01-03' },
    ])
  })

  it('R292_ordinals: "the tenth" is read as the 10th, and "the tenth is coming up" as a deadline', () => {
    expect(datesInDigits('before the tenth')).toBe('before the 10th')
    expect(datesInDigits('the twenty-first')).toBe('the 21st')
    expect(datesInDigits('and the tenth is coming up')).toBe('and by the 10th')
    // Not a date: "first" not after "the", and "the second page" stays a page for the resolver to refuse.
    expect(datesInDigits('first thing')).toBe('first thing')
  })
})

describe('two or more clauses of work are offered as a list (task.extract)', () => {
  it('R292_list: the three pieces of work in one sentence become three to-dos', () => {
    const got = offer(
      'right so the bid needs the budget page redone, someone has to chase the letter of support, and the whole thing wants proofreading before it goes',
    )
    expect(got?.kind).toBe('list')
    expect(got?.todos.map((t) => t.title)).toEqual([
      'Redo the budget page',
      'Chase the letter of support',
      'Proofread the whole thing before it goes',
    ])
    expect(got?.sentence).toBe(
      'Shall I make these three to-dos: redo the budget page, chase the letter of support and proofread the whole thing before it goes?',
    )
  })

  it('R292_one_clause_is_not_a_list: a single clause of work is not offered as a list', () => {
    expect(offer('the bid needs the budget page redone')).toBeNull()
  })

  it('R292_work_shapes: each shape is read only at the start of its clause, and only with a known verb', () => {
    expect(workIn('right so the bid needs the budget page redone')).toBe('redo the budget page')
    expect(workIn('someone has to chase the letter of support')).toBe('chase the letter of support')
    expect(workIn('the whole thing wants proofreading before it goes')).toBe(
      'proofread the whole thing before it goes',
    )
    expect(workIn('it wants rethinking')).toBeNull()
    expect(workIn('someone has to decide on the venue')).toBeNull()
    expect(workIn('suggest when we should decide')).toBeNull()
    expect(workIn('whether the deck needs the charts updated')).toBeNull()
  })
})

describe('the negative control: thinking aloud is never offered (noaction.thinking-aloud)', () => {
  for (const said of [
    'I keep wondering whether the middle tier is priced right',
    'not sure the middle tier is right, anyway',
    // The "Shoulding decide" shape: deliberation, a suggestion about deciding, and work only inside a wondering clause.
    'Shoulding decide whether the middle tier is right, suggest when we should decide, and maybe the deck needs the charts updated, someone has to think about it',
    'I keep wondering whether the funding officer needs the paperwork before the tenth',
    'someone has to decide on the venue, someone should think about catering',
    'the middle tier needs the price changed and it wants rethinking',
  ]) {
    it(`R292_negative: "${said}"`, () => {
      expect(offer(said)).toBeNull()
    })
  }

  it('R292_needs_every_part: no date, a thing for a counterparty, or a question is not offered', () => {
    // no date the resolver can be sure of
    expect(offer('the funding officer needs the paperwork')).toBeNull()
    expect(offer('the funding officer needs the paperwork soon')).toBeNull()
    // a thing is not a counterparty
    expect(offer('the website needs the hero image before the 10th')).toBeNull()
    // a question asks; it does not state
    expect(offer('the funding officer needs the paperwork before the tenth?')).toBeNull()
    // a negation is not an obligation
    expect(
      obligationIn("the funding officer doesn't need the paperwork before the 10th"),
    ).toBeNull()
  })

  it('R292_recognised_is_not_offered: a message a reader understood is never offered on top', () => {
    expect(
      todoOffer(
        'the funding officer needs the paperwork before the tenth',
        { recognised: true },
        NOW,
        TZ,
      ),
    ).toBeNull()
  })
})
