# ADR-0107: web research searches for the subject, keeps what is about it, and answers only from it

- Status: accepted, 11 December 2026
- Origin: a live TEST-office run of 11 December 2026. The request was: "Research the current state of home battery
  storage for solar in the UK: typical prices, the main products, and the payback period. Cite your sources."
  DuckDuckGo refused the search (http 202, twice). The fallback then sent the whole sentence to GOV.UK and got back
  "Check if you need a UK visa", "Universal Credit", "Research and statistics" and "Accessibility statement". It kept
  and cited all four, and the reply was only verbatim passages.
- Code: `src/browser/search.ts` (`TavilySearch`, `WikipediaSearch`, `ChainSearch`, `providerLabel`,
  `defaultSearchProvider`), `src/browser/search-key.ts`, `src/browser/query.ts`, `src/browser/grounded.ts`,
  `src/browser/research.ts` (`composeResearch`), `src/handlers/web-research.ts`, `src/agents/perform.ts` (`web.search`),
  `src/office/pass.ts`, migration `1193_web_search_has_a_key_the_owner_saves_and_a_status_he_can_read.sql`,
  `supabase/functions/hq-api/index.ts` (`web_search`, `set_search_key`), `web/studio/app.js` and `settings.js`
  (Settings, Services, Web search)
- Proofs: `tests/browser/search-chain.test.ts`, `tests/browser/query.test.ts`, `tests/browser/grounded.test.ts`,
  `scripts/isolated/web-research-quality-1211.ts` (extended tier), `scripts/verify/websearch-ui.ts`

## Decision

1. **The search provider order is Tavily, then DuckDuckGo, then Wikipedia, then GOV.UK only for UK-government
   questions.** Tavily is asked first when a key is saved. The request is `POST https://api.tavily.com/search` with
   `search_depth: basic`, at most 8 results, and `include_answer: false`. Its "answer" is never asked for or used. The
   free tier is 1,000 searches a month with no card, so this adds no cost. Wikipedia needs no key and answers when the
   others do not. GOV.UK is in the chain only when `aboutUkGovernment(request)` says the question is about UK
   government matters (tax, benefits, visas, councils, regulations).
2. **The fallback note is the chain's own words.** The note names each provider that did not answer and why, then says
   which provider the results came from and what that provider can cover. For example: "these results are from
   Wikipedia only, so they are encyclopaedia articles rather than current prices or news". The note can no longer say
   GOV.UK when Wikipedia answered.
3. **The key is a vault secret, `search.tavily_api_key`.** Only the operator saves it, in Settings, Services, Web
   search (`app.hq_set_search_key`, in `OPERATOR_ONLY` at the gateway). The function checks its shape: it must start
   with `tvly-`, and a token from another service is refused by its prefix. The worker reads it in
   `src/browser/search-key.ts` from `vault.decrypted_secrets`, by name, on its own connection, the way the Cloudflare
   token is read. It goes into one request header to api.tavily.com and nowhere else. `app.hq_web_search` tells the
   page only whether a key is saved, the provider order, and which provider answered the last search and when. It never
   gives the page a query or the key. The key is classed `infra`.
4. **The search is asked for the subject, not the sentence.** `researchQuery` is deterministic and table-driven. It
   takes out instruction words ("research the current state of", "cite your sources", "please", question frames, and
   modifiers such as "typical" and "main"). It keeps the subject and its qualifiers, puts a place first, and asks one
   query for each listed part, at most 3. The battery sentence becomes "UK home battery storage solar prices products
   payback period", searched as "... prices", "... products" and "... payback period".
5. **Nothing is kept or cited unless it is about the subject.** A search result whose title and snippet share no
   subject word is not opened (`plainlyUnrelated`). A page that is opened is kept only when its title and text hold the
   subject's key stems (`aboutTheSubject`). All of them are needed when there are 1 or 2, and all but one when there
   are more, plus at least one qualifier. A page that fails is noted on the ledger as "not about ..., so not kept" and
   counted in the reply. When nothing is about the subject, the reply says so, keeps nothing and cites nothing.
6. **The reply opens with a short answer, written only from the kept passages.** The office router (free and cheap
   models, no new dependency) drafts it from the kept passages alone. Every sentence must cite a kept page as `[n]`.
   Every figure in a sentence must appear in a passage of the page it cites, and the sentence must share content words
   with those passages. No source may be named that the run did not read (ADR-0106). A sentence that fails is removed,
   and the reply says how many were removed. The verbatim passages stay under the answer, shortened. A run with no
   model, or whose model fails, gives the passages alone and says why.

## Consequences

- Do not send the whole request to a search engine. Do not keep a page because the search returned it. Do not use
  Tavily's own "answer". Do not let a model-written sentence through without its `[n]` and its figures checked. Each of
  these reverses this decision, and the proofs go red.
- The relevance check is lexical. A page that is about the subject but uses only synonyms for it (for example
  "accumulator" for "battery") is not kept. A short list of related words would fix that if it starts to matter.
- When no key is saved, DuckDuckGo often refuses the worker's address, so most searches fall back to Wikipedia. The
  reply then says that its results are encyclopaedia articles, not current prices. Saving a Tavily key fixes this.
- The search step records `found_via.provider` and `found_via.query` on the ledger. This is the only place the status
  card learns which provider answered.
