/**
 * The machine key's one rule (#512): the key now always, the key before the last rotation only inside its window, and
 * nothing on anything unreadable.
 */
import { describe, expect, it } from 'vitest'
import {
  MACHINE_KEY_GRACE_CEILING_MS,
  MACHINE_KEY_SECRETS,
  machineKeyMatch,
  machineKeyMatches,
  previousKeyOpen,
  readMachineKeys,
} from '../../src/auth/machine-key.ts'

const NOW = Date.parse('2026-12-09T12:00:00Z')
const keys = (until: string, previous = 'old-key-old-key-old-key-old-key-1') => ({
  current: 'new-key-new-key-new-key-new-key-2',
  previous,
  previousUntil: until,
})
const inAnHour = new Date(NOW + 3_600_000).toISOString()

describe('the machine key rule', () => {
  it('accepts the key now, with or without a window', async () => {
    expect(await machineKeyMatch('new-key-new-key-new-key-new-key-2', keys(''), NOW)).toBe(
      'current',
    )
    expect(await machineKeyMatch('new-key-new-key-new-key-new-key-2', keys(inAnHour), NOW)).toBe(
      'current',
    )
  })

  it('accepts the previous key inside its window only', async () => {
    const old = 'old-key-old-key-old-key-old-key-1'
    expect(await machineKeyMatch(old, keys(inAnHour), NOW)).toBe('previous')
    expect(await machineKeyMatch(old, keys(inAnHour), NOW + 3_600_000)).toBeNull()
    expect(await machineKeyMatch(old, keys(inAnHour), NOW + 3_600_001)).toBeNull()
  })

  it('fails closed on a window it cannot read, a missing one, or one past the ceiling', async () => {
    const old = 'old-key-old-key-old-key-old-key-1'
    expect(await machineKeyMatches(old, keys(''), NOW)).toBe(false)
    expect(await machineKeyMatches(old, keys('next tuesday'), NOW)).toBe(false)
    const tooFar = new Date(NOW + MACHINE_KEY_GRACE_CEILING_MS + 60_000).toISOString()
    expect(await machineKeyMatches(old, keys(tooFar), NOW)).toBe(false)
    const atCeiling = new Date(NOW + MACHINE_KEY_GRACE_CEILING_MS).toISOString()
    expect(await machineKeyMatches(old, keys(atCeiling), NOW)).toBe(true)
  })

  it('refuses everything when no key is configured, and refuses empty and wrong bearers', async () => {
    expect(
      await machineKeyMatches(
        'anything',
        { current: '', previous: 'anything', previousUntil: inAnHour },
        NOW,
      ),
    ).toBe(false)
    expect(await machineKeyMatches('', keys(inAnHour), NOW)).toBe(false)
    expect(await machineKeyMatches(null, keys(inAnHour), NOW)).toBe(false)
    expect(await machineKeyMatches('new-key-new-key-new-key-new-key-3', keys(inAnHour), NOW)).toBe(
      false,
    )
  })

  it('an empty previous key is never matched, even by an empty bearer or inside a window', async () => {
    expect(previousKeyOpen(keys(inAnHour, ''), NOW)).toBe(false)
    expect(await machineKeyMatches('', keys(inAnHour, ''), NOW)).toBe(false)
  })

  it('reads the three function secrets by name', () => {
    const env: Record<string, string> = {
      HQ_API_TOKEN: 'a',
      HQ_API_TOKEN_PREVIOUS: 'b',
      HQ_API_TOKEN_PREVIOUS_UNTIL: 'c',
    }
    expect(readMachineKeys((k) => env[k])).toEqual({
      current: 'a',
      previous: 'b',
      previousUntil: 'c',
    })
    expect(readMachineKeys(() => undefined)).toEqual({
      current: '',
      previous: '',
      previousUntil: '',
    })
    expect(Object.values(MACHINE_KEY_SECRETS)).toEqual(Object.keys(env))
  })
})
