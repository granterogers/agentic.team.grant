/*
  #375 item 2: "Ask again" on a slow turn is drawn only where asking again is the same request.

  chat.js marks a Sample visitor's waiting row `askAgain: false`, because the visitor's door (`sample_say`) names every
  call afresh and would file a second job. The Team HQ chat row must then draw no "Ask again" for it, while a person's
  slow row (which the office files once, keyed on the message's name) keeps it, and a failed row keeps "Try again".
*/
import { describe, expect, it } from 'vitest'

// Through a variable, as tests/bc does: the studio is plain JavaScript with no types.
const WHERE = '../../web/studio/bc/miniatures.js'
const { said_ } = (await import(WHERE)) as { said_: (m: Record<string, unknown>) => string }

const slow = (extra: Record<string, unknown> = {}) => ({
  id: 'm1',
  from: 'research-lead',
  text: '',
  waiting: 'slow',
  pending: true,
  inflight: true,
  said: 'Is the venue confirmed?',
  since: Date.now() - 95_000,
  ...extra,
})

describe('Ask again on a slow turn (#375 item 2)', () => {
  it("a person's slow turn offers Ask again", () => {
    expect(said_(slow())).toContain('data-bc-chatretry="m1"')
    expect(said_(slow({ askAgain: true }))).toContain('>Ask again<')
  })

  it("a Sample visitor's slow turn does not", () => {
    const html = said_(slow({ askAgain: false }))
    expect(html).not.toContain('data-bc-chatretry')
    expect(html).toContain('No answer yet')
  })

  it("a visitor's failed turn, which never reached the office, can still be tried again", () => {
    const html = said_(
      slow({
        askAgain: false,
        waiting: 'failed',
        bad: true,
        text: 'I could not reach the office: offline',
      }),
    )
    expect(html).toContain('>Try again<')
  })
})
