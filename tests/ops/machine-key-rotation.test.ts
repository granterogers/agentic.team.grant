/**
 * #512: the machine key rotation's steps, against a stand-in vault and platform. The replica rehearsal
 * (scripts/isolated/machine-key-rotation.ts) runs the same steps against real SQL and the real functions; this pins the
 * decisions that need no database: what is refused, what is written in which order, what is put back, and that no key ever
 * appears in what it says.
 */
import { describe, expect, it } from 'vitest'
import { MACHINE_KEY_SECRETS } from '../../src/auth/machine-key.ts'
import type { SqlExecutor } from '../../src/db/executor.ts'
import {
  type FunctionSecretsPort,
  finishMachineKeyRotation,
  MACHINE_KEY_GRACE_DEFAULT_MINUTES,
  MACHINE_KEY_VAULT,
  machineKeyStatus,
  redact,
  rollbackMachineKeyRotation,
  rotateMachineKey,
  sha256,
} from '../../src/ops/machine-key-rotation.ts'

const OLD = 'old-machine-key-old-machine-key-old-1'
const NEW = 'new-machine-key-new-machine-key-new-2'
const NOW = Date.parse('2026-12-09T12:00:00Z')
const HOUR = 3_600_000

const unq = (s: string): string => s.replace(/''/g, "'")

/** A vault that understands the four statements the rotation sends, and can be told to fail a write. */
const fakeVault = (initial: Record<string, string>) => {
  const rows = new Map(Object.entries(initial))
  let failWrites = false
  const sent: string[] = []
  const db: SqlExecutor = {
    kind: 'fake-vault',
    execute: async (sql: string) => {
      sent.push(sql)
      if (/from vault\.decrypted_secrets/.test(sql))
        return { rows: [...rows].map(([name, v]) => ({ name, v })) }
      if (failWrites) throw new Error(`could not store: value ${NEW} rejected`)
      const staged = new Map(rows)
      for (const m of sql.matchAll(/app\.store_secret\('([^']+)', '((?:[^']|'')*)'/g))
        staged.set(m[1] as string, unq(m[2] as string))
      const del = /delete from vault\.secrets\s+where name in \(([^)]*)\)/.exec(sql)
      if (del !== null)
        for (const m of (del[1] as string).matchAll(/'([^']+)'/g)) staged.delete(m[1] as string)
      rows.clear()
      for (const [k, v] of staged) rows.set(k, v)
      return { rows: [] }
    },
  }
  return { db, rows, sent, failNext: () => (failWrites = true) }
}

/** The platform's function secrets: listed by digest, written whole per request. */
const fakePlatform = (initial: Record<string, string>) => {
  const held = new Map(Object.entries(initial))
  const calls: string[] = []
  let listable = true
  const port: FunctionSecretsPort = {
    list: async () => (listable ? new Map([...held].map(([k, v]) => [k, sha256(v)])) : null),
    set: async (s) => {
      calls.push(`set ${s.map((x) => x.name).join(',')}`)
      for (const x of s) held.set(x.name, x.value)
    },
    remove: async (names) => {
      calls.push(`remove ${names.join(',')}`)
      for (const n of names) held.delete(n)
    },
  }
  return { port, held, calls, unlistable: () => (listable = false) }
}

const world = () => {
  const vault = fakeVault({ [MACHINE_KEY_VAULT.current]: OLD })
  const platform = fakePlatform({ [MACHINE_KEY_SECRETS.current]: OLD })
  let now = NOW
  const deps = { db: vault.db, secrets: platform.port, now: () => now, newKey: () => NEW }
  return { vault, platform, deps, advance: (ms: number) => (now += ms) }
}

const said = (o: { lines: readonly string[] }) => o.lines.join('\n')

describe('R512 rotating the machine key', () => {
  it('the default window is an hour', () => {
    expect(MACHINE_KEY_GRACE_DEFAULT_MINUTES).toBe(60)
  })

  it('a dry run checks, plans and writes nothing', async () => {
    const w = world()
    const out = await rotateMachineKey(w.deps, { graceMs: HOUR, dryRun: true })
    expect(out.ok).toBe(true)
    expect(said(out)).toContain('nothing was written')
    expect(w.platform.calls).toEqual([])
    expect(w.vault.rows.get(MACHINE_KEY_VAULT.current)).toBe(OLD)
    expect(w.vault.sent.some((s) => s.includes('store_secret'))).toBe(false)
  })

  it('rotates: functions first in one request, then the vault in one statement, and reads both back', async () => {
    const w = world()
    const out = await rotateMachineKey(w.deps, { graceMs: HOUR, dryRun: false })
    expect(out.ok).toBe(true)
    expect(out.previousUntil).toBe(new Date(NOW + HOUR).toISOString())
    expect(w.platform.calls).toEqual([
      `set ${MACHINE_KEY_SECRETS.current},${MACHINE_KEY_SECRETS.previous},${MACHINE_KEY_SECRETS.previousUntil}`,
    ])
    expect(w.platform.held.get(MACHINE_KEY_SECRETS.current)).toBe(NEW)
    expect(w.platform.held.get(MACHINE_KEY_SECRETS.previous)).toBe(OLD)
    expect(w.vault.rows.get(MACHINE_KEY_VAULT.current)).toBe(NEW)
    expect(w.vault.rows.get(MACHINE_KEY_VAULT.previous)).toBe(OLD)
    expect(w.vault.sent.filter((s) => s.includes('store_secret'))).toHaveLength(1)
    expect(said(out)).not.toContain(NEW)
    expect(said(out)).not.toContain(OLD)
    expect(said(out)).not.toContain(sha256(NEW))
  })

  it('refuses a second rotation while a window is open, and allows one after it', async () => {
    const w = world()
    await rotateMachineKey(w.deps, { graceMs: HOUR, dryRun: false })
    const again = await rotateMachineKey(
      { ...w.deps, newKey: () => `${NEW}-x` },
      { graceMs: HOUR, dryRun: false },
    )
    expect(again.ok).toBe(false)
    expect(said(again)).toMatch(/window is already open/)
    w.advance(HOUR + 1)
    const after = await rotateMachineKey(
      { ...w.deps, newKey: () => `${NEW}-third` },
      { graceMs: HOUR, dryRun: false },
    )
    expect(after.ok).toBe(true)
    expect(w.vault.rows.get(MACHINE_KEY_VAULT.previous)).toBe(NEW)
  })

  it('refuses when the functions do not hold the vault key, or cannot be listed', async () => {
    const w = world()
    w.platform.held.set(MACHINE_KEY_SECRETS.current, 'something-else-entirely-1234567890')
    const drift = await rotateMachineKey(w.deps, { graceMs: HOUR, dryRun: false })
    expect(drift.ok).toBe(false)
    expect(said(drift)).toMatch(/run deploy:hq/)
    const u = world()
    u.platform.unlistable()
    expect((await rotateMachineKey(u.deps, { graceMs: HOUR, dryRun: false })).ok).toBe(false)
    expect(w.platform.calls).toEqual([])
    expect(u.platform.calls).toEqual([])
  })

  it('refuses a window of zero or past the ceiling, and a vault with no key', async () => {
    const w = world()
    expect((await rotateMachineKey(w.deps, { graceMs: 0, dryRun: false })).ok).toBe(false)
    expect((await rotateMachineKey(w.deps, { graceMs: 8 * 24 * HOUR, dryRun: false })).ok).toBe(
      false,
    )
    const empty = { ...w.deps, db: fakeVault({}).db }
    expect((await rotateMachineKey(empty, { graceMs: HOUR, dryRun: false })).ok).toBe(false)
    expect(w.platform.calls).toEqual([])
  })

  it('puts the functions back when the vault write fails, and the error carries no key', async () => {
    const w = world()
    w.vault.failNext()
    const err = await rotateMachineKey(w.deps, { graceMs: HOUR, dryRun: false }).catch(
      (e: Error) => e,
    )
    expect(err).toBeInstanceOf(Error)
    const message = (err as Error).message
    expect(message).toContain('put back')
    expect(message).not.toContain(NEW)
    expect(message).toContain('[key]')
    expect(w.platform.held.get(MACHINE_KEY_SECRETS.current)).toBe(OLD)
    expect(w.platform.held.has(MACHINE_KEY_SECRETS.previous)).toBe(false)
    expect(w.vault.rows.get(MACHINE_KEY_VAULT.current)).toBe(OLD)
  })

  it('finish waits for the window (or --now), then removes the old key from both places', async () => {
    const w = world()
    await rotateMachineKey(w.deps, { graceMs: HOUR, dryRun: false })
    const early = await finishMachineKeyRotation(w.deps, { early: false, dryRun: false })
    expect(early.ok).toBe(false)
    expect(w.vault.rows.has(MACHINE_KEY_VAULT.previous)).toBe(true)
    w.advance(HOUR + 1)
    const done = await finishMachineKeyRotation(w.deps, { early: false, dryRun: false })
    expect(done.ok).toBe(true)
    expect(w.vault.rows.has(MACHINE_KEY_VAULT.previous)).toBe(false)
    expect(w.vault.rows.has(MACHINE_KEY_VAULT.previousUntil)).toBe(false)
    expect(w.platform.held.has(MACHINE_KEY_SECRETS.previous)).toBe(false)
    expect(w.platform.held.get(MACHINE_KEY_SECRETS.current)).toBe(NEW)
    expect(w.vault.rows.get(MACHINE_KEY_VAULT.current)).toBe(NEW)
  })

  it('rollback inside the window makes the old key the key again; outside it, refuses', async () => {
    const w = world()
    await rotateMachineKey(w.deps, { graceMs: HOUR, dryRun: false })
    const back = await rollbackMachineKeyRotation(w.deps, { dryRun: false })
    expect(back.ok).toBe(true)
    expect(w.platform.held.get(MACHINE_KEY_SECRETS.current)).toBe(OLD)
    expect(w.vault.rows.get(MACHINE_KEY_VAULT.current)).toBe(OLD)
    expect(w.vault.rows.has(MACHINE_KEY_VAULT.previous)).toBe(false)
    expect((await rollbackMachineKeyRotation(w.deps, { dryRun: false })).ok).toBe(false)
  })

  it('status says presence, agreement and the window, never a value', async () => {
    const w = world()
    await rotateMachineKey(w.deps, { graceMs: HOUR, dryRun: false })
    const s = said(await machineKeyStatus(w.deps))
    expect(s).toMatch(/open until/)
    expect(s).toMatch(/equal to the vault/)
    expect(s).not.toContain(NEW)
    expect(s).not.toContain(sha256(NEW))
  })

  it('redact replaces every key in a message and leaves short strings alone', () => {
    expect(redact(`a ${OLD} b ${NEW} c ${OLD}`, [OLD, NEW])).toBe('a [key] b [key] c [key]')
    expect(redact('abc', ['ab'])).toBe('abc')
  })
})
