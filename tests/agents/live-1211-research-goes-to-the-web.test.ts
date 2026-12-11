/**
 * Live test of 11 December 2026, bug 1: RESEARCH ABOUT THE OUTSIDE WORLD WAS NOT ROUTED TO THE WEB.
 *
 * "Research the current state of home battery storage for solar in the UK: typical prices, the main products, and the
 * payback period. Cite your sources." started no web search, because the web-search reader wanted a word like "online".
 * It went to the team, which split it three ways and answered with sources nobody read. Table-driven both ways: a request
 * to find out current facts about the world goes to the web; a request about this office's own material never does.
 */
import { describe, expect, it } from 'vitest'
import { namesTheWeb, outsideResearch, researchRequest } from '../../src/agents/actions.ts'

const LIVE =
  'Research the current state of home battery storage for solar in the UK: typical prices, the main products, and the payback period. Cite your sources.'

describe('live-1211 bug 1: research about the outside world goes to the web', () => {
  it('the live sentence starts a web search, and carries the whole question', () => {
    expect(researchRequest(LIVE)?.question).toBe(LIVE)
  })

  const goes = [
    LIVE,
    'Research the latest UK heat pump grants and cite your sources.',
    'Find out the current price of a Tesla Powerwall in the UK.',
    'Please research typical prices for loft insulation in the UK.',
    'Can you research the main products on the market for home EV chargers, with sources?',
    'Look into the latest regulations on short-term lets in Scotland.',
    'I want you to research current interest rates for small business loans in the UK, and cite your sources.',
    'Investigate the current state of the solar panel market in Europe.',
    'Research what home batteries cost in 2026, with citations please.',
    'Find out about the latest trends in coaching certification worldwide.',
    'Dig into current wedding venue prices in England.',
    'Research home battery payback periods. Include your sources.',
    'Look up the current statistics on UK broadband speeds.',
    'Research who the main suppliers of heat pumps are in the UK.',
    'research the best battery to buy on the market right now',
  ]
  for (const said of goes) {
    it(`goes to the web: "${said}"`, () => {
      expect(researchRequest(said), said).not.toBeNull()
    })
  }

  const stays = [
    // This office's own material.
    'Research what our documents say about battery storage.',
    'Research the pricing options',
    'Look into the venue budget',
    'find out what Emma found',
    'Research what Emma found about current UK battery prices.',
    'Look into our current suppliers and their prices.',
    'Research the current state of the project.',
    'Find out what the notebook says about the latest prices.',
    'Research this from the project documents and cite your sources.',
    'Look into the brief and list the products it names, with sources.',
    'Research in the notebook the current pricing for the course.',
    'What do our notes say about current battery prices in the UK?',
    // Not a request to research at all.
    'The research on battery prices in the UK was interesting.',
    'I read the latest report on UK battery prices.',
    'Battery prices in the UK are falling, according to the news.',
    'Write a summary of the project and cite your sources.',
    // A prohibition, advice, somebody else's words.
    "Don't research current UK battery prices.",
    'Should I research the current battery prices in the UK?',
    'Kevin said to research the latest UK battery prices.',
    '',
  ]
  for (const said of stays) {
    it(`stays in the office: "${said}"`, () => {
      expect(researchRequest(said), said).toBeNull()
    })
  }

  it('outsideResearch needs the request, the outside world and nothing of ours', () => {
    expect(outsideResearch('Research the current UK battery prices.')).toBe(true)
    expect(outsideResearch('Research our current UK battery prices.')).toBe(false)
    expect(outsideResearch('The current UK battery prices, research them.')).toBe(false)
    expect(outsideResearch('Research the battery options.')).toBe(false)
  })

  it('namesTheWeb is the explicit form only', () => {
    expect(namesTheWeb('Search the web for that')).toBe(true)
    expect(namesTheWeb('Look it up online')).toBe(true)
    expect(namesTheWeb(LIVE)).toBe(false)
    expect(namesTheWeb('Open my Google Drive and search it')).toBe(false)
  })
})
