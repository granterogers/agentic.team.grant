/*
  #425 (b): the team reads its own Activity history when asked what happened. Which questions bring the brief, what the
  brief says, and that the read is the job's office, narrowed to the project, seven days, 'user', twenty.
*/
import { describe, expect, it } from 'vitest'
import {
  type ActivityEvent,
  activityBrief,
  activityLine,
  asksAboutRecentWork,
  readRecentActivity,
} from '../../src/agents/recent-activity.ts'
import type { SqlExecutor } from '../../src/db/executor.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`

describe('R425 which questions are about recent work', () => {
  it.each([
    'What happened this week?',
    'What happened on Riverside this week?',
    'what happened on riverside',
    "What's been happening lately?",
    'What has the team produced?',
    'What has the team been doing?',
    'what did the team do yesterday',
    'What have you been working on lately?',
    'Catch me up on the Riverside launch',
    'Bring me up to speed',
    'Any updates on the budget this week?',
    'Did Emma finish the report this week?',
    'What changed on the website since Monday?',
    'Give me a recap of the last few days',
    'Tell me what got done today',
    'Show me the recent activity',
    'What’s new this week?',
    'Has anything been delivered in the past week?',
  ])('asks: %s', (q) => {
    expect(asksAboutRecentWork(q)).toBe(true)
  })

  it.each([
    '',
    'What happens if we miss the deadline this week?',
    'What happens if nothing gets done this week?',
    'What would happen if the roofer finished early this week?',
    'What will happen on Friday?',
    'What do I have on today?',
    'What needs to be done this week?',
    "What's due this week on Riverside?",
    'What is on my calendar this week?',
    'What did I tell you about drafts today?',
    'What did I say earlier today?',
    'Remind me today to call Mum',
    'Add a to-do for this week: finish the deck',
    'Draft an update for the client today',
    'Send the weekly progress report to Sam',
    'How much did the roof cost?',
    'What is the break clause in the lease?',
    'What should we do about the supplier this week?',
  ])('does not ask: %s', (q) => {
    expect(asksAboutRecentWork(q)).toBe(false)
  })
})

const ev = (o: Partial<ActivityEvent>): ActivityEvent => ({
  at: '2026-12-08T14:05:00Z',
  type: 'output.created',
  status: 'completed',
  actor_kind: 'agent',
  actor: 'Emma',
  agent: 'finance-director',
  project: 'Riverside',
  summary: 'Wrote the cash-flow summary',
  ...o,
})

describe('R425 the brief', () => {
  it('lists each event with its local time, project, who and what, and says when the list is whole', () => {
    const b = activityBrief(
      {
        events: [
          ev({}),
          ev({
            at: '2026-12-07T09:30:00Z',
            actor_kind: 'user',
            actor: 'you',
            type: 'request.received',
            summary: 'Asked for the cash-flow summary',
            status: 'recorded',
          }),
          ev({ status: 'failed', summary: 'Sent the summary to Sam', project: 'Q4 budget' }),
        ],
        more: false,
        project: null,
      },
      'Europe/London',
    )
    expect(b).toMatch(/across the office in the last 7 days/)
    expect(b).toContain('- Tue 8 Dec, 14:05 · Riverside · Emma: Wrote the cash-flow summary')
    expect(b).toContain('- Mon 7 Dec, 09:30 · Riverside · You: Asked for the cash-flow summary')
    expect(b).toContain('· Q4 budget · Emma: Sent the summary to Sam (failed)')
    expect(b).toMatch(/That is everything the Activity history holds across the office/)
    expect(b).toMatch(/not proof that it is still true/)
  })

  it('in a project, names it once and not on every line; says when more exist; uses the office zone', () => {
    const b = activityBrief(
      { events: [ev({})], more: true, project: 'Riverside' },
      'America/New_York',
    )
    expect(b).toMatch(/on the project "Riverside" in the last 7 days/)
    expect(b).toContain('- Tue 8 Dec, 09:05 · Emma: Wrote the cash-flow summary')
    expect(b).toMatch(/Only the newest 1 are listed; there is more/)
    expect(b).toMatch(/times in America\/New_York/)
  })

  it('an empty record says so; a read that did not happen adds nothing', () => {
    expect(activityBrief({ events: [], more: false, project: 'Riverside' }, 'UTC')).toMatch(
      /holds nothing on the project "Riverside" in the last 7 days/,
    )
    expect(activityBrief(null, 'UTC')).toBe('')
  })

  it('a long summary is clipped to one line, and a missing one falls back to the event type', () => {
    const line = activityLine(ev({ summary: `a\n${'x'.repeat(400)}` }), 'UTC', false)
    expect(line.includes('\n')).toBe(false)
    expect(line.length).toBeLessThan(260)
    expect(line.endsWith('…')).toBe(true)
    expect(activityLine(ev({ summary: null, actor: null, agent: null }), 'UTC', true)).toContain(
      'The office: output created',
    )
  })
})

describe('R425 the read', () => {
  const recording = (answer: unknown, fail = false) => {
    const seen: string[] = []
    const db = {
      execute: async (sql: string) => {
        seen.push(sql)
        if (fail) throw new Error('boom')
        return { rows: [{ a: answer }] }
      },
    } as unknown as SqlExecutor
    return { db, seen }
  }

  it("asks activity_read for the job's office, the project, seven days, 'user', twenty", async () => {
    const { db, seen } = recording({ enabled: true, events: [ev({})], next: { at: 'x', id: 'y' } })
    const r = await readRecentActivity(db, 'job-1', { id: 'p-1', name: 'Riverside' }, lit)
    const sql = seen[0] ?? ''
    expect(sql).toMatch(/app\.activity_read\(/)
    expect(sql).toContain("p_office => app.job_office('job-1'::uuid)")
    expect(sql).toContain("p_project => 'p-1'::uuid")
    expect(sql).toContain('make_interval(days => 7)')
    expect(sql).toContain("p_visibility => 'user'")
    expect(sql).toContain('p_limit => 20')
    expect(r?.events).toHaveLength(1)
    expect(r?.more).toBe(true)
    expect(r?.project).toBe('Riverside')
  })

  it('office-wide with no project; nothing when the ledger is off, the answer is malformed or the read fails', async () => {
    const a = recording({ enabled: true, events: [], next: null })
    expect(await readRecentActivity(a.db, 'job-1', null, lit)).toEqual({
      events: [],
      more: false,
      project: null,
    })
    expect(a.seen[0]).toContain('p_project => null')
    expect(
      await readRecentActivity(recording({ enabled: false, events: [] }).db, 'j', null, lit),
    ).toBeNull()
    expect(await readRecentActivity(recording('not json').db, 'j', null, lit)).toBeNull()
    expect(await readRecentActivity(recording(null, true).db, 'j', null, lit)).toBeNull()
  })
})
