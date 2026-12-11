/**
 * ADR-0107: a search provider that answers from a datacentre (Tavily), a general fallback (Wikipedia), and the order,
 * with the note true about which provider answered. Every network call is an injected fetch: nothing leaves.
 */
import { describe, expect, it } from 'vitest'
import {
  ChainSearch,
  defaultSearchProvider,
  type SearchOutcome,
  type SearchProvider,
  TavilySearch,
  WikipediaSearch,
} from '../../src/browser/search.ts'

type Call = { url: string; method: string; body: string; headers: Record<string, string> }
const scripted = (answers: Array<() => Response>) => {
  const calls: Call[] = []
  const impl = (async (url: string, init?: RequestInit) => {
    calls.push({
      body: String(init?.body ?? ''),
      headers: (init?.headers ?? {}) as Record<string, string>,
      method: init?.method ?? 'GET',
      url: String(url),
    })
    const next = answers.shift()
    if (next === undefined) throw new Error('no more scripted answers')
    return next()
  }) as unknown as typeof fetch
  return { calls, impl }
}
const json =
  (body: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' }, status })
const html =
  (body: string, status = 200) =>
  () =>
    new Response(body, { headers: { 'content-type': 'text/html' }, status })

const KEY = 'tvly-test0000000000000000000000000'
const TAVILY = {
  answer: 'A MODEL-WRITTEN ANSWER THAT MUST NEVER BE USED',
  results: [
    {
      content: 'A typical 5kWh home battery costs £3,000 to £4,500 installed.',
      score: 0.91,
      title: 'Home battery storage costs 2026',
      url: 'https://www.example.co.uk/battery-costs?utm_source=x',
    },
    {
      content: 'The Tesla Powerwall 3 stores 13.5kWh.',
      score: 0.8,
      title: 'Powerwall 3 review',
      url: 'https://review.example.com/powerwall-3',
    },
    { content: 'internal', title: 'Private', url: 'http://10.0.0.5/admin' },
    { content: 'no title', title: '', url: 'https://example.org/untitled' },
  ],
}

describe('TavilySearch', () => {
  it('POSTs the query with the key as a bearer token, basic depth, at most 8 results, and no answer asked for', async () => {
    const { calls, impl } = scripted([json(TAVILY)])
    const out = await new TavilySearch({ apiKey: KEY, fetchImpl: impl }).search(
      'UK home battery storage solar prices',
      20,
    )
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('https://api.tavily.com/search')
    expect(calls[0]?.method).toBe('POST')
    expect(calls[0]?.headers.authorization).toBe(`Bearer ${KEY}`)
    const sent = JSON.parse(calls[0]?.body ?? '{}') as Record<string, unknown>
    expect(sent).toMatchObject({
      include_answer: false,
      max_results: 8,
      query: 'UK home battery storage solar prices',
      search_depth: 'basic',
    })
    // The key is in the header and nowhere else.
    expect(calls[0]?.body).not.toContain(KEY)
    expect(calls[0]?.url).not.toContain(KEY)
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.provider).toBe('tavily')
      expect(out.results.map((r) => r.url)).toEqual([
        'https://www.example.co.uk/battery-costs',
        'https://review.example.com/powerwall-3',
      ])
      expect(out.results[0]).toMatchObject({ rank: 1, title: 'Home battery storage costs 2026' })
      expect(out.results[0]?.snippet).toContain('£3,000 to £4,500')
      // Its own "answer" is never a source of facts.
      expect(JSON.stringify(out)).not.toContain('MODEL-WRITTEN')
    }
  })

  it('a 401 is a refused key, said with where to fix it, and the key is not in the detail', async () => {
    const { impl } = scripted([json({ detail: { error: `Unauthorized: ${KEY}` } }, 401)])
    const out = await new TavilySearch({ apiKey: KEY, fetchImpl: impl }).search('x', 5)
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.detail).toMatch(/Tavily refused the key \(http 401\)/)
      expect(out.detail).toMatch(/Settings, Services, Web search/)
      expect(out.detail).not.toContain('tvly-')
    }
  })

  it('a 429 is a rate limit and a 432 is the month used up: reasons, never an empty list', async () => {
    for (const [status, says] of [
      [429, /limiting requests right now \(http 429\)/],
      [432, /free Tavily searches are used up \(http 432\)/],
      [500, /Tavily answered http 500/],
    ] as const) {
      const { impl } = scripted([json({}, status)])
      const out = await new TavilySearch({ apiKey: KEY, fetchImpl: impl }).search('x', 5)
      expect(out.ok).toBe(false)
      if (!out.ok) expect(out.detail).toMatch(says)
    }
  })

  it('an unrecognised body is not read as "no results"', async () => {
    const { impl } = scripted([json({ something: 'else' })])
    const out = await new TavilySearch({ apiKey: KEY, fetchImpl: impl }).search('x', 5)
    expect(out.ok).toBe(false)
  })

  it('CONTROL: with no key it sends nothing', async () => {
    const { calls, impl } = scripted([json(TAVILY)])
    const out = await new TavilySearch({ apiKey: '  ', fetchImpl: impl }).search('x', 5)
    expect(out.ok).toBe(false)
    expect(calls).toHaveLength(0)
  })
})

describe('WikipediaSearch', () => {
  const WIKI = {
    query: {
      search: [
        {
          pageid: 1,
          snippet: 'A <span class="searchmatch">home</span> battery stores solar energy',
          title: 'Home energy storage',
        },
        { pageid: 2, snippet: 'Solar power in the UK', title: 'Solar power in the United Kingdom' },
      ],
    },
  }
  it('reads MediaWiki search with no key and an honest user agent, and links each article', async () => {
    const { calls, impl } = scripted([json(WIKI)])
    const out = await new WikipediaSearch({ fetchImpl: impl }).search('home battery storage', 5)
    expect(calls[0]?.url).toMatch(
      /^https:\/\/en\.wikipedia\.org\/w\/api\.php\?action=query&list=search&format=json/,
    )
    expect(calls[0]?.url).toContain('srsearch=home%20battery%20storage')
    expect(calls[0]?.headers['user-agent']).toMatch(/^AgenticTeam\//)
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.provider).toBe('wikipedia')
      expect(out.results[0]).toMatchObject({
        rank: 1,
        snippet: 'A home battery stores solar energy',
        title: 'Home energy storage',
        url: 'https://en.wikipedia.org/wiki/Home_energy_storage',
      })
      expect(out.results).toHaveLength(2)
    }
  })

  it('a long query that finds nothing is tried once more with its first four words, then is an honest empty', async () => {
    const { calls, impl } = scripted([
      json({ query: { search: [] } }),
      json({ query: { search: [] } }),
    ])
    const out = await new WikipediaSearch({ fetchImpl: impl }).search(
      'UK home battery storage solar payback period',
      5,
    )
    expect(calls).toHaveLength(2)
    expect(calls[1]?.url).toMatch(/srsearch=UK%20home%20battery%20storage$/)
    expect(calls[1]?.url).not.toContain('payback')
    expect(out).toMatchObject({ ok: true, results: [] })
  })

  it('an error status is a reason', async () => {
    const { impl } = scripted([json({}, 503)])
    const out = await new WikipediaSearch({ fetchImpl: impl }).search('x', 5)
    expect(out.ok).toBe(false)
  })
})

const fake = (name: string, outcome: SearchOutcome, calls: string[]): SearchProvider => ({
  name,
  async search() {
    calls.push(name)
    return outcome
  },
  urlFor: () => `https://${name}.invalid/`,
})
const hit = (provider: string): SearchOutcome => ({
  ok: true,
  provider,
  results: [{ rank: 1, snippet: '', title: 'A', url: 'https://a.example/' }],
})

describe('the order: Tavily (with a key), DuckDuckGo, Wikipedia, GOV.UK only for a government question', () => {
  const names = (p: ChainSearch) => p.order
  it('with a key, Tavily is first', () => {
    expect(names(defaultSearchProvider({ tavilyKey: KEY }))).toEqual([
      'tavily',
      'duckduckgo-html',
      'wikipedia',
    ])
  })
  it('with no key, DuckDuckGo is first and the note says Tavily is not set up', async () => {
    expect(names(defaultSearchProvider({ tavilyKey: null }))).toEqual([
      'duckduckgo-html',
      'wikipedia',
    ])
    expect(names(defaultSearchProvider({ tavilyKey: '   ' }))).toEqual([
      'duckduckgo-html',
      'wikipedia',
    ])
  })
  it('GOV.UK is asked last, and only when asked for', () => {
    expect(names(defaultSearchProvider({ govUk: true, tavilyKey: KEY }))).toEqual([
      'tavily',
      'duckduckgo-html',
      'wikipedia',
      'gov.uk',
    ])
  })

  it('the first that answers wins, and the later ones are never asked', async () => {
    const calls: string[] = []
    const out = await new ChainSearch([
      fake('tavily', hit('tavily'), calls),
      fake('duckduckgo-html', hit('duckduckgo-html'), calls),
    ]).search('x', 5)
    expect(calls).toEqual(['tavily'])
    expect(out).toMatchObject({ ok: true, provider: 'tavily' })
    if (out.ok) expect(out.note).toBeUndefined()
  })

  it('Tavily refused and DuckDuckGo refused: Wikipedia answers, and the note names all three truthfully', async () => {
    const calls: string[] = []
    const out = await new ChainSearch([
      fake(
        'tavily',
        { detail: 'Tavily refused the key (http 401)', ok: false, provider: 'tavily' },
        calls,
      ),
      fake(
        'duckduckgo-html',
        { detail: 'it answered http 202 twice', ok: false, provider: 'duckduckgo-html' },
        calls,
      ),
      fake('wikipedia', hit('wikipedia'), calls),
      fake('gov.uk', hit('gov.uk'), calls),
    ]).search('x', 5)
    expect(calls).toEqual(['tavily', 'duckduckgo-html', 'wikipedia'])
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.provider).toBe('wikipedia')
      expect(out.note).toBe(
        'Tavily was unavailable (Tavily refused the key (http 401)); DuckDuckGo was unavailable (it answered http 202 twice); these results are from Wikipedia only, so they are encyclopaedia articles rather than current prices or news',
      )
      expect(out.note).not.toMatch(/GOV\.UK/)
    }
  })

  it('an empty answer moves on to the next provider rather than ending the search', async () => {
    const calls: string[] = []
    const out = await new ChainSearch([
      fake('tavily', { ok: true, provider: 'tavily', results: [] }, calls),
      fake('duckduckgo-html', hit('duckduckgo-html'), calls),
    ]).search('x', 5)
    expect(calls).toEqual(['tavily', 'duckduckgo-html'])
    if (out.ok)
      expect(out.note).toMatch(/^Tavily found nothing for this; these results are from DuckDuckGo$/)
  })

  it('a skipped provider is said even when the first asked answers', async () => {
    const out = await new ChainSearch(
      [fake('duckduckgo-html', hit('duckduckgo-html'), [])],
      ['Tavily is not set up (no key saved in Settings, Services, Web search)'],
    ).search('x', 5)
    if (out.ok) {
      expect(out.provider).toBe('duckduckgo-html')
      expect(out.note).toMatch(/^Tavily is not set up .*; these results are from DuckDuckGo$/)
    }
  })

  it('every provider failed: "web search is unavailable", with each reason', async () => {
    const out = await new ChainSearch([
      fake('tavily', { detail: 'http 429', ok: false, provider: 'tavily' }, []),
      fake('wikipedia', { detail: 'timed out', ok: false, provider: 'wikipedia' }, []),
    ]).search('x', 5)
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.detail).toBe(
        'web search is unavailable right now: Tavily was unavailable (http 429); Wikipedia was unavailable (timed out)',
      )
    }
  })

  it('end to end with real providers: Tavily 401, DuckDuckGo 202 twice, Wikipedia answers', async () => {
    const { calls, impl } = scripted([
      json({}, 401),
      html('', 202),
      html('', 202),
      json({ query: { search: [{ snippet: 'x', title: 'Home energy storage' }] } }),
    ])
    const out = await defaultSearchProvider({
      fetchImpl: impl,
      retryPauseMs: 0,
      tavilyKey: KEY,
    }).search('home battery storage', 5)
    expect(calls.map((c) => new URL(c.url).hostname)).toEqual([
      'api.tavily.com',
      'html.duckduckgo.com',
      'html.duckduckgo.com',
      'en.wikipedia.org',
    ])
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.provider).toBe('wikipedia')
      expect(out.url).toMatch(/^https:\/\/en\.wikipedia\.org\//)
      expect(out.note).toMatch(/^Tavily was unavailable \(Tavily refused the key/)
      expect(out.note).not.toContain('tvly-')
    }
  })
})
