import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
// @ts-expect-error - a browser module with no type declarations
import { autonomy, dialShows } from '../../web/studio/settings-copy.js'

/*
  #387, 1163, ADR-0090: the dial offers three settings. `act_with_review` resolves exactly as `suggest` at every level,
  so it is no longer a choice; an office that still holds it is shown as "Ask me first", with a sentence saying why.
*/
const OFFERED = [
  { id: 'observe', name: 'Watch only' },
  { id: 'suggest', name: 'Ask me first' },
  { id: 'act', name: 'Act' },
]

describe('R387 the autonomy dial offers only the settings that differ', () => {
  it('the page offers no "Act, then show me", in its words, its fallback or the migration that feeds it', () => {
    expect(Object.keys(autonomy)).toEqual(['observe', 'suggest', 'act'])
    const fallback = readFileSync('web/studio/settings.js', 'utf8')
    expect(fallback).not.toMatch(/id:\s*'act_with_review'/)
    expect(fallback).not.toContain('Act, then show me')
    const app = readFileSync('web/studio/app.js', 'utf8')
    expect(app).not.toMatch(/chosen === 'act_with_review'/)
    const sql = readFileSync(
      'migrations/1163_the_dial_offers_only_the_settings_that_differ.sql',
      'utf8',
    )
    const fn = sql.slice(
      sql.indexOf('create or replace function app.autonomy_choices()'),
      sql.indexOf('$f$;'),
    )
    expect(fn).toContain("'id', 'suggest'")
    expect(fn).not.toContain("'act_with_review'")
  })

  it('an offered value marks itself and says nothing more', () => {
    for (const o of OFFERED) expect(dialShows(o.id, OFFERED)).toEqual({ chosen: o.id, note: '' })
  })

  it('an office still set to act_with_review is shown as "Ask me first", with a plain sentence', () => {
    const shown = dialShows('act_with_review', OFFERED)
    expect(shown.chosen).toBe('suggest')
    expect(shown.note).toMatch(/Act, then show me/)
    expect(shown.note).toMatch(/exactly what “Ask me first” does/)
    expect(shown.note).toMatch(/Nothing the team does has changed/)
  })

  it('a value the page does not know marks nothing, rather than guessing', () => {
    expect(dialShows('something_new', OFFERED)).toEqual({ chosen: null, note: '' })
    expect(dialShows('act_with_review', [{ id: 'observe' }])).toEqual({ chosen: null, note: '' })
    expect(dialShows(undefined, undefined)).toEqual({ chosen: null, note: '' })
  })
})
