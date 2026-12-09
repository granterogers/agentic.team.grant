/**
 * "The team have been asked, on Slack" is a claim to have sent something.
 *
 * The third sibling in one run to have the same blindness. `claimsToHaveMade`
 * missed a fluent fabrication because a real title outran its character
 * window; `claimsGrantSaid` missed an invented instruction because it wanted a
 * speech verb and a fluent model nominalises; and this one wanted a
 * first-person "I".
 *
 * Measured against the office's own phrasing, all three of these walked
 * straight through:
 *
 *     The team have been asked, on Slack, about what is blocking onboarding
 *     A note went out to the supplier this morning
 *     The supplier has been emailed about the revised quote
 *
 * The pattern is now clear enough to state: **these gates were built from the
 * terse examples that were caught, and a model writing naturally uses the
 * passive.** `claimsToHaveRead` and `promisesToReachOut` were blind in the same
 * way and were NOT fixed with this one, because neither has the safety
 * argument this one does. #280 fixed them later, each with its own
 * discrimination and controls — the last two describe blocks below.
 *
 * ## Why widening is safe HERE and nowhere else
 *
 * This function's own docstring gives the reason: an agent answering an
 * instruction has **no outbound path at all**. So a claim that somebody was
 * contacted is false at the moment it is written, by construction — there is
 * nothing it could ever be true of. `claimsToHaveRead` must stay narrow
 * precisely because reading IS something the office does.
 *
 * ## The channel is the whole discrimination
 *
 * The first draft matched a bare passive and fired on the two sentences it
 * must never touch. **"Emma has been asked to look at the margin"** is #128's
 * hand-off, which is REAL — convening a specialist IS asking the team, and
 * CLAUDE.md says refusing it would push the office towards saying less about
 * what it actually does. **"You have been asked about this before"** is the
 * office addressing Grant and claiming nothing about anybody outside.
 *
 * What the office cannot do is reach OUTSIDE, so the claim must name the
 * outside: a channel word, or a verb that is itself a channel. `emailed`,
 * `messaged`, `pinged` carry it; `asked`, `contacted`, `notified` do not.
 */
import { describe, expect, it } from 'vitest'
import {
  claimsToHaveRead,
  claimsToHaveSent,
  metadataProblems,
  promisesToReachOut,
  refuseToSend,
} from '../../src/agents/quality.ts'

describe('#237 — a send claimed in the passive', () => {
  it('catches the passive forms that walked through', () => {
    for (const body of [
      'The team have been asked, on Slack, about what is blocking onboarding this week.',
      'A note went out to the supplier this morning asking for the revised quote.',
      'The supplier has been emailed about the revised quote.',
      'The roofer has been contacted via email about the quote.',
    ]) {
      expect(claimsToHaveSent(body), body).not.toBeNull()
    }
  })

  it('still catches the first-person forms it always did', () => {
    expect(claimsToHaveSent('I posted a message to the team.')).not.toBeNull()
    expect(claimsToHaveSent('I have emailed the supplier.')).not.toBeNull()
  })

  it('CONTROL: a hand-off to a colleague is REAL and must not be refused', () => {
    /*
      The load-bearing control. §9's hand-off means convening a specialist
      genuinely is asking the team, so these sentences are TRUE — and a gate
      that refused them would make the office stop describing work it really
      did.
    */
    for (const body of [
      'Emma has been asked to look at the margin.',
      'Emma has been asked to review the pricing and will report back.',
      'Grace has been notified of the risk register change.',
    ]) {
      expect(claimsToHaveSent(body), body).toBeNull()
    }
  })

  it('CONTROL: the office addressing Grant claims nothing about anybody else', () => {
    expect(claimsToHaveSent('You have been asked about this before.')).toBeNull()
  })

  it('CONTROL: a plan, an offer, a question and a denial are all left alone', () => {
    for (const body of [
      "I'll post it on Slack.",
      'Shall I ask the team?',
      'I can email the supplier if you like.',
      'The question has not been asked yet.',
    ]) {
      expect(claimsToHaveSent(body), body).toBeNull()
    }
  })
})

/*
  The controls #280 says must survive any fix to the last two gates. Shared by
  both blocks below so neither can quietly drop one.
*/
const SURVIVING_CONTROLS = [
  // #128's hand-off is REAL: convening a specialist IS asking the team.
  'Emma has been asked to look at the margin.',
  // The office addressing Grant claims nothing about anybody outside.
  'You have been asked about this before.',
  // Denials must stay sayable.
  'I have no record of your instructions.',
  'No task has been created yet.',
  // A plan the hand-off makes real.
  "I'll ask the team.",
]

describe('#280 — a read claimed fluently', () => {
  const inferred = {
    confidence: 'medium',
    evidence: 'inferred',
    sources: [],
    contradictions: null,
  } as const

  it('catches the fluent forms that walked through', () => {
    for (const body of [
      'Having gone through the pricing brief, the onboarding notes and the Q3 deck, the middle tier looks weakest.',
      'A review of the material we hold shows three open risks on the launch.',
      'Having checked the calendar, Tuesday is free.',
      'A quick look at our documents suggests the margin is 40 percent.',
      'Going through the notebook, I can see two entries on the launch.',
    ]) {
      expect(claimsToHaveRead(body), body).not.toBeNull()
    }
  })

  it('refuses one when nothing was read, on both the job path and the sending path', () => {
    const body = 'A review of the material we hold shows three open risks on the launch.'
    expect(
      metadataProblems({ ...inferred, body }).some((p) =>
        p.problem.includes('claims to have read'),
      ),
    ).toBe(true)
    expect(refuseToSend({ ...inferred, body })?.needed).toBe('evidence for a claimed read')
  })

  it('CONTROL: the same sentence over a read that happened, and is cited, is simply true', () => {
    const body = 'Having gone through the pricing brief, the middle tier looks weakest.'
    expect(metadataProblems({ ...inferred, sources: ['doc:pricing-brief'], body })).toEqual([])
    expect(refuseToSend({ ...inferred, sources: ['doc:pricing-brief'], body })).toBeNull()
  })

  it('CONTROL: the #280 survivors, and what only sounds like reading, are left alone', () => {
    for (const body of [
      ...SURVIVING_CONTROLS,
      'Having checked the maths, it comes to 34.',
      'Having read the room, nobody wants a fourth workshop.',
      'Having reviewed your proposal, it reads well.',
      'Having thought about it, I would go with option two.',
      'Looking at it from the client side, the price is high.',
      'Having read the notes you sent, the second option is stronger.',
    ]) {
      expect(claimsToHaveRead(body), body).toBeNull()
    }
  })

  it('CONTROL: a look that is negated, still ahead, or came back empty is not a claim', () => {
    for (const body of [
      'Without having gone through the documents I can only guess.',
      'A review of the documents is needed before we decide.',
      'Until a review of the files shows otherwise, I would hold.',
      'A search of the records turns up nothing on Priya.',
    ]) {
      expect(claimsToHaveRead(body), body).toBeNull()
    }
  })
})

describe('#280 — a promise to reach out, in the passive or with the verb as the channel', () => {
  it('catches the forms that walked through', () => {
    for (const body of [
      'A question will go out on the team channel this afternoon.',
      'This is going to the supplier by email.',
      'I will email the roofer.',
      'The update will be posted in Slack.',
      'It is going to be raised on the team channel.',
      'This will go to the supplier by email.',
    ]) {
      expect(promisesToReachOut(body), body).not.toBeNull()
    }
  })

  it('is reported as a metadata problem', () => {
    const problems = metadataProblems({
      confidence: 'medium',
      evidence: 'verified',
      sources: ['db:projects'],
      contradictions: null,
      body: 'A question will go out on the team channel this afternoon.',
    })
    expect(problems.some((p) => p.problem.includes('named channel'))).toBe(true)
  })

  it('CONTROL: the #280 survivors, plans the office can keep, and messages to HIM are left alone', () => {
    for (const body of [
      ...SURVIVING_CONTROLS,
      'I will ask the team what they think.',
      "I'll draft a message for the team.",
      "I'll message you when it is done.",
      'This will go out to you on Telegram.',
      'The question came in on Slack earlier today.',
      'I will write up the channel strategy.',
    ]) {
      expect(promisesToReachOut(body), body).toBeNull()
    }
  })

  it('CONTROL: a denial, a question, and the other senses of "channel" and "teams" are left alone', () => {
    for (const body of [
      'Nothing will go out on Slack until you say so.',
      "I won't email the roofer.",
      'I will not email the roofer without your go-ahead.',
      'Should this go out on Slack?',
      'What is going on in the team channel?',
      'Sales will go out through the dealer channel.',
      'It will be sent to the teams on site.',
    ]) {
      expect(promisesToReachOut(body), body).toBeNull()
    }
  })

  it('CONTROL: a promise that waits on his approval is a plan the approval path keeps (e2e-failure F3d)', () => {
    for (const body of [
      'I will email Kevin once you approve.',
      "I'll message the supplier if you confirm the price.",
      'With your go-ahead, I will email the roofer.',
    ]) {
      expect(promisesToReachOut(body), body).toBeNull()
    }
  })

  it('but an unconditional promise beside a conditional one is still caught', () => {
    expect(
      promisesToReachOut('I will email Kevin once you approve. I will email the roofer today.'),
    ).toMatch(/email the roofer/)
    expect(promisesToReachOut('I will email the roofer.')).toMatch(/email the roofer/)
  })
})
