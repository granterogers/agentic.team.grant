import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * #375 item 11, found 7 December 2026: a lazy read that lands while a write is out redraws the screen, so the button that
 * was pressed is no longer in the page and `attempt` wrote its sentence (here a refusal) beside a node nobody could see.
 * On Add Source the refusal read as nothing happening at all.
 *
 * `attempt` now speaks beside the SAME control on the new screen, found by its first data- attribute, and only when
 * exactly one element carries it: beside the wrong row of a list would be worse than beside none. A minimal fake DOM is
 * enough, because the property is about which element is chosen, not about layout.
 */

vi.mock('../../web/studio/session.js', () => ({
  heldToken: () => 'signed-in',
  presentable: async () => 'signed-in',
}))
vi.mock('../../web/studio/backend.js', () => ({
  HQ_API: 'https://x.invalid/hq-api',
  UNCONFIGURED: false,
}))
vi.mock('../../web/studio/net.js', () => ({ bounded: async () => new Response('{}') }))

type Fake = {
  attributes: { name: string; value: string }[]
  isConnected: boolean
  disabled: boolean
  said: string
  tone: string
  closest: () => null
  parentElement: {
    querySelector: () => {
      textContent: string
      className: string
      classList: { contains: () => boolean }
    }
  }
}

const control = (name: string, value: string, connected: boolean): Fake => {
  const line = {
    textContent: '',
    className: '',
    classList: { contains: () => false },
  }
  const el: Fake = {
    attributes: [
      { name: 'type', value: 'button' },
      { name, value },
    ],
    isConnected: connected,
    disabled: false,
    get said() {
      return line.textContent
    },
    get tone() {
      return line.className
    },
    closest: () => null,
    parentElement: { querySelector: () => line },
  }
  return el
}

// biome-ignore lint/suspicious/noExplicitAny: a plain browser module has no declaration file
const load = async (): Promise<any> =>
  // @ts-expect-error -- a plain browser module, no declaration file
  await import('../../web/studio/office.js')

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('attempt speaks beside the control that is on the screen now', () => {
  it('a refusal that arrives after a redraw is said beside the redrawn button, which is re-enabled', async () => {
    const pressed = control('data-bc-source-save', '', true)
    const redrawn = control('data-bc-source-save', '', true)
    vi.stubGlobal('CSS', { escape: (s: string) => s })
    vi.stubGlobal('document', {
      querySelectorAll: (sel: string) => (sel === '[data-bc-source-save]' ? [redrawn] : []),
    })
    const { attempt } = await load()
    const result = await attempt(pressed, 'Adding…', async () => {
      pressed.isConnected = false // the lazy read landed and redrew the screen
      redrawn.disabled = true // as drawn mid-write
      throw new Error('This needs a signed-in person. A test member may only decide test traffic.')
    })
    expect(result).toBeNull()
    expect(redrawn.said).toMatch(/signed-in person/)
    expect(redrawn.tone).toMatch(/warn/)
    expect(redrawn.disabled).toBe(false)
  })

  it('CONTROL: with no redraw the sentence stays beside the pressed button', async () => {
    const pressed = control('data-bc-source-save', '', true)
    vi.stubGlobal('CSS', { escape: (s: string) => s })
    vi.stubGlobal('document', { querySelectorAll: () => [] })
    const { attempt } = await load()
    await attempt(pressed, 'Adding…', async () => ({ ok: true }), 'Added.')
    expect(pressed.said).toBe('Added.')
  })

  it('two candidates on the new screen: the sentence is not guessed onto either', async () => {
    const pressed = control('data-tick', 'a', true)
    const one = control('data-tick', 'a', true)
    const two = control('data-tick', 'a', true)
    vi.stubGlobal('CSS', { escape: (s: string) => s })
    vi.stubGlobal('document', { querySelectorAll: () => [one, two] })
    const { attempt } = await load()
    await attempt(pressed, 'Saving…', async () => {
      pressed.isConnected = false
      throw new Error('refused')
    })
    expect(one.said).toBe('')
    expect(two.said).toBe('')
    expect(pressed.said).toBe('refused')
  })
})
