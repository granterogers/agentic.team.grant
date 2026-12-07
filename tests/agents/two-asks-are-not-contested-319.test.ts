/**
 * #319: "contested" meant "several intent rules matched", which loses a distinction.
 *
 *   - the reading IS contested: the office cannot tell what he wants, so capping the roster at one is right;
 *   - he asked for TWO things: "find out X, and then tell me what it means" is one request with two clauses, each with
 *     its own domain, and capping it at one specialist was wrong.
 *
 * Two causes were measured, both the delegation span's lesson one layer deeper (the mood of a sentence is set by its main
 * clause): a suggestion inside "tell me whether we should…" is the content of the question, not a suggestion; and two
 * clauses in one sentence, each with one reading, are two asks. Neither changes the intent: §6 still takes the cheapest.
 * The confidence cap itself (routing_decisions_unconfident_stays_small) is untouched.
 */
import { describe, expect, it } from 'vitest'
import { TWO_DOMAIN } from '../../scripts/sessions/twodomain.ts'
import { classifyIntent, INTENT_COST } from '../../src/agents/intent.ts'
import { route, scanForDuplicates } from '../../src/agents/router.ts'
import type { SqlExecutor, SqlResult } from '../../src/db/executor.ts'

const ISSUE_ONE =
  'Find out how the three big competitors price their onboarding, and then tell me what that means for whether we should keep ours free.'
const ISSUE_TWO =
  'Work out what onboarding actually costs us per account and what the competitors charge for it, and on that basis tell me whether we should start charging for ours.'

const cheapest = (c: ReturnType<typeof classifyIntent>) =>
  [...c.considered].sort((a, b) => INTENT_COST[a] - INTENT_COST[b])[0]

describe('R319 two asks in one sentence are not a contested reading', () => {
  it('R319_a the two sentences the issue reproduced are confident, and the intent is unchanged (question)', () => {
    for (const text of [ISSUE_ONE, ISSUE_TWO]) {
      const c = classifyIntent(text)
      expect(c.intent, text).toBe('question')
      expect(c.confident, text).toBe(true)
      expect(c.intent, text).toBe(cheapest(c))
    }
  })

  it('R319_b every request in the frozen two-domain material (#318, committed before the fix) is confident', () => {
    for (const s of TWO_DOMAIN) {
      const say = s.turns[0]?.say ?? ''
      expect(classifyIntent(say).confident, s.name).toBe(true)
    }
  })

  it('R319_c CONTROL: the first sentence still argues two classes, so the old rule (more than one class = contested) would cap it', () => {
    const c = classifyIntent(ISSUE_ONE)
    expect(c.considered).toEqual(['question', 'light_investigation'])
    expect(c.reason).toMatch(/2 asks, each in its own clause/)
  })

  it('R319_d a contested clause on its own stays contested', () => {
    const c = classifyIntent('Maybe have a look at whether we should raise prices?')
    expect(c.confident).toBe(false)
    expect(c.considered.length).toBeGreaterThan(1)
  })

  it('R319_e CONTROL: a question that stands as its own sentence before a delegation stays contested', () => {
    const c = classifyIntent('What is our margin on the middle tier? I need you to check.')
    expect(c.confident).toBe(false)
    expect(c.considered).toEqual(['question', 'assignment'])
  })

  it('R319_f "What if we…?" is still contested: one clause, two readings', () => {
    expect(classifyIntent('What if we moved the deadline?').confident).toBe(false)
  })
})

describe('R319 fresh material, written after the fix and not tuned to it (7 December 2026, 10/10 on first run)', () => {
  it('R319_m six new two-ask sentences read confident', () => {
    for (const s of [
      'Check whether the caterer can still do the 14th, and then tell me if we should keep the venue we booked.',
      'Look into what the council charges for a street permit and let me know whether it is worth applying this year.',
      "Find out how many people opened last month's newsletter, then tell me what we should change in the next one.",
      'Dig into why refunds went up in October and tell me whether we should change the returns policy.',
      'Have a quick look at the three quotes for the van hire and let me know which one we should take.',
      'Find out what the insurers need from us before renewal, and then tell me how long it usually takes.',
    ]) {
      const c = classifyIntent(s)
      expect(c.confident, s).toBe(true)
      expect(c.intent, s).toBe(cheapest(c))
    }
  })

  it('R319_n CONTROL: four new uncertain or two-sentence messages stay contested', () => {
    for (const s of [
      'Maybe we should look into the van hire?',
      'What if we dropped the newsletter? Have a look.',
      'Perhaps have a look at whether we should move the event?',
      'Should we raise prices? I need you to work it out.',
    ]) {
      expect(classifyIntent(s).confident, s).toBe(false)
    }
  })
})

describe('R319 an asked question governs its own span', () => {
  it('R319_g "tell me whether we should…" is a question, not a suggestion, and the audit trail keeps the rule that fired', () => {
    const c = classifyIntent('Can you tell me if we should keep it free?')
    expect(c.intent).toBe('question')
    expect(c.confident).toBe(true)
    expect(c.considered).toEqual(['question'])
    expect(c.matched).toContain('we-should-maybe (inside the question)')
  })

  it('R319_h CONTROL: a suggestion made BEFORE the question is the message own, so the reading stays contested', () => {
    const c = classifyIntent('We should keep it free. Tell me if you agree.')
    expect(c.confident).toBe(false)
    expect(c.considered).toContain('suggestion')
  })

  it('R319_i "tell me the status" opens no complement and is unaffected', () => {
    const c = classifyIntent('Please can you tell me the status?')
    expect(c.intent).toBe('question')
    expect(c.matched.some((m) => m.includes('inside the question'))).toBe(false)
  })

  it('R319_j only the opinion moods are suppressed: a delegation inside the question still counts', () => {
    const c = classifyIntent('Tell me whether I need you to send it today')
    expect(c.considered).toContain('assignment')
  })
})

describe('R319 routing: the roster follows the subject once the reading is not contested', () => {
  const db: SqlExecutor = {
    kind: 'fake',
    execute: (sql: string): Promise<SqlResult> =>
      Promise.resolve(sql.includes('unrouted_live_jobs') ? { rows: [{ n: 0 }] } : { rows: [] }),
  }
  const scan = (text: string) => scanForDuplicates(db, text, { office: 'app.test_office()' })

  it('R319_k the research-then-strategy request reaches both specialists its subject names', async () => {
    const d = route(ISSUE_ONE, await scan(ISSUE_ONE), {
      topical: ['research-director', 'strategy-director'],
      onProject: ['research-director', 'strategy-director', 'finance-director'],
    })
    expect(d.confident).toBe(true)
    expect([...d.roster].sort()).toEqual(['research-director', 'strategy-director'])
  })

  it('R319_l CONTROL: the genuinely contested control convenes nobody, as before', async () => {
    const text = 'What is our margin on the middle tier? I need you to check.'
    const d = route(text, await scan(text), {
      topical: ['finance-director', 'strategy-director'],
      onProject: ['finance-director', 'strategy-director'],
    })
    expect(d.confident).toBe(false)
    expect(d.roster.length).toBeLessThanOrEqual(1)
  })
})
