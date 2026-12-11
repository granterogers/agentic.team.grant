/**
 * Searching the public web, behind a port (web research).
 *
 * The office depends on `SearchProvider`, never on whichever engine answers this month, for the reason
 * `adapter.ts` gives about the browser runtime: the provider is swappable only if nothing above this file knows which
 * one it is.
 *
 * ## The providers, in the order they are asked (ADR-0107)
 *
 *   1. `TavilySearch`, when a key is saved in the vault (`search.tavily_api_key`): a documented search API, free up to
 *      1,000 searches a month, that answers from a datacentre;
 *   2. `DuckDuckGoHtmlSearch`, below;
 *   3. `WikipediaSearch`, MediaWiki's documented search, no key;
 *   4. `GovUkSearch`, only for a question about UK government matters (`aboutUkGovernment` in query.ts): it searches
 *      GOV.UK alone, and answered a question about home batteries with visas and Universal Credit (11 December 2026).
 *
 * `ChainSearch` asks them in turn and its note says which answered and why the ones before it did not.
 *
 * ## DuckDuckGo, and what is NOT verified about it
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
      /** The address of the provider that answered, for the ledger (absent: the provider's own `urlFor`). */
      readonly url?: string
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

const USER_AGENT = 'AgenticTeam/1.0 (+https://ai-team-hq.vercel.app)'

const failure = (provider: string, error: unknown, what: string): SearchOutcome => {
  const aborted = (error as Error)?.name === 'AbortError'
  return {
    detail: aborted
      ? `${what} timed out`
      : `${what} failed: ${String((error as Error)?.message ?? error).slice(0, 120)}`,
    ok: false,
    provider,
  }
}

const publicHttps = (url: string): boolean => {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && !isPrivateHost(u.hostname)
  } catch {
    return false
  }
}

export interface TavilyDeps extends DuckDuckGoDeps {
  /** The office's Tavily key, read from the vault by the worker (`search.tavily_api_key`). Never logged, never returned. */
  readonly apiKey: string
}

/**
 * Tavily's Search API (ADR-0107): a documented search API built for agents, POST https://api.tavily.com/search with the
 * key as a bearer token. Its free tier is 1,000 credits a month with no card; a "basic" search costs one credit. It
 * answers from a datacentre, which DuckDuckGo's results page does not (it refuses Supabase's addresses with http 202).
 *
 * What is used: each result's title, address and content (a passage Tavily lifted from the page), as a search result and
 * nothing more. Its `answer` field is NOT asked for and never used: a summary written by somebody else's model is not a
 * page the office read, and nothing it says could be cited.
 */
export class TavilySearch implements SearchProvider {
  readonly name = 'tavily'

  private readonly fetchImpl: typeof fetch

  private readonly timeoutMs: number

  private readonly apiKey: string

  constructor(deps: TavilyDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch
    this.timeoutMs = deps.timeoutMs ?? 15_000
    this.apiKey = deps.apiKey.trim()
  }

  /** The address asked. The query travels in the body, and the key in a header: neither is in this. */
  urlFor(_query: string): string {
    return 'https://api.tavily.com/search'
  }

  async search(query: string, limit: number): Promise<SearchOutcome> {
    const q = query.replace(/\s+/g, ' ').trim().slice(0, 400)
    if (q === '')
      return { detail: 'there was nothing to search for', ok: false, provider: this.name }
    if (this.apiKey === '')
      return { detail: 'no Tavily key is saved', ok: false, provider: this.name }
    const control = new AbortController()
    const timer = setTimeout(() => control.abort(), this.timeoutMs)
    try {
      const response = await this.fetchImpl(this.urlFor(q), {
        body: JSON.stringify({
          include_answer: false,
          include_images: false,
          include_raw_content: false,
          max_results: Math.max(1, Math.min(limit, 8)),
          query: q,
          search_depth: 'basic',
        }),
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${this.apiKey}`,
          'content-type': 'application/json',
          'user-agent': USER_AGENT,
        },
        method: 'POST',
        redirect: 'error',
        signal: control.signal,
      })
      // The body of a refusal is not read back into a detail: nothing Tavily says can carry the key into a log.
      if (response.status === 401 || response.status === 403) {
        return {
          detail: `Tavily refused the key (http ${String(response.status)}); it may be mistyped or revoked, so save a new one in Settings, Services, Web search`,
          ok: false,
          provider: this.name,
        }
      }
      if (response.status === 429) {
        return {
          detail: 'Tavily is limiting requests right now (http 429)',
          ok: false,
          provider: this.name,
        }
      }
      if (response.status === 432 || response.status === 433) {
        return {
          detail: `this month's free Tavily searches are used up (http ${String(response.status)})`,
          ok: false,
          provider: this.name,
        }
      }
      if (!response.ok) {
        return {
          detail: `Tavily answered http ${String(response.status)}`,
          ok: false,
          provider: this.name,
        }
      }
      const body = (await response.json()) as { results?: unknown }
      if (!Array.isArray(body.results)) {
        return {
          detail:
            'Tavily answered in a shape I do not recognise, so I cannot say there are no results',
          ok: false,
          provider: this.name,
        }
      }
      const seen = new Set<string>()
      const results: SearchResult[] = []
      for (const r of body.results as Record<string, unknown>[]) {
        const url = String(r.url ?? '').trim()
        const title = plain(String(r.title ?? '')).slice(0, 200)
        if (!publicHttps(url) || title === '') continue
        const key = normalise(url)
        if (seen.has(key)) continue
        seen.add(key)
        results.push({
          rank: results.length + 1,
          snippet: plain(String(r.content ?? '')).slice(0, 400),
          title,
          url: key,
        })
        if (results.length >= Math.max(1, Math.min(limit, 8))) break
      }
      return { ok: true, provider: this.name, results, url: this.urlFor(q) }
    } catch (error) {
      return failure(this.name, error, 'the Tavily search')
    } finally {
      clearTimeout(timer)
    }
  }
}

/**
 * Wikipedia's own search (MediaWiki's documented `list=search`), no key, no account, no cost, and it answers datacentre
 * addresses. A general FALLBACK: an encyclopaedia, not the web, so what it answers is named as Wikipedia's. A long query
 * that finds nothing is tried once more with its first four words (it searches for every word).
 */
export class WikipediaSearch implements SearchProvider {
  readonly name = 'wikipedia'

  private readonly fetchImpl: typeof fetch

  private readonly timeoutMs: number

  constructor(deps: DuckDuckGoDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch
    this.timeoutMs = deps.timeoutMs ?? 10_000
  }

  urlFor(query: string, limit = 8): string {
    const q = encodeURIComponent(query.replace(/\s+/g, ' ').trim().slice(0, 300))
    return `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&utf8=1&srprop=snippet&srlimit=${String(Math.max(1, Math.min(limit, 20)))}&srsearch=${q}`
  }

  private async once(q: string, limit: number, signal: AbortSignal): Promise<SearchOutcome> {
    const response = await this.fetchImpl(this.urlFor(q, limit), {
      headers: { accept: 'application/json', 'user-agent': USER_AGENT },
      redirect: 'error',
      signal,
    })
    if (!response.ok) {
      return {
        detail: `Wikipedia search answered http ${String(response.status)}`,
        ok: false,
        provider: this.name,
      }
    }
    const body = (await response.json()) as { query?: { search?: unknown } }
    const rows = body.query?.search
    if (!Array.isArray(rows)) {
      return {
        detail: 'Wikipedia answered in a shape I do not recognise',
        ok: false,
        provider: this.name,
      }
    }
    const results = (rows as Record<string, unknown>[])
      .map((r) => String(r.title ?? '').trim())
      .map((title, i) => ({
        snippet: plain(String((rows[i] as Record<string, unknown>).snippet ?? '')).slice(0, 400),
        title,
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
      }))
      .filter((r) => r.title !== '')
      .slice(0, Math.max(1, Math.min(limit, 20)))
      .map((r, i) => ({ ...r, rank: i + 1 }))
    return { ok: true, provider: this.name, results, url: this.urlFor(q, limit) }
  }

  async search(query: string, limit: number): Promise<SearchOutcome> {
    const q = query.replace(/\s+/g, ' ').trim()
    if (q === '')
      return { detail: 'there was nothing to search for', ok: false, provider: this.name }
    const control = new AbortController()
    const timer = setTimeout(() => control.abort(), this.timeoutMs)
    try {
      const first = await this.once(q, limit, control.signal)
      const short = q.split(' ').slice(0, 4).join(' ')
      if (first.ok && first.results.length === 0 && short !== q) {
        return await this.once(short, limit, control.signal)
      }
      return first
    } catch (error) {
      return failure(this.name, error, 'Wikipedia search')
    } finally {
      clearTimeout(timer)
    }
  }
}

/** How a provider is named to a person, and what its results can and cannot cover. */
export function providerLabel(name: string): { readonly name: string; readonly covers: string } {
  switch (name) {
    case 'tavily':
      return { covers: 'the web', name: 'Tavily' }
    case 'duckduckgo-html':
      return { covers: 'the web', name: 'DuckDuckGo' }
    case 'wikipedia':
      return {
        covers: 'so they are encyclopaedia articles rather than current prices or news',
        name: 'Wikipedia',
      }
    case 'gov.uk':
      return { covers: 'so they cover UK government pages and nothing else', name: 'GOV.UK' }
    default:
      return { covers: 'the web', name }
  }
}

/**
 * Providers in order, the first that answers with results winning (ADR-0107). Replaces the two-step fallback in the
 * provider that ships; `FallbackSearch` stays for anything built on it.
 *
 * The note is TRUE about which provider answered: it names each one that was asked first and why it did not answer, any
 * that was not asked (`skipped`, such as Tavily with no key saved), and what the answering one covers. An empty answer
 * from an earlier provider is a real "nothing" from it, and the next is asked; only when every provider is empty or
 * failed is the run said to have found nothing.
 */
export class ChainSearch implements SearchProvider {
  readonly name: string

  constructor(
    private readonly providers: readonly SearchProvider[],
    private readonly skipped: readonly string[] = [],
  ) {
    if (providers.length === 0) throw new Error('a search chain needs at least one provider')
    this.name = providers[0]?.name ?? 'none'
  }

  /** The names in the order they are asked. */
  get order(): readonly string[] {
    return this.providers.map((p) => p.name)
  }

  urlFor(query: string): string {
    return this.providers[0]?.urlFor(query) ?? ''
  }

  async search(query: string, limit: number): Promise<SearchOutcome> {
    const misses: string[] = [...this.skipped]
    let emptyFrom: string | null = null
    for (const [i, provider] of this.providers.entries()) {
      const got = await provider.search(query, limit)
      if (got.ok && got.results.length > 0) {
        if (i === 0 && this.skipped.length === 0) return got
        const label = providerLabel(got.provider)
        return {
          note: `${misses.join('; ')}; these results are from ${label.name}${label.covers === 'the web' ? '' : ` only, ${label.covers}`}`,
          ok: true,
          provider: got.provider,
          results: got.results,
          url: got.url ?? provider.urlFor(query),
        }
      }
      const label = providerLabel(provider.name).name
      if (got.ok) {
        emptyFrom ??= provider.name
        misses.push(`${label} found nothing for this`)
      } else {
        misses.push(`${label} was unavailable (${got.detail})`)
      }
    }
    if (emptyFrom !== null) {
      // Somebody answered, with nothing: a real "no results", said with who was asked.
      return {
        note: misses.join('; '),
        ok: true,
        provider: emptyFrom,
        results: [],
      }
    }
    return {
      detail: `web search is unavailable right now: ${misses.join('; ')}`,
      ok: false,
      provider: this.name,
    }
  }
}

export interface SearchDeps extends DuckDuckGoDeps {
  /** The vaulted Tavily key, or null/empty when none is saved. */
  readonly tavilyKey?: string | null
  /** Ask GOV.UK too (last), because the question is about UK government matters (`aboutUkGovernment`). */
  readonly govUk?: boolean
}

/**
 * The provider that ships (ADR-0107): Tavily when a key is saved, then DuckDuckGo, then Wikipedia, then GOV.UK only for a
 * question about UK government matters. A function so a suite can see which one without constructing it.
 */
export const defaultSearchProvider = (deps: SearchDeps = {}): ChainSearch => {
  const key = (deps.tavilyKey ?? '').trim()
  const chain: SearchProvider[] = [
    ...(key === '' ? [] : [new TavilySearch({ ...deps, apiKey: key })]),
    new DuckDuckGoHtmlSearch(deps),
    new WikipediaSearch(deps),
    ...(deps.govUk === true ? [new GovUkSearch(deps)] : []),
  ]
  return new ChainSearch(
    chain,
    key === '' ? ['Tavily is not set up (no key saved in Settings, Services, Web search)'] : [],
  )
}
