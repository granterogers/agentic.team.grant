/**
 * Live test of 11 December 2026, bug 2: INVENTED CITATIONS.
 *
 * Specialists answered the battery-storage question with bracketed sources they never read - "(Ofgem Domestic Battery
 * Storage Report 2023)", "(Solar Trade Association … 2024)", later "BloombergNEF" and "EnergySage" - with no URL and no
 * tool read. Such an answer is not delivered as is: the citation comes out and one honest sentence goes in. A citation
 * that names something the turn actually read passes. Both ways.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  citedSources,
  honestAboutSources,
  inventedCitations,
  NOT_READ_SENTENCE,
} from '../../src/agents/source-claims.ts'

const NOTHING = { texts: [] as string[] }

const LIVE_EMMA =
  'Typical installed prices for a 10 kWh home battery in the UK run from £4,000 to £7,000 (Ofgem Domestic Battery Storage Report 2023). ' +
  'The main products are the Tesla Powerwall 3, GivEnergy All in One and the Fox ESS EP11.\n\n' +
  'Payback is usually 8 to 12 years (Solar Trade Association … 2024).'
const LIVE_LATER =
  'According to BloombergNEF, pack prices fell 20% in 2024. EnergySage data shows UK owners save about £400 a year. ' +
  "BloombergNEF's 2024 battery price survey puts the average at $115/kWh."

describe('live-1211 bug 2: a citation is said only when the source was read', () => {
  it('finds every citation form the live answers used', () => {
    const found = citedSources(`${LIVE_EMMA}\n${LIVE_LATER}`).map((c) => c.name)
    expect(found).toContain('Ofgem Domestic Battery Storage')
    expect(found).toContain('Solar Trade Association')
    expect(found).toContain('BloombergNEF')
    expect(found).toContain('EnergySage')
  })

  it('an answer that read nothing has its citations taken out and says so once', () => {
    const out = honestAboutSources(LIVE_EMMA, NOTHING)
    expect(out).not.toBeNull()
    expect(out).not.toMatch(/Ofgem|Solar Trade Association/)
    // The answer itself is kept: the products and the figures are still there, no longer dressed as a source's.
    expect(out).toMatch(/Tesla Powerwall 3/)
    expect(out).toMatch(/from £4,000 to £7,000\./)
    expect(out?.split(NOT_READ_SENTENCE).length).toBe(2)
  })

  it('"according to X" is cut, and a sentence built on a named report is dropped', () => {
    const out = String(honestAboutSources(LIVE_LATER, NOTHING))
    expect(out).toMatch(/^Pack prices fell 20% in 2024\./)
    expect(out).not.toMatch(/BloombergNEF|EnergySage/)
    expect(out).toContain(NOT_READ_SENTENCE)
  })

  it('a citation that names what the turn read passes untouched', () => {
    const read = {
      texts: [
        'Home battery storage costs | EnergySage https://www.energysage.com/energy-storage/',
        'Ofgem: Domestic battery storage guidance (page text mentions Ofgem throughout)',
        'Solar Trade Association members report 2024 installs',
        'BloombergNEF battery price survey 2024',
      ],
    }
    expect(inventedCitations(`${LIVE_EMMA}\n${LIVE_LATER}`, read)).toEqual([])
    expect(honestAboutSources(`${LIVE_EMMA}\n${LIVE_LATER}`, read)).toBeNull()
  })

  it('a page known only by its address still counts as read', () => {
    expect(
      inventedCitations('Owners save about £400 (EnergySage, 2024).', {
        texts: ['browser:0a1b Home batteries (https://www.energysage.com/batteries)'],
      }),
    ).toEqual([])
  })

  it('one read source does not license another', () => {
    const left = inventedCitations(LIVE_LATER, { texts: ['EnergySage home batteries'] })
    expect(left.map((c) => c.name)).toEqual(['BloombergNEF', 'BloombergNEF'])
  })

  for (const honest of [
    'The Tesla Powerwall 3 (2024) is the most common product.',
    'Prices are in GBP (UK, 2024).',
    'Book the venue by Thursday (see below).',
    'Emma found the quote (her notes, 12 March).',
    'The main options are batteries (e.g. Tesla Powerwall, GivEnergy) and heat stores.',
    'Revenue rose in Q3 (Q3 2024).',
    'According to Emma, the venue is free on the 10th.',
    'According to your notes, the deposit is due Friday.',
    'This is based on the project documents.',
    "Grant's report is in the project.",
    'Launch is planned (October 2026).',
    'The GivEnergy unit (launched 2023) is popular.',
    'I have no sources for this; ask me to search the web.',
  ]) {
    it(`not a citation: "${honest}"`, () => {
      expect(citedSources(honest, ['Emma']), honest).toEqual([])
      expect(honestAboutSources(honest, { texts: [], people: ['Emma'] })).toBeNull()
    })
  }

  for (const cited of [
    'Prices fell (source: EnergySage).',
    'Prices fell [BloombergNEF, 2024].',
    'Prices fell (IEA World Energy Outlook 2024).',
    'A 2023 study by the Energy Saving Trust found payback of 9 years.',
    'Data from the Office for National Statistics shows 1.2 million installs.',
    'According to the Solar Trade Association, installs doubled.',
    'Prices fell (Which? survey).',
  ]) {
    it(`a citation: "${cited}"`, () => {
      expect(citedSources(cited).length, cited).toBeGreaterThan(0)
      expect(honestAboutSources(cited, NOTHING), cited).toContain(NOT_READ_SENTENCE)
    })
  }
})

describe('live-1211 bug 2: wired where answers are written', () => {
  it('every instruction reply (the Chief of Staff and each specialist) is checked against what the turn read', () => {
    const src = readFileSync('src/handlers/instruction.ts', 'utf8')
    const records = src.indexOf('honestAboutRecords(said, records)')
    const sources = src.indexOf('const sourced = honestAboutSources(said, {')
    expect(records).toBeGreaterThan(0)
    // After the record check, on the same text, so neither can put back what the other took out.
    expect(sources).toBeGreaterThan(records)
    expect(src.slice(sources, sources + 300)).toMatch(
      /hits\.map\(\(h\) => `\$\{h\.title\}\\n\$\{h\.excerpt\}`\)/,
    )
  })
  it('a drawn-together answer that cites what no branch cited is not sent; the relay goes instead', () => {
    const src = readFileSync('src/handlers/synthesise.ts', 'utf8')
    expect(src).toMatch(/const citedByNobody = inventedCitations\(completion\.content, \{/)
    expect(src).toMatch(/citedByNobody\.length > 0 \|\|/)
  })
})
