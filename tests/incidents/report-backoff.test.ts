/*
  #413 (1164): the worker leaves the reminder base to the database, so the setting incidents.remind_base_hours and the
  backoff (base, 3 × base, weekly) decide. A caller that names its own base still can. Either order of deploy is safe:
  0879's incident_seen reads a null base as 24.
*/
import { describe, expect, it } from 'vitest'
import type { SqlExecutor } from '../../src/db/executor.ts'
import { seeProblem } from '../../src/incidents/report.ts'

const OFFICE = '11111111-1111-4111-8111-111111111111'
const recording = (answer: unknown) => {
  const seen: string[] = []
  const db = {
    execute: async (sql: string) => {
      seen.push(sql)
      return { rows: [{ r: answer }] }
    },
  } as unknown as SqlExecutor
  return { db, seen }
}

describe('R413 the reminder base is the database’s', () => {
  it('passes no base of its own unless asked, so the setting and the backoff decide', async () => {
    const { db, seen } = recording({ notify: false, reason: 'quiet', occurrences: 3 })
    const v = await seeProblem(db, OFFICE, 'google', 'revoked', {})
    expect(seen[0]).toMatch(/app\.incident_seen\(.*'\{\}'::jsonb, null\) as r$/)
    expect(seen[0]).not.toMatch(/, 24\)/)
    expect(v).toEqual({ notify: false, reason: 'quiet', occurrences: 3 })
  })

  it('passes a base a caller names, whole and at least one hour', async () => {
    const a = recording({ notify: true, reason: 'reminder', occurrences: 9 })
    expect((await seeProblem(a.db, OFFICE, 'google', 'revoked', {}, 6.7)).reason).toBe('reminder')
    expect(a.seen[0]).toMatch(/::jsonb, 6\) as r$/)
    const b = recording({ notify: true, reason: 'reminder', occurrences: 9 })
    await seeProblem(b.db, OFFICE, 'google', 'revoked', {}, 0)
    expect(b.seen[0]).toMatch(/::jsonb, 1\) as r$/)
    const c = recording({ notify: true, reason: 'reminder', occurrences: 9 })
    await seeProblem(c.db, OFFICE, 'google', 'revoked', {}, Number.NaN)
    expect(c.seen[0]).toMatch(/::jsonb, null\) as r$/)
  })

  it('reads the additive keys 1164 returns without changing its answer', async () => {
    const { db } = recording({
      incident_id: 'x',
      notify: true,
      reason: 'reminder',
      occurrences: 40,
      told_count: 3,
      remind_after_hours: 168,
    })
    expect(await seeProblem(db, OFFICE, 'google', 'revoked', {})).toEqual({
      notify: true,
      reason: 'reminder',
      occurrences: 40,
    })
  })
})
