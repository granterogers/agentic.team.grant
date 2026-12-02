/**
 * Searching the public web, behind a port (web research).
 *
 * The office depends on `SearchProvider`, never on whichever engine answers this month, for the reason
 * `adapter.ts` gives about the browser runtime: the provider is swappable only if nothing above this file knows which
 * one it is.
 *
 * ## The one concrete provider, and what is NOT verified about it
 *
 * `DuckDuckGoHtmlSearch` asks DuckDuckGo's no-JavaScript results page. It needs no key, no account and no money, which is
 * the cost constraint this repository starts from. It is also an UNDOCUMENTED interface: the markup it parses is not a
 * contract, and an engine may answer a datacentre address with a challenge page instead of results. Both are handled
 * HONESTLY (a challenge is `ok: false` with a reason, never an empty list read as "nothing exists"), and both are why the
 * parser is tested only against fixtures written from the markup as documented by its users. **It has never been run
 * against the live service from this repository** (no outbound calls are made by tests). Treat the first live run as the
 * verification, and expect the parser to need adjusting.
 *
 * ## What a search does and does not do
 *
 * It sends the QUESTION to a third party. That is the unavoidable cost of searching and is why a harness job never calls it
 * (the handler refuses before it gets here). It reads results and nothing else: no click, no form, no cookie.
 */

import { isPrivateHost } from './fetched.ts'
import { normalise } from './links.ts'

export interface SearchResult {
  readonly url: string
  readonly title: string
  readonly snippet: string
  /** 1-based position the engine gave it. */
  readonly rank: number
}

export type SearchOutcome =
  | {
      readonly ok: true
      readonly results: readonly SearchResult[]
      readonly provider: string
      /** Set when these results came from a fallback: which engine refused, and what answered instead. */
      readonly note?: string
    }
  | { readonly ok: false; readonly detail: string; readonly provider: string }

export interface SearchProvider {
  readonly name: string
  /** The address the query is sent to, for the ledger that records every outward request. */
  urlFor(query: string): string
  search(query: string, limit: number): Promise<SearchOutcome>
}

const decode = (s: string): string =>
  s
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#x27;|&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')

const plain = (html: string): string =>
  decode(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()

/**
 * The address a result really points at.
 *
 * DuckDuckGo wraps every result in its own redirector (`//duckduckgo.com/l/?uddg=<encoded target>`). Following the wrapper
 * would send the click through the engine; the target is in the query string. A result with no recoverable target, and an
 * advertisement (`/y.js`), return null.
 */
export function unwrapResultUrl(href: string): string | null {
  const raw = decode(href.trim())
  if (raw === '') return null
  let u: URL
  try {
    u = new URL(raw.startsWith('//') ? `https:${raw}` : raw)
  } catch {
    return null
  }
  const host = u.hostname.toLowerCase()
  if (host === 'duckduckgo.com' || host.endsWith('.duckduckgo.com')) {
    if (u.pathname.startsWith('/y.js')) return null
    const target = u.searchParams.get('uddg')
    if (target === null) return null
    try {
      u = new URL(target)
    } catch {
      return null
    }
    // The LIVE service wraps an advertisement in the same redirector, so the unwrapped target is itself an engine address
    // (`duckduckgo.com/y.js?...`): a result is never one of the engine's own pages. (A hand-written fixture had the ad as a
    // bare /y.js link, which is why this was not seen until the real response was read.)
    const inner = u.hostname.toLowerCase()
    if (inner === 'duckduckgo.com' || inner.endsWith('.duckduckgo.com')) return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  if (isPrivateHost(u.hostname)) return null
  return normalise(u.toString())
}

/** True when the page is the engine's challenge rather than results. */
export function looksLikeAChallenge(html: string): boolean {
  return /anomaly-modal|g-recaptcha|unusual traffic|verify you are a human|are you a robot/i.test(
    html,
  )
}

/** Results out of the DuckDuckGo HTML page. Exported for the fixture tests. */
export function parseDuckDuckGoHtml(html: string, limit = 10): readonly SearchResult[] {
  const out: SearchResult[] = []
  const seen = new Set<string>()
  // Each result's title link carries class result__a; its snippet is the next result__snippet before the next title.
  const anchors = [
    ...html.matchAll(/<a\b[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*>[\s\S]*?<\/a>/gi),
  ]
  for (const [index, m] of anchors.entries()) {
    const tag = m[0]
    // A sponsored result sits in a container whose class says so; it is never an answer.
    const before = html.slice(Math.max(0, (m.index ?? 0) - 600), m.index ?? 0)
    const container = [...before.matchAll(/<div\b[^>]*class="([^"]*\bresult\b[^"]*)"/gi)].pop()?.[1]
    if (container !== undefined && /\bresult--ad\b/.test(container)) continue
    const href = /\bhref\s*=\s*"([^"]*)"/i.exec(tag)?.[1] ?? ''
    const url = unwrapResultUrl(href)
    if (url === null || seen.has(url)) continue
    const start = (m.index ?? 0) + tag.length
    const end = anchors[index + 1]?.index ?? html.length
    const between = html.slice(start, end)
    const snip = /<a\b[^>]*class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(
      between,
    )
    seen.add(url)
    out.push({
      rank: out.length + 1,
      snippet: snip === null ? '' : plain(snip[1] ?? '').slice(0, 400),
      title: plain(tag).slice(0, 200),
      url,
    })
    if (out.length >= limit) break
  }
  return out
}

export interface DuckDuckGoDeps {
  /** Injected so nothing in a test reaches a network. */
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
  /** The pause before the one retry after a 202 or 429. */
  readonly retryPauseMs?: number
}

export class DuckDuckGoHtmlSearch implements SearchProvider {
  readonly name = 'duckduckgo-html'

  private readonly fetchImpl: typeof fetch

  private readonly timeoutMs: number

  private readonly retryPauseMs: number

  constructor(deps: DuckDuckGoDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch
    this.timeoutMs = deps.timeoutMs ?? 15_000
    this.retryPauseMs = deps.retryPauseMs ?? 1_200
  }

  urlFor(query: string): string {
    return `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query.replace(/\s+/g, ' ').trim().slice(0, 300))}`
  }

  async search(query: string, limit: number): Promise<SearchOutcome> {
    const q = query.replace(/\s+/g, ' ').trim().slice(0, 300)
    if (q === '')
      return { detail: 'there was nothing to search for', ok: false, provider: this.name }
    const control = new AbortController()
    const timer = setTimeout(() => control.abort(), this.timeoutMs)
    try {
      const headers = {
        accept: 'text/html',
        // Named honestly, as the fetched browser does.
        'user-agent': 'AgenticTeam/1.0 (+https://ai-team-hq.vercel.app)',
      }
      let response = await this.fetchImpl(this.urlFor(q), {
        headers,
        redirect: 'error',
        signal: control.signal,
      })
      /*
        ONCE MORE, THE WAY THE ENGINE'S OWN FORM ASKS (QA round of 2 December 2026, B2-13 and B1-4). The page's search box
        POSTs; a GET from a datacentre address is the request it answers with 202 most often. One retry after a short
        pause, with the same honest user agent: never a disguise, and never a loop.
      */
      if (response.status === 202 || response.status === 429) {
        await new Promise((resolve) => setTimeout(resolve, this.retryPauseMs))
        response = await this.fetchImpl('https://html.duckduckgo.com/html/', {
          body: new URLSearchParams({ q }).toString(),
          headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' },
          method: 'POST',
          redirect: 'error',
          signal: control.signal,
        })
      }
      if (response.status === 202 || response.status === 429) {
        return {
          detail: `the web search engine is refusing the office's requests right now (it answered http ${String(response.status)} twice)`,
          ok: false,
          provider: this.name,
        }
      }
      if (!response.ok) {
        return {
          detail: `the search engine answered http ${String(response.status)}`,
          ok: false,
          provider: this.name,
        }
      }
      const html = await response.text()
      if (looksLikeAChallenge(html)) {
        return {
          detail: 'the search engine put up a challenge instead of results',
          ok: false,
          provider: this.name,
        }
      }
      const results = parseDuckDuckGoHtml(html, Math.max(1, Math.min(limit, 20)))
      // An empty list is a real answer ONLY when the page looks like a results page; otherwise the markup changed.
      if (results.length === 0 && !/no results|result--no-result|did not match any/i.test(html)) {
        return {
          detail: 'the results page was not in a shape I recognise, so I cannot say there are none',
          ok: false,
          provider: this.name,
        }
      }
      return { ok: true, provider: this.name, results }
    } catch (error) {
      const aborted = (error as Error)?.name === 'AbortError'
      return {
        detail: aborted
          ? 'the search timed out'
          : `the search failed: ${String((error as Error).message).slice(0, 120)}`,
        ok: false,
        provider: this.name,
      }
    } finally {
      clearTimeout(timer)
    }
  }
}

/**
 * GOV.UK's own search, a documented public API (https://www.gov.uk/api/search.json): no key, no account, no cost, and it
 * answers datacentre addresses. It searches GOV.UK only, so it is a FALLBACK, never the main engine, and every result it
 * gives is named as GOV.UK's. It is what the round's UK questions needed (B1-1 the Employment Rights Act 2025, B1-12 VAT
 * on training).
 */
export class GovUkSearch implements SearchProvider {
  readonly name = 'gov.uk'

  private readonly fetchImpl: typeof fetch

  private readonly timeoutMs: number

  constructor(deps: DuckDuckGoDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch
    this.timeoutMs = deps.timeoutMs ?? 10_000
  }

  urlFor(query: string): string {
    const q = encodeURIComponent(query.replace(/\s+/g, ' ').trim().slice(0, 300))
    return `https://www.gov.uk/api/search.json?q=${q}&count=10&fields=title,link,description,public_timestamp`
  }

  async search(query: string, limit: number): Promise<SearchOutcome> {
    const q = query.replace(/\s+/g, ' ').trim()
    if (q === '')
      return { detail: 'there was nothing to search for', ok: false, provider: this.name }
    const control = new AbortController()
    const timer = setTimeout(() => control.abort(), this.timeoutMs)
    try {
      const response = await this.fetchImpl(this.urlFor(q), {
        headers: {
          accept: 'application/json',
          'user-agent': 'AgenticTeam/1.0 (+https://ai-team-hq.vercel.app)',
        },
        redirect: 'error',
        signal: control.signal,
      })
      if (!response.ok) {
        return {
          detail: `GOV.UK search answered http ${String(response.status)}`,
          ok: false,
          provider: this.name,
        }
      }
      const body = (await response.json()) as { results?: unknown }
      const rows = Array.isArray(body.results) ? (body.results as Record<string, unknown>[]) : []
      const results: SearchResult[] = rows
        .map((r) => {
          const link = String(r.link ?? '')
          const url = link.startsWith('/') ? `https://www.gov.uk${link}` : link
          const when = String(r.public_timestamp ?? '').slice(0, 10)
          const about = String(r.description ?? '').trim()
          return {
            snippet: [about, when === '' ? '' : `Published or updated ${when}.`]
              .filter((s) => s !== '')
              .join(' '),
            title: String(r.title ?? '').trim(),
            url,
          }
        })
        .filter((r) => /^https:\/\//.test(r.url) && r.title !== '')
        .slice(0, Math.max(1, Math.min(limit, 20)))
        .map((r, i) => ({ ...r, rank: i + 1 }))
      return { ok: true, provider: this.name, results }
    } catch (error) {
      const aborted = (error as Error)?.name === 'AbortError'
      return {
        detail: aborted
          ? 'GOV.UK search timed out'
          : `GOV.UK search failed: ${String((error as Error).message).slice(0, 120)}`,
        ok: false,
        provider: this.name,
      }
    } finally {
      clearTimeout(timer)
    }
  }
}

/**
 * The main engine, and when it refuses, the fallback, said as what it is.
 *
 * Results from the fallback carry a provider name that says the main engine refused and which source answered instead,
 * so what the office tells the owner can be true about where its sources came from. When both fail, the detail says
 * plainly that web search is unavailable, which is the sentence the owner asked for in place of "asked me to slow down
 * (http 202)".
 */
export class FallbackSearch implements SearchProvider {
  readonly name: string

  constructor(
    private readonly primary: SearchProvider,
    private readonly secondary: SearchProvider,
  ) {
    this.name = primary.name
  }

  urlFor(query: string): string {
    return this.primary.urlFor(query)
  }

  async search(query: string, limit: number): Promise<SearchOutcome> {
    const first = await this.primary.search(query, limit)
    if (first.ok) return first
    const second = await this.secondary.search(query, limit)
    if (second.ok && second.results.length > 0) {
      return {
        note: `the main web search was unavailable (${first.detail}); these results are from ${second.provider} only, so they cover UK government pages and nothing else`,
        ok: true,
        provider: second.provider,
        results: second.results,
      }
    }
    return {
      detail: `web search is unavailable right now: ${first.detail}${
        second.ok ? `, and ${second.provider} had nothing for this` : `, and ${second.detail}`
      }`,
      ok: false,
      provider: first.provider,
    }
  }
}

/** The provider that ships. A function so a suite can see which one without constructing it. */
export const defaultSearchProvider = (deps: DuckDuckGoDeps = {}): SearchProvider =>
  new FallbackSearch(new DuckDuckGoHtmlSearch(deps), new GovUkSearch(deps))
