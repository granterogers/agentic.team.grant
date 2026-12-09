/**
 * #512: the register of who holds the machine key is complete and current, and every door that accepts the key applies
 * the one rule (src/auth/machine-key.ts) with the rotation's grace window. The live half is `npm run check:machine-key`.
 */
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  findHolders,
  readRegister,
  readTree,
  registerControls,
  registerProblems,
} from '../../src/ops/machine-key-register.ts'

describe('R512 the register of machine-key holders', () => {
  const register = readRegister('.')
  const found = findHolders(readTree('.'))

  it('the detector can fail: an unlisted reader and a stale entry are refused, a complete register is accepted', () => {
    for (const c of registerControls()) expect(c.ok, `${c.name}: ${c.detail}`).toBe(true)
  })

  it('finds the holders it must (a scan that finds nothing proves nothing)', () => {
    expect(found.size).toBeGreaterThanOrEqual(40)
    for (const p of [
      'supabase/functions/hq-api/index.ts',
      'supabase/functions/signin/index.ts',
      'supabase/functions/voice/index.ts',
      'supabase/functions/voice-token/index.ts',
      'scripts/deploy/hq.ts',
      'scripts/verify/hq.ts',
      'scripts/verify/lib/sign-in.ts',
      'web/studio/office.js',
      'src/ops/machine-key-rotation.ts',
    ])
      expect(found.has(p), p).toBe(true)
    expect([...found.keys()].some((p) => p.startsWith('scripts/isolated/'))).toBe(false)
  })

  it('lists every file that holds the key, and nothing that no longer does', () => {
    expect(registerProblems(found, register)).toEqual([])
  })

  it('names files that exist, and holders the code cannot see by hand (devices, messages, stores)', () => {
    for (const h of register.holders) for (const p of h.paths) expect(existsSync(p), p).toBe(true)
    const kinds = new Set(register.holders.map((h) => h.kind))
    for (const k of ['function', 'script', 'device', 'message', 'store'])
      expect(kinds.has(k as never), k).toBe(true)
  })

  it('carries no value: nothing in it is shaped like a key', () => {
    const text = readFileSync('docs/ops/machine-key-holders.json', 'utf8')
    expect(text).not.toMatch(/[A-Za-z0-9_-]{40,}/)
  })
})

describe('R512 every door applies the rotation rule', () => {
  it('hq-api and signin read the three secrets through readMachineKeys and compare with machineKeyMatches', () => {
    for (const f of ['supabase/functions/hq-api/index.ts', 'supabase/functions/signin/index.ts']) {
      const src = readFileSync(f, 'utf8')
      expect(src, f).toMatch(/readMachineKeys\(\(name\) => Deno\.env\.get\(name\)\)/)
      expect(src, f).toMatch(/await machineKeyMatches\(presented, MACHINE_KEYS\)/)
      // The comparison is no longer written out by hand beside it.
      expect(src, f).not.toMatch(/digest\(HQ_TOKEN\)/)
    }
  })

  it('voice and voice-token hand the previous key and its window to the shared verifier', () => {
    for (const f of [
      'supabase/functions/voice/index.ts',
      'supabase/functions/voice-token/index.ts',
    ]) {
      const src = readFileSync(f, 'utf8')
      expect(src, f).toMatch(/hqTokenPrevious: Deno\.env\.get\('HQ_API_TOKEN_PREVIOUS'\)/)
      expect(src, f).toMatch(
        /hqTokenPreviousUntil: Deno\.env\.get\('HQ_API_TOKEN_PREVIOUS_UNTIL'\)/,
      )
    }
  })

  it('deploy:hq no longer rotates: --rotate-token refuses and names the command that does', () => {
    const src = readFileSync('scripts/deploy/hq.ts', 'utf8')
    expect(src).toMatch(
      /--rotate-token[\s\S]{0,400}machine-key:rotate[\s\S]{0,200}process\.exit\(2\)/,
    )
    expect(src).not.toMatch(/token ROTATED/)
  })
})
