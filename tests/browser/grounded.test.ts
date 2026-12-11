/**
 * ADR-0107: the short answer is held, sentence by sentence, to the passages of the pages it cites. A sentence with no
 * source number, a number that is not a kept page, a figure not in the cited passage, words from none of its pages, or a
 * named source nobody read is REMOVED, not sent. Then the reply that carries it.
 */
import { describe, expect, it } from 'vitest'
import {
  type AnswerSource,
  answerRequest,
  citationsIn,
  droppedLine,
  figuresIn,
  groundAnswer,
  sentencesOf,
} from '../../src/browser/grounded.ts'
import { composeResearch, type FoundPage } from '../../src/browser/research.ts'

const SOURCES: AnswerSource[] = [
  {
    n: 1,
    passages: [
      'A typical 5kWh home battery costs between £3,000 and £4,500 installed in the UK.',
      'Most systems pay back in 10 to 15 years when paired with solar panels.',
    ],
    title: 'Home battery storage costs 2026',
    url: 'https://costs.example.co.uk/battery',
  },
  {
    n: 2,
    passages: [
      'The Tesla Powerwall 3 stores 13.5kWh and the GivEnergy All in One stores 13.5kWh too.',
    ],
    title: 'Best home batteries reviewed',
    url: 'https://review.example.com/batteries',
  },
]

describe('groundAnswer', () => {
  it('keeps a sentence whose figures are all in the passage of the page it cites', () => {
    const g = groundAnswer(
      'A typical 5kWh home battery costs £3,000 to £4,500 installed [1].',
      SOURCES,
    )
    expect(g.sentences).toEqual([
      'A typical 5kWh home battery costs £3,000 to £4,500 installed [1].',
    ])
    expect(g.dropped).toEqual([])
  })

  it('DROPS a sentence with a figure that is not in the cited passage', () => {
    const g = groundAnswer(
      'A home battery costs £3,000 to £4,500 [1]. Batteries cost £2,000 on average [1].',
      SOURCES,
    )
    expect(g.sentences).toEqual(['A home battery costs £3,000 to £4,500 [1].'])
    expect(g.dropped).toEqual([
      { sentence: 'Batteries cost £2,000 on average [1].', why: 'figure_not_in_source' },
    ])
  })

  it('DROPS a figure that is on a page, but not the page the sentence cites', () => {
    const g = groundAnswer('The Powerwall 3 pays back in 10 to 15 years [2].', SOURCES)
    expect(g.sentences).toEqual([])
    expect(g.dropped[0]?.why).toBe('figure_not_in_source')
  })

  it('DROPS an uncited sentence that makes a claim', () => {
    const g = groundAnswer('Payback is 10 to 15 years. A home battery costs £3,000 [1].', SOURCES)
    expect(g.sentences).toEqual(['A home battery costs £3,000 [1].'])
    expect(g.dropped).toEqual([{ sentence: 'Payback is 10 to 15 years.', why: 'uncited' }])
  })

  it('DROPS a sentence citing a page that does not exist', () => {
    const g = groundAnswer(
      'A home battery costs £3,000 [1]. The market grew strongly [3].',
      SOURCES,
    )
    expect(g.dropped).toEqual([
      { sentence: 'The market grew strongly [3].', why: 'no_such_source' },
    ])
  })

  it('DROPS a sentence about something none of its pages mention', () => {
    const g = groundAnswer(
      'A home battery costs £3,000 [1]. Octopus offers export tariffs [1].',
      SOURCES,
    )
    expect(g.dropped).toEqual([
      { sentence: 'Octopus offers export tariffs [1].', why: 'not_from_source' },
    ])
  })

  it('DROPS a sentence naming a source that was not read (ADR-0106)', () => {
    const g = groundAnswer(
      'A home battery costs £3,000 [1]. According to the Solar Trade Association, batteries cost £3,000 [1].',
      SOURCES,
    )
    expect(g.sentences).toEqual(['A home battery costs £3,000 [1].'])
    expect(g.dropped[0]?.why).toBe('invented_source')
  })

  it('keeps a figure-free sentence saying what the pages do not say', () => {
    const g = groundAnswer(
      'A home battery costs £3,000 to £4,500 [1]. What I read does not say how prices have changed this year.',
      SOURCES,
    )
    expect(g.sentences).toHaveLength(2)
  })

  it('an answer that is only "the pages do not say" is no answer', () => {
    expect(groundAnswer('What I read does not say.', SOURCES).sentences).toEqual([])
  })

  it('reads several citations, a citation after the full stop, and commas in figures', () => {
    expect(citationsIn('Both store 13.5kWh [1][2].')).toEqual([1, 2])
    expect(citationsIn('x [1, 2]')).toEqual([1, 2])
    expect(sentencesOf('It costs £3,000. [1] It stores 13.5kWh [2].')).toEqual([
      'It costs £3,000 [1].',
      'It stores 13.5kWh [2].',
    ])
    expect(figuresIn('£4,500 and 13.5kWh, 12,000,000 and 10.0')).toEqual([
      '4500',
      '13.5',
      '12000000',
      '10',
    ])
    const g = groundAnswer(
      'The Powerwall 3 and the GivEnergy All in One each store 13.5kWh [2][1].',
      SOURCES,
    )
    expect(g.sentences).toHaveLength(1)
  })

  it('does not match a figure inside a longer one ("5" is not in "15" or "4.5")', () => {
    const only: AnswerSource[] = [
      {
        n: 1,
        passages: ['It lasts 15 years and holds 4.5kWh.'],
        title: 'Battery',
        url: 'https://x.example/',
      },
    ]
    expect(groundAnswer('The battery lasts 5 years [1].', only).dropped[0]?.why).toBe(
      'figure_not_in_source',
    )
    expect(groundAnswer('The battery lasts 15 years [1].', only).sentences).toHaveLength(1)
  })

  it('strips headings, bullets, bold and links from a model that ignored the brief', () => {
    expect(sentencesOf('## Prices\n- **A battery** costs £3,000 [1] https://x.example/a.')).toEqual(
      ['A battery costs £3,000 [1].'],
    )
  })

  it('says how many were left out, and why', () => {
    expect(droppedLine([])).toBe('')
    expect(droppedLine([{ sentence: 'x', why: 'figure_not_in_source' }])).toBe(
      '(1 sentence I drafted was left out because a figure in it was not on the page it cited.)',
    )
    expect(
      droppedLine([
        { sentence: 'x', why: 'uncited' },
        { sentence: 'y', why: 'no_such_source' },
      ]),
    ).toBe('(2 sentences I drafted were left out because it did not rest on a page I kept.)')
  })

  it('the request numbers the passages and lists the parts', () => {
    const r = answerRequest('home batteries?', ['prices', 'payback period'], SOURCES)
    expect(r).toContain('[1] Home battery storage costs 2026')
    expect(r).toContain('[2] Best home batteries reviewed')
    expect(r).toContain('prices; payback period')
  })
})

const page = (n: number, title: string, passages: string[]): FoundPage => ({
  documentId: `0000000${String(n)}-0000-0000-0000-000000000000`,
  how: 'search',
  passages,
  retrievedOn: '2026-12-11',
  title,
  url: `https://p${String(n)}.example/`,
})

describe('composeResearch', () => {
  const base = {
    about: 'home battery storage for solar',
    dropped: '',
    notes: [],
    offTopicRead: 0,
    offTopicResults: 0,
    question: 'Research home batteries',
  }
  it('the answer first, the numbered pages with their passages under it, and what was not kept', () => {
    const body = composeResearch({
      ...base,
      answer: ['A battery costs £3,000 [1].'],
      dropped: droppedLine([{ sentence: 'x', why: 'figure_not_in_source' }]),
      offTopicRead: 3,
      offTopicResults: 1,
      pages: [page(1, 'Costs', ['A battery costs £3,000 installed.']), page(2, 'Reviews', [])],
    })
    expect(body.indexOf('In short')).toBeLessThan(body.indexOf('[1] Costs'))
    expect(body).toContain('A battery costs £3,000 [1].')
    expect(body).toContain('[1] Costs - https://p1.example/ (read 2026-12-11) [browser:00000001-')
    expect(body).toContain('[2] Reviews')
    expect(body).toContain('1 sentence I drafted was left out')
    expect(body).toContain(
      '3 pages I opened were not about home battery storage for solar and were not kept.',
    )
    expect(body).toContain('1 search result was plainly about something else and was not opened.')
    expect(body).not.toMatch(/not my conclusions/)
  })
  it('no answer: it says why, and still shows the passages', () => {
    const body = composeResearch({
      ...base,
      answer: [],
      noAnswer: 'no model is available to this office right now, so the passages are all there is',
      pages: [page(1, 'Costs', ['A battery costs £3,000 installed.'])],
    })
    expect(body).toContain('I have not written a short answer: no model is available')
    expect(body).toContain('“A battery costs £3,000 installed.”')
  })
  it('nothing relevant: said plainly, nothing kept, no source listed', () => {
    const body = composeResearch({ ...base, answer: [], offTopicRead: 4, pages: [] })
    expect(body).toMatch(/nothing I found was about home battery storage for solar/)
    expect(body).toMatch(/4 pages I opened were not about/)
    expect(body).toMatch(/I have kept nothing/)
    expect(body).not.toContain('[browser:')
  })
  it('the provider note is said as it is', () => {
    const body = composeResearch({
      ...base,
      answer: [],
      pages: [page(1, 'Costs', ['x'])],
      sourcedFrom: 'DuckDuckGo was unavailable (http 202); these results are from Wikipedia only',
    })
    expect(body).toContain(
      'Where the results came from: DuckDuckGo was unavailable (http 202); these results are from Wikipedia only.',
    )
  })
})
