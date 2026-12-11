/**
 * The search the worker uses, with the office's Tavily key read from the vault (ADR-0107).
 *
 * The key is read here, server side, the way every other vaulted provider credential the worker holds is read
 * (`browser.cloudflare_token` in web-research.ts, `openrouter.api_key` through the router): from `vault.decrypted_secrets`
 * by name, by the worker's own connection. It goes into one request header to api.tavily.com and nowhere else: it is not
 * logged, not put in an outcome or a ledger row, and never sent to the page (Settings learns only whether one is saved,
 * from `app.hq_web_search`).
 */
import type { SqlExecutor } from '../db/executor.ts'
import { aboutUkGovernment } from './query.ts'
import { type DuckDuckGoDeps, defaultSearchProvider, type SearchProvider } from './search.ts'

/** The vault entry's name. Saved by `app.hq_set_search_key` (Settings, Services, Web search; operator only). */
export const TAVILY_SECRET = 'search.tavily_api_key'

/** The saved key, or null when there is none or it cannot be read (then the chain starts at DuckDuckGo). */
export async function tavilyKey(db: SqlExecutor): Promise<string | null> {
  try {
    // raw-sql[2]: no office row is read; one named deployment credential, by the worker's own connection.
    const row = (
      await db.execute(
        // The name is written out (it is TAVILY_SECRET) so tests/credentials/direct-reads.test.ts can class it.
        `select (select decrypted_secret from vault.decrypted_secrets where name = 'search.tavily_api_key') as k`,
      )
    ).rows[0] as { k?: string | null } | undefined
    const k = typeof row?.k === 'string' ? row.k.trim() : ''
    return k === '' ? null : k
  } catch {
    return null
  }
}

/** The chain for this request: Tavily when a key is saved, DuckDuckGo, Wikipedia, and GOV.UK for a government question. */
export async function searchProviderFor(
  db: SqlExecutor,
  request: string,
  deps: DuckDuckGoDeps = {},
): Promise<SearchProvider> {
  return defaultSearchProvider({
    ...deps,
    govUk: aboutUkGovernment(request),
    tavilyKey: await tavilyKey(db),
  })
}
