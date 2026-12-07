import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// #375 item 8 (verify:basecamp-running on the TEST office): the Running work row printed the job's kind.
const WHERE = '../../web/studio/bc/shell.js'
const { runningTitle } = (await import(WHERE)) as { runningTitle: (ask: unknown) => string }

describe('R375 the Running work row says what the work is in words', () => {
  it('a known kind reads in words, as a title', () => {
    expect(runningTitle('office.instruction')).toBe('Your message')
    expect(runningTitle('office.synthesise')).toBe('Pulling the answers together')
  })
  it('an unknown kind, or none, reads "Work" and never the machine name', () => {
    expect(runningTitle('office.some_new_kind')).toBe('Work')
    expect(runningTitle(undefined)).toBe('Work')
  })
  it('the row uses it, and a reason that is only "waiting" is not repeated', () => {
    const src = readFileSync('web/studio/bc/shell.js', 'utf8')
    expect(src).toContain('${esc(runningTitle(r.ask))}')
    expect(src).not.toContain("${esc(r.ask ?? 'Work')}")
    expect(src).toMatch(/!\/\^waiting\\\.\?\$\/i\.test\(r\.blocked\.trim\(\)\)/)
  })
})
