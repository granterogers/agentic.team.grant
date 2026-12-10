/**
 * Poor specialist output and specialist disagreement, judged in code (ADR-0100).
 *
 * `docs/testing/capability-coverage.md` recorded both as not exercised. These are the pure halves: what counts as an
 * answer the person must not be handed, where two colleagues contradict each other, and whether a drawn-together answer
 * kept both sides. Every positive has a control beside it, because the expensive mistakes here run both ways: a good
 * answer judged poor is left out, and a disagreement invented between two colleagues who were answering different parts
 * of the question puts a false "they do not agree" in front of the person.
 */

import { describe, expect, it } from 'vitest'
import {
  conflictSentence,
  conflictsBetween,
  dropsASide,
  figuresIn,
  inventedFigures,
  missingSentence,
  names,
  poorAnswer,
  spoken,
  synthesisProblem,
  type Voice,
  verdictOf,
  whichToGoOn,
} from '../../src/agents/team-answers.ts'

const Q = 'Can we afford the new venue for the March launch, and do we have the staff to run it?'
const GOOD =
  'The venue hire is £4,000 for the day and the launch budget has £12,000 left, so the venue is affordable.'

describe('A. poor specialist output is recognised', () => {
  it('empty, or nothing but punctuation', () => {
    expect(poorAnswer('', Q)?.kind).toBe('empty')
    expect(poorAnswer('   \n ', Q)?.kind).toBe('empty')
    expect(poorAnswer('...', Q)?.kind).toBe('empty')
  })

  it('a refusal: "I can\'t help" and its relatives, with almost nothing else', () => {
    expect(poorAnswer("I can't help with that.", Q)?.kind).toBe('refusal')
    expect(
      poorAnswer('Sorry, I cannot help with this request. Please ask someone else.', Q)?.kind,
    ).toBe('refusal')
    expect(poorAnswer("I don't have enough information to answer that.", Q)?.kind).toBe('refusal')
    expect(poorAnswer('I am unable to look into this.', Q)?.kind).toBe('refusal')
  })

  it('CONTROL: a partial answer that opens with a limitation is an answer', () => {
    expect(
      poorAnswer("I can't confirm the exact figure, but the venue is about £4,000.", Q),
    ).toBeNull()
    expect(
      poorAnswer(
        "I can't see the March rota. The launch budget has £12,000 left and the venue hire is £4,000, so the venue itself is affordable within what finance holds for the launch.",
        Q,
      ),
    ).toBeNull()
  })

  it('working notes: a compiled step name, a tool call, or planning out loud with the machinery', () => {
    expect(poorAnswer('Next: s4:draft.create with the venue figures.', Q)?.kind).toBe(
      'working-notes',
    )
    expect(poorAnswer('{"tool": "db.read", "arguments": {"table": "budget"}}', Q)?.kind).toBe(
      'working-notes',
    )
  })

  it('off-topic: a substantial answer that shares nothing with the question', () => {
    expect(
      poorAnswer(
        'Here is a lovely recipe for banana bread: mash three ripe bananas, fold in melted butter, sugar, one beaten egg, vanilla and flour, then bake for an hour until golden.',
        Q,
      )?.kind,
    ).toBe('off-topic')
  })

  it('CONTROL: a short answer is never judged off-topic, and an on-topic one never is', () => {
    expect(poorAnswer('Yes, £12,000 is left.', Q)).toBeNull()
    expect(poorAnswer(GOOD, Q)).toBeNull()
  })

  it('an answer about another of the office projects, never naming the one it was asked in', () => {
    const projects = { here: 'Spring Launch', others: ['QA 7 Ghost', 'Copify'] }
    expect(
      poorAnswer('On QA 7 Ghost the venue is booked and the team is ready to run it.', Q, projects),
    ).toEqual({ kind: 'other-project', detail: 'QA 7 Ghost' })
  })

  it('CONTROL: naming the project asked in, or a project the question itself named, is not the wrong project', () => {
    const projects = { here: 'Spring Launch', others: ['QA 7 Ghost'] }
    expect(
      poorAnswer('Spring Launch can afford it; QA 7 Ghost spent less last year.', Q, projects),
    ).toBeNull()
    expect(
      poorAnswer(
        'QA 7 Ghost spent £3,000 on its venue.',
        'How does our venue compare with QA 7 Ghost?',
        projects,
      ),
    ).toBeNull()
    // Asked in the office's unnamed place there is no project to be wrong about.
    expect(
      poorAnswer('QA 7 Ghost spent £3,000.', Q, { here: null, others: ['QA 7 Ghost'] }),
    ).toBeNull()
  })
})

describe('A. what is missing is said by name, and why', () => {
  it('each reason has its own honest sentence, naming who', () => {
    expect(missingSentence({ name: 'Oliver', why: 'failed' })).toMatch(
      /^Oliver did not come back with an answer .*unanswered/,
    )
    expect(missingSentence({ name: 'Oliver', why: 'refusal' })).toMatch(/could not help/)
    expect(missingSentence({ name: 'Oliver', why: 'empty' })).toMatch(/came back with nothing/)
    expect(missingSentence({ name: 'Oliver', why: 'other-project', detail: 'QA 7 Ghost' })).toMatch(
      /about QA 7 Ghost, not this one/,
    )
    expect(missingSentence({ name: 'Oliver', why: 'unfinished' })).toMatch(/had not finished/)
  })

  it('a slug with no staff row is said as words, never as an internal name', () => {
    expect(spoken('growth-director', 'growth-director')).toBe('the growth director')
    expect(spoken('Ruby', 'growth-director')).toBe('Ruby')
    // and "the" is not mistaken for the name
    expect(names('the venue is fine', 'the growth director')).toBe(false)
    expect(names('as the growth director said', 'the growth director')).toBe(true)
  })
})

const daniel: Voice = {
  name: 'Daniel',
  evidence: 'verified',
  body: 'The budget allows it: the launch budget has £12,000 left and the venue hire is £4,000.',
}
const oliver: Voice = {
  name: 'Oliver',
  evidence: 'inferred',
  body: 'We do not have the capacity to run it in March: two of the four events staff are on leave.',
}

describe('B. disagreement is found', () => {
  it('a yes and a no on whether it can go ahead, quoted from each', () => {
    expect(verdictOf(daniel.body)?.verdict).toBe('yes')
    expect(verdictOf(oliver.body)?.verdict).toBe('no')
    const [c] = conflictsBetween(daniel, oliver)
    expect(c?.kind).toBe('verdict')
    expect(c?.aSaid).toMatch(/budget allows it/)
    expect(c?.bSaid).toMatch(/do not have the capacity/)
  })

  it('two different figures for the same thing', () => {
    const emma: Voice = {
      name: 'Emma',
      evidence: 'inferred',
      body: 'The venue costs £4,000 for the day.',
    }
    const dan: Voice = { name: 'Daniel', evidence: 'inferred', body: 'The venue will cost £6,500.' }
    const found = conflictsBetween(emma, dan)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({
      kind: 'figure',
      about: 'about the venue',
      aFigures: ['£4000'],
      bFigures: ['£6500'],
    })
  })

  it('two different dates for the same thing', () => {
    const found = conflictsBetween(
      { name: 'Emma', evidence: 'inferred', body: 'The deposit is due on 15 January.' },
      { name: 'Daniel', evidence: 'inferred', body: 'The deposit is due 2026-01-22.' },
    )
    expect(found[0]).toMatchObject({ kind: 'figure', aFigures: ['01-15'], bFigures: ['01-22'] })
  })

  it('CONTROL: different figures about different things are not a disagreement', () => {
    expect(
      conflictsBetween(
        { name: 'Daniel', evidence: 'inferred', body: 'The budget has £12,000 left this quarter.' },
        { name: 'Grace', evidence: 'inferred', body: 'Catering will be £3,000 per head.' },
      ),
    ).toEqual([])
    expect(
      conflictsBetween(
        { name: 'A', evidence: 'inferred', body: 'The launch is on 3 March.' },
        { name: 'B', evidence: 'inferred', body: 'The invoice is due on 10 March.' },
      ),
    ).toEqual([])
  })

  it('CONTROL: the same figure, or two yeses, is agreement', () => {
    expect(
      conflictsBetween(
        { name: 'A', evidence: 'inferred', body: 'The venue costs £4,000.' },
        { name: 'B', evidence: 'inferred', body: 'The venue is £4,000 including VAT.' },
      ),
    ).toEqual([])
    expect(
      conflictsBetween(
        { name: 'A', evidence: 'inferred', body: 'We can afford it.' },
        { name: 'B', evidence: 'inferred', body: 'We have the staff to run it.' },
      ),
    ).toEqual([])
  })

  it('CONTROL: the hand-off sentence of a lead carries no verdict', () => {
    expect(
      verdictOf(
        'I have asked a colleague to look into this and will come back with what they find.',
      ),
    ).toBeNull()
  })
})

describe('B. and said plainly, with which to go on', () => {
  it('who said what, in their words, and the evidence decides which to go on', () => {
    const [c] = conflictsBetween(daniel, oliver)
    if (c === undefined) throw new Error('no conflict')
    const said = conflictSentence(c)
    expect(said).toMatch(/^Daniel and Oliver do not agree on whether this can go ahead\./)
    expect(said).toContain('Daniel: "The budget allows it')
    expect(said).toContain('Oliver: "We do not have the capacity')
    expect(said).toContain(
      "Daniel's answer rests on records they read and Oliver's does not, so Daniel's is the one to go on",
    )
  })

  it('with equal evidence nothing is picked and nothing is split', () => {
    expect(whichToGoOn({ ...daniel, evidence: 'inferred' }, oliver)).toMatch(
      /^Neither answer rests on firmer evidence .* not picked one or split the difference/,
    )
  })

  it('against the lead it says what was said first', () => {
    const [c] = conflictsBetween({ ...daniel, name: 'I', lead: true }, oliver)
    if (c === undefined) throw new Error('no conflict')
    expect(conflictSentence(c)).toMatch(
      /^That is not what I said in my first reply on whether this can go ahead\. I said: "The budget allows it.*" Oliver says: "We do not have the capacity/,
    )
    expect(conflictSentence(c)).toContain('My answer rested on records I read')
  })
})

describe('B. a drawn-together answer keeps both sides', () => {
  const emma: Voice = {
    name: 'Emma',
    evidence: 'inferred',
    body: 'The venue costs £4,000 for the day.',
  }
  const dan: Voice = { name: 'Daniel', evidence: 'inferred', body: 'The venue will cost £6,500.' }
  const [c] = conflictsBetween(emma, dan)
  if (c === undefined) throw new Error('no conflict')

  it('averaging two figures into one neither gave is caught', () => {
    const averaged = 'Emma and Daniel looked at the venue: it will cost about £5,250.'
    expect(dropsASide(averaged, c)).toMatch(/leaves out £4000, £6500/)
    expect(inventedFigures(averaged, [emma.body, dan.body])).toEqual(['£5250'])
  })

  it('choosing one side silently is caught', () => {
    expect(dropsASide('Emma found the venue costs £4,000.', c)).toMatch(/does not name Daniel/)
    expect(dropsASide('Emma says £4,000 and Daniel says £6,500 for the venue.', c)).toMatch(
      /does not say that Emma and Daniel disagree/,
    )
  })

  it('CONTROL: an answer that says they disagree, who said what, passes', () => {
    expect(
      dropsASide(
        'Emma and Daniel disagree on the venue: Emma puts it at £4,000 and Daniel at £6,500.',
        c,
      ),
    ).toBeNull()
    expect(
      synthesisProblem(
        'Emma and Daniel disagree on the venue: Emma puts it at £4,000 and Daniel at £6,500.',
        [emma, dan],
        [c],
        Q,
      ),
    ).toBeNull()
  })

  it('a synthesis that claims an action nobody reported is not sent; one that names nobody may be', () => {
    expect(
      synthesisProblem(
        'Emma and Daniel disagree on the venue (£4,000 against £6,500). I have emailed the venue to confirm the price.',
        [emma, dan],
        [c],
        Q,
      ),
    ).toMatch(/claims something nobody reported doing/)
    // A drawn-together answer need not name each colleague (message-ordering, 10 December 2026): with no disagreement,
    // "Together they find ..." is a good answer, not a dropped finding.
    expect(
      synthesisProblem(
        'Together they find the deposit is the main exposure. Recommendation: negotiate a cap before paying.',
        [emma, dan],
        [],
        'what do you make of the venue contract',
      ),
    ).toBeNull()
  })

  it('figures are read as people write them', () => {
    expect(figuresIn('£4k, 12%, 15th of March, March 3rd and 2026-12-10 for 40 people')).toEqual([
      { kind: 'money', value: '£4000' },
      { kind: 'percent', value: '12%' },
      { kind: 'date', value: '12-10' },
      { kind: 'date', value: '03-15' },
      { kind: 'date', value: '03-03' },
      { kind: 'count', value: '40' },
    ])
    // "4,000 pounds" in the answer is the "£4,000" a colleague gave
    expect(inventedFigures('about 4,000 pounds', ['The venue costs £4,000.'])).toEqual([])
  })
})
