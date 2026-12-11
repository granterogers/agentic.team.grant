/**
 * ADR-0107: what to search for, and what a page must be about to be kept.
 *
 * The live run of 11 December 2026 sent "Research the current state of home battery storage for solar in the UK: typical
 * prices, the main products, and the payback period. Cite your sources." to GOV.UK's search as written, and kept and
 * cited "Check if you need a UK visa", "Universal Credit", "Research and statistics" and "Accessibility statement".
 */
import { describe, expect, it } from 'vitest'
import {
  aboutTheSubject,
  aboutUkGovernment,
  plainlyUnrelated,
  researchQuery,
  stem,
} from '../../src/browser/query.ts'

const BATTERY =
  'Research the current state of home battery storage for solar in the UK: typical prices, the main products, and the payback period. Cite your sources.'

describe('the battery request of 11 December 2026', () => {
  const q = researchQuery(BATTERY)
  it('searches the subject and its parts, never the sentence', () => {
    expect(q.query).toBe('UK home battery storage solar prices products payback period')
    expect(q.queries).toEqual([
      'UK home battery storage solar prices',
      'UK home battery storage solar products',
      'UK home battery storage solar payback period',
    ])
    for (const s of q.queries) {
      expect(s).not.toMatch(/research|cite|sources|current|state of|typical|\bthe\b|main/i)
    }
  })
  it('holds pages to battery and storage, for solar', () => {
    expect(q.core).toEqual(['battery', 'storag'])
    expect(q.qualifiers).toEqual(['solar'])
    expect(q.place).toBe('UK')
    expect(q.facets).toEqual(['prices', 'products', 'payback period'])
    expect(q.about).toBe('home battery storage for solar')
  })
})

/** Real phrasings, and the search each becomes. Twenty, all deterministic. */
const TABLE: readonly (readonly [string, readonly string[]])[] = [
  [
    BATTERY,
    [
      'UK home battery storage solar prices',
      'UK home battery storage solar products',
      'UK home battery storage solar payback period',
    ],
  ],
  [
    'Can you research heat pump grants in Scotland for this project please?',
    ['Scotland heat pump grants'],
  ],
  ['What does widget pricing cost for small shops', ['widget pricing cost small shops']],
  ['widget pricing small shops', ['widget pricing small shops']],
  [
    'Find out how much a commercial EV charger installation costs in the UK. Include links.',
    ['UK commercial EV charger installation costs'],
  ],
  [
    'Look into the Employment Rights Act 2025 and what it means for small employers',
    ['employment rights act 2025 small employers'],
  ],
  [
    'I would like you to research CNC router manufacturers in Germany, including prices, lead times and warranties.',
    [
      'Germany CNC router manufacturers prices',
      'Germany CNC router manufacturers lead times',
      'Germany CNC router manufacturers warranties',
    ],
  ],
  [
    'Please give me an overview of cross-laminated timber in UK construction, with sources',
    ['UK cross-laminated timber construction'],
  ],
  ['Could you look up the latest news on interest rates in the US?', ['US interest rates']],
  [
    'Do some research on prices, products and payback periods for home batteries',
    ['home batteries prices', 'home batteries products', 'home batteries payback periods'],
  ],
  ['Research VAT on training courses for this project', ['VAT training courses']],
  [
    'Summarise the market for architectural millwork software',
    ['market architectural millwork software'],
  ],
  [
    'Research competitors to INNERGY ERP: features, pricing and reviews',
    [
      'competitors INNERGY ERP features',
      'competitors INNERGY ERP pricing',
      'competitors INNERGY ERP reviews',
    ],
  ],
  [
    'Tell me about air source heat pump noise regulations in England',
    ['England air source heat pump noise regulations'],
  ],
  [
    'Write a short report on solar panel efficiency in cold climates. Cite your sources.',
    ['solar panel efficiency cold climates'],
  ],
  [
    'What are the best project management tools for joinery firms?',
    ['best project management tools joinery firms'],
  ],
  [
    'Hey, could you dig into wood pellet boiler running costs for me?',
    ['wood pellet boiler running costs'],
  ],
  ['research how long lithium batteries last', ['lithium batteries last']],
  [
    'Research the current state of the UK kitchen worktop market. Please cite your sources.',
    ['UK kitchen worktop market'],
  ],
  [
    'I need you to find typical lead times for FSC certified oak in the UK',
    ['UK lead times FSC certified oak'],
  ],
]

describe('query building, table-driven', () => {
  for (const [ask, want] of TABLE) {
    it(ask.slice(0, 70), () => {
      const q = researchQuery(ask)
      expect(q.queries).toEqual(want)
      expect(q.queries.length).toBeLessThanOrEqual(3)
      for (const s of q.queries) {
        expect(s.split(' ').length).toBeLessThanOrEqual(12)
        expect(s).not.toMatch(/\b(?:please|cite|research|sources|could|would|you)\b/i)
      }
      expect(q.core.length).toBeGreaterThan(0)
    })
  }
  it('is deterministic', () => {
    expect(researchQuery(BATTERY)).toEqual(researchQuery(BATTERY))
  })
  it('a request with no subject has no query', () => {
    expect(researchQuery('Research this please. Cite your sources.').queries).toEqual([])
    expect(researchQuery('Can you look into it for me?').queries).toEqual([])
  })
  it('a word that only contains an instruction word is kept ("researchers", "sourced")', () => {
    const q = researchQuery('ethically sourced timber for researchers')
    expect(q.query).toContain('sourced')
    expect(q.query).toContain('researchers')
  })
})

describe('stem', () => {
  it('lets battery, batteries, prices and pricing meet', () => {
    expect(stem('batteries')).toBe(stem('battery'))
    expect(stem('prices')).toBe(stem('pricing'))
    expect(stem('Storage')).toBe(stem('storage'))
    expect(stem('boxes')).toBe('box')
    expect(stem('analysis')).toBe('analysis')
  })
})

/** The four pages GOV.UK returned for the battery sentence, with representative words from each. */
const GOV_UK_NEGATIVES = [
  {
    text: 'You may need a visa to come to the UK to visit, study or work. Check if you need a UK visa. Your nationality, why you are coming and how long you want to stay decide which visa.',
    title: 'Check if you need a UK visa',
  },
  {
    text: 'Universal Credit is a payment to help with your living costs. It is paid monthly, or twice a month for some people in Scotland. You may be able to get it if you are on a low income.',
    title: 'Universal Credit',
  },
  {
    text: 'Research and statistics. Find statistics, research reports, analysis and transparency data published by government departments and agencies.',
    title: 'Research and statistics',
  },
  {
    text: 'Accessibility statement for GOV.UK. This website is run by the Government Digital Service. We want as many people as possible to be able to use this website.',
    title: 'Accessibility statement',
  },
]

describe('relevance: a page is kept only when it is about the subject', () => {
  const q = researchQuery(BATTERY)
  for (const page of GOV_UK_NEGATIVES) {
    it(`NEGATIVE: "${page.title}" is not about home battery storage`, () => {
      expect(aboutTheSubject(q, page.title, page.text).relevant).toBe(false)
      expect(plainlyUnrelated(q, page.title, page.text)).toBe(true)
    })
  }
  it('POSITIVE: a page about home batteries for solar is kept', () => {
    const r = aboutTheSubject(
      q,
      'Solar battery storage: costs and payback in 2026',
      'A home battery lets you store the solar electricity your panels generate. Batteries cost £3,000 to £6,000.',
    )
    expect(r).toEqual({ missing: [], relevant: true })
  })
  it('a battery page that never mentions solar is not kept (the qualifier is required)', () => {
    const r = aboutTheSubject(
      q,
      'Car battery storage tips',
      'Keep a car battery in a cool, dry storage place.',
    )
    expect(r.relevant).toBe(false)
    expect(r.missing).toEqual(['solar'])
  })
  it('a solar page with no battery storage on it is not kept (the main noun phrase is required)', () => {
    const r = aboutTheSubject(
      q,
      'Solar panel installers near you',
      'Find an MCS certified solar installer.',
    )
    expect(r.relevant).toBe(false)
    expect(r.missing).toEqual(['battery', 'storag'])
  })
  it('with three or more core terms, all but one are needed', () => {
    const p = researchQuery('air source heat pump noise regulations')
    expect(
      aboutTheSubject(p, 'Heat pump noise', 'Air source heat pump noise rules.').relevant,
    ).toBe(true)
    expect(aboutTheSubject(p, 'Heat pumps', 'A heat pump moves heat.').relevant).toBe(false)
  })
  it('a search result that shares one subject word is not "plainly unrelated"', () => {
    expect(plainlyUnrelated(q, 'Battery recycling', '')).toBe(false)
  })
})

describe('GOV.UK only for UK government matters', () => {
  it('the battery request is not one', () => {
    expect(aboutUkGovernment(BATTERY)).toBe(false)
  })
  for (const ask of [
    'Research the Employment Rights Act 2025',
    'VAT on training courses',
    'heat pump grants in Scotland',
    'Do I need planning permission for a garden office?',
    'self-assessment deadlines',
  ]) {
    it(ask, () => expect(aboutUkGovernment(ask)).toBe(true))
  }
})
