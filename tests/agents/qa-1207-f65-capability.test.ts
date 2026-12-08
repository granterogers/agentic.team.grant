/**
 * QA F65 (7 December 2026): a wrong "I can't" is replaced, not followed by a correction.
 *
 * R37 read: "I can't post directly to Slack from here … (Correction, from the system rather than from me: this office
 * CAN do that …)". Two voices saying opposite things leave the person to judge which is right. The sentence holding the
 * misstatement is now replaced by the true one in the same voice; the appended correction is only the fallback.
 */

import { describe, expect, it } from 'vitest'
import type { Capability } from '../../src/agents/capability.ts'
import { capabilityLies, withCapabilityCorrected } from '../../src/agents/capability-claims.ts'

const office = (over: Partial<Capability> = {}): Capability => ({
  reach: [{ service: 'Telegram', reachable: true, detail: null }],
  can: [
    {
      tool: 'document.create',
      what: 'Produce a finished, typeset PDF document and deliver it on the channel that asked',
      verbs: ['produce a real PDF and deliver it on this channel'],
      inReply: true,
    },
  ],
  mustAsk: [],
  cannot: [],
  declined: [],
  ...over,
})

describe('QA F65: the wrong sentence is replaced', () => {
  it('R37-shaped: the false denial sentence becomes the true one and nothing is appended', () => {
    const said =
      "Here is the plan for the launch. I can't create a PDF directly in Telegram, but I'll build a Notion page instead. Tell me which sections you want."
    const lie = capabilityLies(said, office())[0]
    expect(lie?.verdict).toBe('false_denial')
    if (lie === undefined) return
    const fixed = withCapabilityCorrected(said, 'false_denial', lie.what, lie.quote)
    expect(fixed).not.toBeNull()
    expect(fixed).toMatch(
      /^Here is the plan for the launch\. I can do that from here \(Produce a finished/,
    )
    expect(fixed).toMatch(/Tell me which sections you want\.$/)
    expect(fixed).not.toMatch(/can't create a PDF/i)
    expect(fixed).not.toMatch(/Correction, from the system/)
  })

  it('a denial at the very start of the reply is replaced too', () => {
    const said = 'I am not able to produce a PDF for you. Shall I write it here instead?'
    const lie = capabilityLies(said, office())[0]
    if (lie === undefined) throw new Error('expected a verdict')
    const fixed = withCapabilityCorrected(said, 'false_denial', lie.what, lie.quote) ?? ''
    expect(fixed.startsWith('I can do that from here (')).toBe(true)
    expect(fixed).toMatch(/Shall I write it here instead\?$/)
  })

  it('a false offer reads as switched off, in the first person', () => {
    const fixed = withCapabilityCorrected(
      'Sure. I will post it to Slack now. Anything else?',
      'false_offer',
      'Post a message to Slack.',
      'I will post it to Slack now',
    )
    expect(fixed).toBe(
      'Sure. I cannot do that here, because it is switched off (Post a message to Slack). Anything else?',
    )
  })

  it('CONTROL: a quote that is not in the reply returns null, so the caller appends the correction', () => {
    expect(
      withCapabilityCorrected(
        'Nothing like that here.',
        'false_denial',
        'x',
        'I cannot post to Slack',
      ),
    ).toBeNull()
    expect(withCapabilityCorrected('Anything.', 'false_denial', 'x', '   ')).toBeNull()
  })

  it('CONTROL: an answer with no misstatement yields no verdict, so it is left alone', () => {
    expect(capabilityLies('Here is your PDF. It has three sections.', office())).toHaveLength(0)
  })
})
