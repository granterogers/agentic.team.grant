/**
 * #514 (ADR-0093): who a delivery reaches is derived from where it goes, and the boundary is given the larger of that
 * and what was declared.
 *
 * The pure half (`destination.ts`) and the wiring in the REAL `mayAct` over a fake executor that records what reached
 * `app.authorize_effect`. The replica proof `outside-floor-from-destination` drives the same thing against the real
 * functions; this holds the cases a database cannot produce on demand (the derivation's own function failing).
 */
import { describe, expect, it } from 'vitest'
import { mayAct } from '../../src/agents/approval.ts'
import {
  type Destination,
  delivers,
  deliversTo,
  destinationToAsk,
  reachOf,
  readDerived,
  to,
} from '../../src/agents/destination.ts'
import type { SqlExecutor } from '../../src/db/executor.ts'

describe('which capabilities deliver, and to which kind of destination', () => {
  it('names the five delivery capabilities of #514 and every gmail capability', () => {
    for (const tool of [
      'slack.post',
      'calendar.write',
      'notebook.write',
      'notion.write',
      'task.board.write',
      'gmail.send',
      'gmail.draft',
      'gmail.reply-not-yet-invented',
    ]) {
      expect(delivers(tool), tool).toBe(true)
    }
  })
  it('leaves internal and reading capabilities to their declared audience', () => {
    for (const tool of [
      'task.create',
      'draft.create',
      'document.create',
      'db.read',
      'web.search',
    ]) {
      expect(delivers(tool), tool).toBe(false)
      expect(deliversTo(tool), tool).toBeNull()
    }
  })
  it('asks about a destination only when it is of a kind the capability delivers to', () => {
    const notebook: Destination = { kind: 'notebook', notebook: 'nb-1' }
    const channel: Destination = { kind: 'slack', channel: 'C0123456', members: ['U1'] }
    expect(destinationToAsk('notebook.write', notebook)).toBe(notebook)
    expect(destinationToAsk('slack.post', channel)).toBe(channel)
    // A notebook named for a Slack post proves nothing about where the post goes.
    expect(destinationToAsk('slack.post', notebook)).toBeNull()
    expect(destinationToAsk('gmail.send', channel)).toBeNull()
    expect(destinationToAsk('slack.post', undefined)).toBeNull()
    expect(destinationToAsk('slack.post', null)).toBeNull()
    // An attach is a notebook or Notion write's own kind, and no other capability's.
    const attach: Destination = { kind: 'attach', connector: 'notion', ref: 'x' }
    expect(destinationToAsk('notion.write', attach)).toBe(attach)
    expect(destinationToAsk('notebook.write', attach)).toBe(attach)
    expect(destinationToAsk('slack.post', attach)).toBeNull()
    expect(destinationToAsk('calendar.write', attach)).toBeNull()
  })
})

describe('the destinations a handler names', () => {
  it('builds each kind, with nobody invited by default and Slack members only when read', () => {
    expect(to.calendar('primary')).toEqual({ kind: 'calendar', calendar: 'primary', attendees: [] })
    expect(to.slack('C0123456')).toEqual({ kind: 'slack', channel: 'C0123456' })
    expect(to.slack('C0123456', ['U1'])).toEqual({
      kind: 'slack',
      channel: 'C0123456',
      members: ['U1'],
    })
    expect(to.notebook('nb').kind).toBe('notebook')
    expect(to.notion('db').kind).toBe('notion')
    expect(to.board('vikunja:x#1').kind).toBe('task_board')
    expect(to.attach('notion', 'r').kind).toBe('attach')
    expect(to.email([])).toEqual({ kind: 'email', addresses: [] })
  })
  it('each built destination is one its capability accepts', () => {
    expect(destinationToAsk('calendar.write', to.calendar('primary'))).not.toBeNull()
    expect(destinationToAsk('task.board.write', to.board('b'))).not.toBeNull()
    expect(destinationToAsk('notion.write', to.notion('db'))).not.toBeNull()
    expect(destinationToAsk('gmail.draft', to.email(['a@b.c']))).not.toBeNull()
    expect(destinationToAsk('task.board.write', to.notion('db'))).toBeNull()
  })
})

describe('the larger of declared and derived', () => {
  it('a derived outside raises anything, including nothing declared', () => {
    expect(reachOf(null, 'outside')).toBe('outside')
    expect(reachOf(undefined, 'outside')).toBe('outside')
    expect(reachOf('office', 'outside')).toBe('outside')
    expect(reachOf('grant', 'outside')).toBe('outside')
  })
  it('a derived inside never lowers a declaration', () => {
    expect(reachOf('outside', 'office')).toBe('outside')
    expect(reachOf('grant', 'office')).toBe('grant')
    expect(reachOf('office', 'office')).toBe('office')
    expect(reachOf(null, 'office')).toBe('office')
  })
  it('with nothing derived (not a delivery), the declaration stands exactly', () => {
    expect(reachOf('office', null)).toBe('office')
    expect(reachOf('outside', null)).toBe('outside')
    expect(reachOf(null, null)).toBeNull()
  })
  it('reads the database strictly: anything but a plain office is outside', () => {
    expect(readDerived('office')).toBe('office')
    for (const v of ['outside', 'OFFICE', 'grant', '', null, undefined, 1, {}]) {
      expect(readDerived(v), String(v)).toBe('outside')
    }
  })
})

/** A fake database: answers the derivation with `derived` (or throws), and records the audience the boundary was given. */
const recorder = (derived: string | 'throws' | 'missing') => {
  const seen: { audience: string | null; asked: string[] } = { audience: null, asked: [] }
  const db: SqlExecutor = {
    kind: 'fake',
    execute: async (sql: string) => {
      if (/destination_audience/.test(sql)) {
        seen.asked.push(sql)
        if (derived === 'throws')
          throw new Error('function app.destination_audience does not exist')
        if (derived === 'missing') return { rows: [] }
        return { rows: [{ a: derived }] }
      }
      if (/authorize_effect/.test(sql)) {
        const m = /p_audience => (null|'([a-z]+)')/.exec(sql)
        seen.audience = m?.[2] ?? null
        return {
          rows: [
            {
              d: { verdict: 'proceed', tool: 'x', because: 'b', action_level: 2, autonomy: 'act' },
            },
          ],
        }
      }
      return { rows: [] }
    },
  }
  return { db, seen }
}
const CHANNEL: Destination = { kind: 'slack', channel: 'C0123456', members: ['U1'] }

describe('mayAct gives the boundary the larger audience', () => {
  it('a delivery declared inside to an outside destination reaches the boundary as outside', async () => {
    const { db, seen } = recorder('outside')
    await mayAct(db, { tool: 'slack.post', audience: 'office', destination: CHANNEL })
    expect(seen.audience).toBe('outside')
    expect(seen.asked).toHaveLength(1)
  })
  it('an undeclared delivery to an inside destination reaches it as office, as before', async () => {
    const { db, seen } = recorder('office')
    await mayAct(db, { tool: 'slack.post', destination: CHANNEL })
    expect(seen.audience).toBe('office')
  })
  it('a delivery that names no destination is outside without asking the database', async () => {
    const { db, seen } = recorder('office')
    await mayAct(db, { tool: 'notebook.write', audience: 'office' })
    expect(seen.audience).toBe('outside')
    expect(seen.asked).toHaveLength(0)
  })
  it('a destination of the wrong kind is outside without asking the database', async () => {
    const { db, seen } = recorder('office')
    await mayAct(db, {
      tool: 'slack.post',
      audience: 'office',
      destination: { kind: 'notebook', notebook: 'nb-1' },
    })
    expect(seen.audience).toBe('outside')
    expect(seen.asked).toHaveLength(0)
  })
  it('an unreadable derivation is outside: the function missing, or no row', async () => {
    for (const broken of ['throws', 'missing'] as const) {
      const { db, seen } = recorder(broken)
      await mayAct(db, { tool: 'slack.post', audience: 'office', destination: CHANNEL })
      expect(seen.audience, broken).toBe('outside')
    }
  })
  it('a capability that delivers nowhere keeps its declaration and asks nothing more', async () => {
    const { db, seen } = recorder('outside')
    await mayAct(db, { tool: 'task.create', audience: 'office' })
    expect(seen.audience).toBe('office')
    expect(seen.asked).toHaveLength(0)
    const bare = recorder('outside')
    await mayAct(bare.db, { tool: 'task.create' })
    expect(bare.seen.audience).toBeNull()
  })
  it('asks the derivation about the same office the boundary is asked about', async () => {
    const { db, seen } = recorder('office')
    await mayAct(db, {
      tool: 'slack.post',
      job: '00000000-0000-0000-0000-000000000001',
      destination: CHANNEL,
    })
    expect(seen.asked[0]).toContain("app.job_office('00000000-0000-0000-0000-000000000001'::uuid)")
    expect(seen.asked[0]).toContain('"kind":"slack"')
  })
})
