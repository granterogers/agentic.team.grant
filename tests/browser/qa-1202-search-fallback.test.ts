/**
 * QA round of 2 December 2026, B2-13 and B1-4: every web search came back "the search engine asked me to slow down
 * (http 202)". DuckDuckGo answers datacentre GETs with 202. The repair, proved here against injected fetches only:
 *   1. one retry, the way the engine's own form asks (POST), with the same honest user agent;
 *   2. when that is refused too, GOV.UK's public search API, named as the fallback in the provider;
 *   3. when both fail, a plain "web search is unavailable", never "asked me to slow down".
 */
import { describe, expect, it } from 'vitest'
import {
  DuckDuckGoHtmlSearch,
  defaultSearchProvider,
  FallbackSearch,
  GovUkSearch,
} from '../../src/browser/search.ts'

const RESULTS = `<div class="result results_links web-result">
  <h2 class="result__title"><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent('https://example.org/a')}&amp;rut=1">An answer</a></h2>
  <a class="result__snippet" href="#">The snippet</a></div>`

type Call = { url: string; method: string; body: string; ua: string }

const scripted = (answers: Array<() => Response>) => {
  const calls: Call[] = []
  const impl = (async (url: string, init?: RequestInit) => {
    const h = (init?.headers ?? {}) as Record<string, string>
    calls.push({
      body: String(init?.body ?? ''),
      method: init?.method ?? 'GET',
      ua: h['user-agent'] ?? '',
      url: String(url),
    })
    const next = answers.shift()
    if (next === undefined) throw new Error('no more scripted answers')
    return next()
  }) as unknown as typeof fetch
  return { calls, impl }
}

const html =
  (body: string, status = 200) =>
  () =>
    new Response(body, { headers: { 'content-type': 'text/html' }, status })
const json =
  (body: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' }, status })

const GOVUK = {
  results: [
    {
      description: 'Changes to employment law.',
      link: '/government/publications/employment-rights-act-2025',
      public_timestamp: '2025-12-18T10:00:00Z',
      title: 'Employment Rights Act 2025',
    },
    { description: 'no link', link: '', title: 'dropped' },
  ],
}

describe('DuckDuckGo: one honest retry after a 202', () => {
  it('a 202 GET is retried once as the form POST, and its results are used', async () => {
    const { calls, impl } = scripted([html('', 202), html(RESULTS)])
    const out = await new DuckDuckGoHtmlSearch({ fetchImpl: impl, retryPauseMs: 0 }).search(
      'employment rights act 2025',
      5,
    )
    expect(out.ok).toBe(true)
    if (out.ok) expect(out.results[0]?.url).toBe('https://example.org/a')
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST'])
    expect(calls[1]?.url).toBe('https://html.duckduckgo.com/html/')
    expect(calls[1]?.body).toBe('q=employment+rights+act+2025')
    expect(calls[1]?.ua).toBe(calls[0]?.ua)
    expect(calls[1]?.ua).toMatch(/^AgenticTeam\//)
  })

  it('refused twice is a failure, and it is never "asked me to slow down"', async () => {
    const { calls, impl } = scripted([html('', 202), html('', 202)])
    const out = await new DuckDuckGoHtmlSearch({ fetchImpl: impl, retryPauseMs: 0 }).search('x', 5)
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.detail).not.toMatch(/slow down/)
      expect(out.detail).toMatch(/refusing/)
    }
    expect(calls).toHaveLength(2)
  })

  it('control: a 200 is not retried', async () => {
    const { calls, impl } = scripted([html(RESULTS)])
    await new DuckDuckGoHtmlSearch({ fetchImpl: impl, retryPauseMs: 0 }).search('x', 5)
    expect(calls).toHaveLength(1)
  })
})

describe('GOV.UK search', () => {
  it('reads the public API, makes links absolute and drops results with no link', async () => {
    const { calls, impl } = scripted([json(GOVUK)])
    const out = await new GovUkSearch({ fetchImpl: impl }).search('Employment Rights Act 2025', 5)
    expect(calls[0]?.url).toMatch(
      /^https:\/\/www\.gov\.uk\/api\/search\.json\?q=Employment%20Rights/,
    )
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.results).toHaveLength(1)
      expect(out.results[0]).toMatchObject({
        rank: 1,
        title: 'Employment Rights Act 2025',
        url: 'https://www.gov.uk/government/publications/employment-rights-act-2025',
      })
      expect(out.results[0]?.snippet).toContain('2025-12-18')
    }
  })

  it('an error status is a reason, not an empty answer', async () => {
    const { impl } = scripted([json({}, 503)])
    const out = await new GovUkSearch({ fetchImpl: impl }).search('x', 5)
    expect(out.ok).toBe(false)
  })
})

/*
  ADR-0107 changed what follows DuckDuckGo: Wikipedia for everything, GOV.UK only for a question about UK government
  matters (it answered a battery question with visas). The property B2-13 asked for is unchanged: the note says which
  provider answered, and why the ones before it did not. tests/browser/search-chain.test.ts holds the rest of the order.
*/
const WIKI_EMPTY = { query: { search: [] } }

describe('the fallback is said as what it is', () => {
  it('main engine refused, GOV.UK answered a government question: ok, and the note names both', async () => {
    // DuckDuckGo twice, Wikipedia (full query, then its first four words), then GOV.UK.
    const { impl } = scripted([
      html('', 202),
      html('', 202),
      json(WIKI_EMPTY),
      json(WIKI_EMPTY),
      json(GOVUK),
    ])
    const out = await defaultSearchProvider({
      fetchImpl: impl,
      govUk: true,
      retryPauseMs: 0,
    }).search('Employment Rights Act 2025 small employers', 5)
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.provider).toBe('gov.uk')
      expect(out.note).toMatch(/DuckDuckGo was unavailable/)
      expect(out.note).toMatch(/Wikipedia found nothing for this/)
      expect(out.note).toMatch(
        /these results are from GOV\.UK only, so they cover UK government pages/,
      )
    }
  })

  it('every provider fails: a plain "web search is unavailable"', async () => {
    const { impl } = scripted([html('', 202), html('', 202), json({}, 500)])
    const out = await defaultSearchProvider({ fetchImpl: impl, retryPauseMs: 0 }).search('x', 5)
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.detail).toMatch(/^web search is unavailable right now/)
      expect(out.detail).not.toMatch(/slow down/)
    }
  })

  it('the only provider that answered had nothing: an honest empty answer that says who was asked', async () => {
    const { impl } = scripted([html('', 202), html('', 202), json(WIKI_EMPTY)])
    const out = await defaultSearchProvider({ fetchImpl: impl, retryPauseMs: 0 }).search('x', 5)
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.results).toEqual([])
      expect(out.note).toMatch(/DuckDuckGo was unavailable/)
      expect(out.note).toMatch(/Wikipedia found nothing for this/)
    }
  })

  it('control: when the main engine answers, the fallback is never asked', async () => {
    const { calls, impl } = scripted([html(RESULTS)])
    const out = await new FallbackSearch(
      new DuckDuckGoHtmlSearch({ fetchImpl: impl }),
      new GovUkSearch({ fetchImpl: impl }),
    ).search('x', 5)
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.provider).toBe('duckduckgo-html')
      expect(out.note).toBeUndefined()
    }
    expect(calls).toHaveLength(1)
  })
})
