/**
 * #26 — one agent, selected agents, or the whole team.
 *
 * Two of the three already worked. Addressing one person has worked since
 * `inbound_commands.addressed_to` existed, and naming NOBODY is "ask the
 * entire team": the roster reads the subject and convenes whoever the
 * expertise columns say knows about it, which is also why asking the whole
 * team does not produce eight near-identical replies.
 *
 * The middle one — Grant picking two or three himself — is what 0410, 0411
 * and this path add, and it joins the SAME `alsoConvened` mechanism a routed
 * roster uses rather than a second one. These tests are about that join.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { SqlExecutor, SqlResult } from '../../src/db/executor.ts'
import { speaker } from '../../src/handlers/instruction.ts'

/** The roster, as `speaker` reads it: one row per active slug it is asked for. */
const roster: Record<string, Record<string, unknown>> = {
  'chief-of-staff': {
    slug: 'chief-of-staff',
    name: 'Claire',
    title: 'Chief of Staff',
    communication_style: 'brisk',
    responsibilities: 'runs the office',
  },
  'finance-director': {
    slug: 'finance-director',
    name: 'Daniel',
    title: 'Finance & Data',
    communication_style: 'precise',
    responsibilities: 'the numbers',
  },
}

const db: SqlExecutor = {
  kind: 'fake',
  execute: (sql: string): Promise<SqlResult> => {
    const hit = Object.keys(roster).find((slug) => sql.includes(`'${slug}'`))
    return Promise.resolve({
      rows: hit === undefined ? [] : [roster[hit] as Record<string, unknown>],
    })
  },
}

describe('#26 — a selection Grant made himself', () => {
  it('one person, and nobody else — unchanged', async () => {
    // A specialist whose bot he opened. (This case was written with the chief as the person; the chief is the router
    // and is no longer a "direct" address on her own: see agents/addressing.ts and the next test.)
    const who = await speaker(db, 'finance-director', 'what is open?', null, null, [])
    expect(who.slug).toBe('finance-director')
    expect(who.alsoConvened).toEqual([])
    expect(who.convened).toEqual(['finance-director'])
    expect(who.reason).toContain('addressed directly')
  })

  it('the chief alone is NOT a direct address: she routes, so the roster is consulted', async () => {
    const asked: string[] = []
    const spy: SqlExecutor = {
      kind: 'fake',
      execute: (sql: string): Promise<SqlResult> => {
        asked.push(sql)
        return db.execute(sql)
      },
    }
    const who = await speaker(spy, 'chief-of-staff', 'what is open?', null, null, [])
    expect(who.reason).not.toContain('addressed directly')
    expect(
      asked.some((s) => s.includes('who_knows_about') || s.includes('public.staff where active')),
    ).toBe(true)
  })

  it('a turn the office settles in code stays with the chief, and the roster is not consulted at all', async () => {
    const asked: string[] = []
    const spy: SqlExecutor = {
      kind: 'fake',
      execute: (sql: string): Promise<SqlResult> => {
        asked.push(sql)
        return db.execute(sql)
      },
    }
    const who = await speaker(
      spy,
      'chief-of-staff',
      'remind me to call Mum',
      null,
      null,
      [],
      null,
      false,
      true,
    )
    expect(who.slug).toBe('chief-of-staff')
    expect(who.convened).toEqual([])
    expect(who.reason).toContain('settled in code')
    expect(asked.some((s) => s.includes('who_knows_about'))).toBe(false)
  })

  it('...but settled-in-code does not override a specialist whose bot he opened (control)', async () => {
    const who = await speaker(
      db,
      'finance-director',
      'remind me to call Mum',
      null,
      null,
      [],
      null,
      false,
      true,
    )
    expect(who.slug).toBe('finance-director')
    expect(who.reason).toContain('addressed directly')
  })

  it('one answers and the rest are convened, each in their own name', async () => {
    const who = await speaker(db, 'chief-of-staff', 'what is open?', null, null, [
      'finance-director',
      'research-director',
    ])
    expect(who.slug).toBe('chief-of-staff')
    expect(who.alsoConvened).toEqual(['finance-director', 'research-director'])
    // Addressing somebody IS convening them, so the answerer is in this list.
    expect(who.convened).toEqual(['chief-of-staff', 'finance-director', 'research-director'])
  })

  it('and the reason says he chose them, rather than claiming a bot was opened', async () => {
    const who = await speaker(db, 'chief-of-staff', 'x', null, null, ['finance-director'])
    // The reason is recorded on the routing decision and read by `measure`, so
    // "Grant opened this person's bot" would be false about a selection made
    // in the composer.
    expect(who.reason).toContain('picked')
    expect(who.reason).not.toContain('bot')
  })

  it('the answerer is never also convened as a companion', async () => {
    const who = await speaker(db, 'chief-of-staff', 'x', null, null, [
      'chief-of-staff',
      'finance-director',
    ])
    expect(who.alsoConvened).toEqual(['finance-director'])
  })

  it('an empty string in the selection is not a person', async () => {
    const who = await speaker(db, 'chief-of-staff', 'x', null, null, ['', 'finance-director'])
    expect(who.alsoConvened).toEqual(['finance-director'])
  })

  /*
    The one that matters most, and the reason the child jobs carry an
    addressee and no selection: the chain has to terminate at one by
    construction rather than by the depth cap.
  */
  it('a child job — an addressee and no selection — convenes nobody further', async () => {
    const who = await speaker(db, 'finance-director', 'the same question again', null, null, [])
    expect(who.slug).toBe('finance-director')
    expect(who.alsoConvened).toEqual([])
  })
})

/*
  REG-018 — an unavailable assigned specialist, BEFORE any attempt. The fake roster has no `research-director`, which is
  what the active-roster lookup returns for a specialist who was switched off after the hand-off was made.
*/
describe('REG-018: a hand-off to a specialist who is not on the active roster', () => {
  const spy = () => {
    const asked: string[] = []
    const exec: SqlExecutor = {
      kind: 'fake',
      execute: (sql: string): Promise<SqlResult> => {
        asked.push(sql)
        return db.execute(sql)
      },
    }
    return { asked, exec }
  }

  it('R_REG_018 the Chief of Staff takes it herself, convenes nobody, and says who was unavailable', async () => {
    const { asked, exec } = spy()
    const who = await speaker(
      exec,
      'research-director',
      'cost the venues',
      null,
      null,
      [],
      null,
      true,
    )
    expect(who.slug).toBe('chief-of-staff')
    expect(who.convened).toEqual([])
    expect(who.alsoConvened).toEqual([])
    expect(who.handoff).toBeNull()
    expect(who.reason).toContain('research-director is not available')
    // A hand-off child never routes again: no subject lookup, no roster read.
    expect(asked.some((s) => s.includes('who_knows_about'))).toBe(false)
    expect(asked.some((s) => s.includes('public.staff where active'))).toBe(false)
  })

  it('CONTROL: a hand-off to a specialist who IS on the roster is answered by that specialist', async () => {
    const who = await speaker(db, 'finance-director', 'cost the venues', null, null, [], null, true)
    expect(who.slug).toBe('finance-director')
    expect(who.reason).toContain('addressed directly')
  })

  it('CONTROL: a person who opened an unavailable specialist’s bot is routed by the chief, as before', async () => {
    const { asked, exec } = spy()
    const who = await speaker(exec, 'research-director', 'cost the venues', null, null, [])
    expect(who.reason).not.toContain('is not available')
    expect(
      asked.some((s) => s.includes('who_knows_about') || s.includes('public.staff where active')),
    ).toBe(true)
  })
})

describe('selective delegation on every interface (owner decisions, 7 and 8 October 2026)', () => {
  const watch = (): { spy: SqlExecutor; asked: string[] } => {
    const asked: string[] = []
    return {
      asked,
      spy: {
        kind: 'fake',
        execute: (sql: string): Promise<SqlResult> => {
          asked.push(sql)
          return db.execute(sql)
        },
      },
    }
  }
  const lookedUpSubjects = (asked: string[]): boolean =>
    asked.some((s) => s.includes('who_knows_about'))

  const ask = (addressedTo: string | null, said: string, hisWords: string | null, spy = db) =>
    speaker(spy, addressedTo, said, null, null, [], null, false, false, hisWords)

  it.each([
    ['chief-of-staff', 'how is the venue hire going?'],
    [null, 'how is the venue hire going?'],
    [null, "What's the status of the venue contract?"],
  ])('a routine request (%s, %s) is hers: nobody convened, no subject lookup', async (to, said) => {
    const { spy, asked } = watch()
    const who = await ask(to, said, said, spy)
    expect(who.slug).toBe('chief-of-staff')
    expect(who.convened).toEqual([])
    expect(who.alsoConvened).toEqual([])
    expect(who.reason).toContain('routine request')
    expect(lookedUpSubjects(asked)).toBe(false)
  })

  it('the decision reads HIS words: a model rewrite that sounds investigative convenes nobody, and his own words that are, do', async () => {
    const rewritten = 'Investigate and compare the venue contract risk and recommend options'
    const quiet = watch()
    const a = await ask(null, rewritten, 'what about the venue thing?', quiet.spy)
    expect(a.reason).toContain('routine request')
    expect(lookedUpSubjects(quiet.asked)).toBe(false)
    const loud = watch()
    await ask(
      null,
      'tell me about the venue',
      'Research the alternatives and give me a recommendation',
      loud.spy,
    )
    expect(lookedUpSubjects(loud.asked)).toBe(true)
  })

  it('forwarded words (passed as an empty request) are never a request for the team', async () => {
    const { spy, asked } = watch()
    const who = await ask(null, 'Investigate the deposit and research alternatives', '', spy)
    expect(who.reason).toContain('routine request')
    expect(lookedUpSubjects(asked)).toBe(false)
  })

  it('NO selection when the caller has no turn (hisWords null): the literal roster path, as before', async () => {
    const { spy, asked } = watch()
    const who = await ask(null, 'how is the venue hire going?', null, spy)
    expect(who.reason).not.toContain('routine request')
    expect(lookedUpSubjects(asked)).toBe(true)
  })

  it.each([
    'ask the team how the venue hire is going',
    'Research the alternatives and give me a recommendation',
    'Investigate why the deposit was refused',
  ])('a request for the team or an investigation reaches the roster: %s', async (said) => {
    const { spy, asked } = watch()
    const who = await ask('chief-of-staff', said, said, spy)
    expect(who.reason).not.toContain('routine request')
    expect(lookedUpSubjects(asked)).toBe(true)
  })

  it('a specialist he addressed directly still answers directly, whatever he asked (selective delegation never overrides an address)', async () => {
    const who = await ask(
      'finance-director',
      'how is the venue hire going?',
      'how is the venue hire going?',
    )
    expect(who.slug).toBe('finance-director')
    expect(who.reason).toContain('addressed directly')
  })

  it('WIRED: the handler passes his words (turn.kept), and an empty string when forwarded, to the one decision', () => {
    const source = readFileSync('src/handlers/instruction.ts', 'utf8')
    expect(source).toMatch(/forwarded \? '' : turn\.kept,\s*\n\s*\)/)
    expect(source).toMatch(/if \(hisWords !== null\) \{/)
    expect(source).not.toMatch(/channel === 'telegram'/)
  })
})
