/**
 * Live test of 11 December 2026, bug 3: AN EXPLICIT WEB SEARCH WAS DROPPED AS A REPEAT.
 *
 * After the team had answered the battery question in prose (no search ran), "Search the web for that" got "You asked
 * me that a moment ago and it came back" and no search. The repeat judgement saw the same subject and called it the same
 * work. Now: a request that names the web is never short-circuited, and any other request is weighed only against
 * finished or running work of the SAME kind, a web search only against one that kept its sources.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { answeredWithSources, type LiveWork, sameKindWork } from '../../src/agents/already.ts'
import { entitled, noneEntitled } from '../../src/agents/entitled.ts'
import { leansBack, researchQuestion } from '../../src/agents/research-question.ts'

const about = 'battery storage in the UK'
const team: LiveWork = {
  job: 'a',
  about,
  who: 'Emma',
  kind: 'office.instruction',
  answer: 'Prices are about £5,000 (Ofgem 2023).',
}
const searchedNothing: LiveWork = {
  job: 'b',
  about,
  who: 'someone',
  kind: 'web.research',
  answer: 'I searched for “battery” and have nothing to report: no page was readable.',
}
const searchedWell: LiveWork = {
  job: 'c',
  about,
  who: 'someone',
  kind: 'web.research',
  answer:
    'I looked into it and kept 2 pages.\n\n1. Batteries - https://example.org/b (read 2026-12-11) [browser:0a1b2c3d-0000-4000-8000-000000000001]',
}
const searching: LiveWork = { job: 'd', about, who: 'someone', kind: 'web.research' }
const report: LiveWork = {
  job: 'e',
  about: 'write the battery briefing',
  who: 'someone',
  kind: 'artifact.report',
  answer: 'Here is the PDF.',
}
const unknown: LiveWork = { job: 'f', about, who: 'someone' }

describe('live-1211 bug 3: a web search is a repeat only of a web search that read something', () => {
  it('a web request is never weighed against the team prose answer (the live case)', () => {
    expect(sameKindWork([team], 'web.research')).toEqual([])
  })
  it('nor against a web search that read nothing', () => {
    expect(sameKindWork([searchedNothing], 'web.research')).toEqual([])
  })
  it('but a web search that kept its sources, or one still running, may be the same work', () => {
    expect(sameKindWork([searchedWell, searching], 'web.research').map((w) => w.job)).toEqual([
      'c',
      'd',
    ])
  })
  it('team work is never a repeat of a web search or a document, and stays as before otherwise', () => {
    expect(
      sameKindWork([team, searchedWell, report, unknown], 'office.instruction').map((w) => w.job),
    ).toEqual(['a', 'f'])
  })
  it('a document is a repeat only of a document', () => {
    expect(sameKindWork([team, searchedWell, report], 'artifact.report').map((w) => w.job)).toEqual(
      ['e'],
    )
  })
  it('a candidate with no kind is never offered to a web search', () => {
    expect(sameKindWork([unknown], 'web.research')).toEqual([])
  })
  it('answeredWithSources reads a kept page or an address', () => {
    expect(answeredWithSources(searchedWell.answer ?? '')).toBe(true)
    expect(answeredWithSources(searchedNothing.answer ?? '')).toBe(false)
    expect(answeredWithSources(team.answer ?? '')).toBe(false)
  })

  it('naming the web is read from his words only, and a forwarded turn names nothing', () => {
    expect(entitled.namesTheWeb('Search the web for that' as never)).toBe(true)
    expect(noneEntitled.namesTheWeb('Search the web for that' as never)).toBe(false)
    expect(entitled.namesTheWeb('Research the pricing options' as never)).toBe(false)
  })

  it('"search the web for that" searches for what "that" was, never for the word "that"', () => {
    const resolved = {
      changed: true,
      instruction: 'Search the web for home battery storage prices in the UK',
    }
    expect(researchQuestion('Search the web for that', resolved)).toBe(resolved.instruction)
    expect(researchQuestion('Search the web for heat pumps', resolved)).toBe(
      'Search the web for heat pumps',
    )
    expect(researchQuestion('Search the web for that', { changed: false, instruction: 'x' })).toBe(
      'Search the web for that',
    )
    expect(leansBack('Search the web for this project')).toBe(false)
    expect(leansBack('look it up online')).toBe(true)
  })

  it('the handler skips the repeat judgement when he named the web, and narrows candidates by kind', () => {
    const src = readFileSync('src/handlers/instruction.ts', 'utf8')
    expect(src).toMatch(/const namedTheWeb = entitled\.namesTheWeb\(turn\.kept\)/)
    expect(src).toMatch(/askedForAnother !== null \|\|\s*namedTheWeb \|\|/)
    expect(src).toMatch(/sameKindWork\(\s*\[[\s\S]{0,2500}?\],\s*wantedKind,\s*\)/)
  })
})
