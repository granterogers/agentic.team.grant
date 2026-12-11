/**
 * Web research keeps only what is about the question, and answers only from it (1193, ADR-0107).
 *
 *   npx tsx scripts/isolated/web-research-quality-1211.ts <replica-db>      (default: ah_cand)
 *
 * The run this answers (TEST office, 11 December 2026): "Research the current state of home battery storage for solar in
 * the UK: typical prices, the main products, and the payback period. Cite your sources." went to GOV.UK as one whole
 * sentence, came back with "Check if you need a UK visa", "Universal Credit", "Research and statistics" and
 * "Accessibility statement", and kept and cited all four.
 *
 * The real handler is driven on a LOCAL replica in one transaction that is rolled back. The search, the pages and the
 * model are functions in this file: nothing here makes an outbound call. Proved:
 *
 *   - the search is asked for the subject ("UK home battery storage solar ..."), never the whole sentence, at most 3 times;
 *   - the four GOV.UK pages are not kept and not cited: three plainly unrelated results are never opened, the one whose
 *     snippet mentioned batteries is opened, found not to be about the subject, noted on the ledger as "not about ...,
 *     so not kept", and counted in the reply; the battery pages are kept as the project's documents;
 *   - the model is shown the kept pages only, and of its draft a sentence with a figure the cited page does not hold,
 *     an uncited sentence and a sentence citing a page never read are removed; the reply says how many;
 *   - a search with nothing relevant keeps nothing, cites nothing, and says so;
 *   - the ledger records which provider answered and the query it was asked, and app.hq_web_search reports the last
 *     provider to the page with no query and no key in it;
 *   - app.hq_set_search_key refuses an empty box, a wrong shape, another service's key and another office; stores a right
 *     one in the vault (cleaned of a zero-width space), which the worker's reader returns and the status never does; the
 *     chain then starts at Tavily, and asks GOV.UK only for a UK-government question; search.tavily_api_key is infra;
 *   - CONTROLS: a kept GOV.UK document, a cited figure the page does not hold, and a status that carries the key are each
 *     caught by the same detectors, so this proof can go red.
 *
 * Red on a clone without 1193 (app.hq_set_search_key does not exist).
 */
import { FetchedBrowser } from '../../src/browser/fetched.ts'
import type { ChainSearch, SearchProvider, SearchResult } from '../../src/browser/search.ts'
import { searchProviderFor, tavilyKey } from '../../src/browser/search-key.ts'
import { webResearchHandler } from '../../src/handlers/web-research.ts'
import type { Job } from '../../src/jobs/worker.ts'
import type { CompletionRequest, CompletionResult } from '../../src/providers/router.ts'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'ah_cand')
const one = async (sql: string): Promise<Record<string, unknown>> =>
  ((await db.execute(sql)).rows[0] ?? {}) as Record<string, unknown>
const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
const J = (x: unknown): Record<string, unknown> =>
  (typeof x === 'string' ? JSON.parse(x) : (x ?? {})) as Record<string, unknown>
let failed = 0
let passed = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : ` - ${detail}`}`)
}

const QUESTION =
  'Research the current state of home battery storage for solar in the UK: typical prices, the main products, and the payback period. Cite your sources.'

// ---- the fake web: the four GOV.UK pages of the live run, and two pages that are about the question ----------------
const BATTERY = 'https://a.example/home-battery-storage-uk'
const WORTH = 'https://b.example/is-solar-battery-storage-worth-it'
const VISA = 'https://www.gov.uk/check-uk-visa'
const CREDIT = 'https://www.gov.uk/universal-credit'
const STATS = 'https://www.gov.uk/search/research-and-statistics'
const ACCESS = 'https://www.gov.uk/help/accessibility-statement'
const page = (title: string, ...paras: string[]): string =>
  `<html><head><title>${title}</title></head><body>${paras.map((p) => `<p>${p}</p>`).join('\n')}</body></html>`
const SITE: Record<string, string> = {
  [BATTERY]: page(
    'Home battery storage for solar panels in the UK: costs and payback',
    'A home battery storage system for solar panels typically costs £4,500 to £6,000 installed in the UK.',
    'The main products are the Tesla Powerwall 3, the GivEnergy All in One and the Fox ESS battery storage range.',
    'With solar panels and a smart tariff, the payback period for battery storage is usually 9 to 12 years.',
  ),
  [WORTH]: page(
    'Is solar battery storage worth it?',
    'Solar battery storage lets a household use more of the electricity its panels make, rather than exporting it.',
    'A battery storage system lasts around 10 to 15 years, and most come with a ten year warranty.',
  ),
  [VISA]: page(
    'Check if you need a UK visa',
    'You may need a visa to come to the UK to visit, study or work. Answer a few questions to find out.',
  ),
  [CREDIT]: page(
    'Universal Credit',
    'Universal Credit is a payment to help with your living costs. It is paid monthly.',
  ),
  [STATS]: page(
    'Research and statistics',
    'Find statistics and research published by government departments.',
    'Topics include energy, transport, battery recycling and housing.',
  ),
  [ACCESS]: page(
    'Accessibility statement for GOV.UK',
    'This statement applies to content published on the GOV.UK domain.',
  ),
}
const fetched: string[] = []
const fakeFetch = (async (u: string, init?: RequestInit) => {
  fetched.push(`${init?.method ?? 'GET'} ${u}`)
  const html = SITE[u.replace(/#.*/, '')]
  return html === undefined
    ? new Response('not found', { status: 404 })
    : new Response(html, { headers: { 'content-type': 'text/html' } })
}) as unknown as typeof fetch
const adapter = new FetchedBrowser({ fetchImpl: fakeFetch })

const result = (rank: number, title: string, url: string, snippet = ''): SearchResult => ({
  rank,
  snippet,
  title,
  url,
})
const GOVUK_FOUR = [
  result(1, 'Check if you need a UK visa', VISA, 'Find out if you need a visa to come to the UK.'),
  result(2, 'Universal Credit', CREDIT, 'A payment to help with your living costs.'),
  // The live run's third page, given a snippet that mentions batteries, so it is opened and must be judged by its text.
  result(3, 'Research and statistics', STATS, 'Statistics on energy, including battery recycling.'),
  result(4, 'Accessibility statement', ACCESS, 'How accessible GOV.UK is.'),
]
const searchedFor: string[] = []
const fixtureSearch = (results: readonly SearchResult[]): SearchProvider => ({
  name: 'fixture-search',
  urlFor: (q) => `https://search.fixture.invalid/?q=${encodeURIComponent(q)}`,
  async search(q) {
    searchedFor.push(q)
    return { ok: true, provider: 'fixture-search', results: [...results] }
  },
})

// ---- the fake model: it answers from whatever it is shown, and adds four sentences that must not survive ------------
const shown: string[] = []
const router = {
  async complete(request: CompletionRequest): Promise<CompletionResult> {
    const user = request.messages.find((m) => m.role === 'user')?.content ?? ''
    shown.push(user)
    const n = /\[(\d+)\] Home battery storage/.exec(user)?.[1] ?? '1'
    return {
      completionTokens: 80,
      content: [
        `A home battery storage system for solar panels costs £4,500 to £6,000 installed in the UK [${n}].`,
        `The main products are the Tesla Powerwall 3, the GivEnergy All in One and the Fox ESS range [${n}].`,
        `The payback period for battery storage is about 7 years [${n}].`,
        'Battery storage has become very popular across the country.',
        'Prices fell by 40% last year [9].',
      ].join(' '),
      cost: 0,
      model: 'fixture/model',
      promptTokens: 400,
    }
  },
}

await db.execute('begin')
try {
  const OP = String((await one('select app.operator_office()::text o')).o)
  const ACTOR = String((await one(`select app.office_actor(${lit(OP)}::uuid) a`)).a)
  const OTHER = String(
    (
      await one(
        `select office_id::text o from public.offices where state = 'active' and office_id <> ${lit(OP)}::uuid
          order by kind = 'person' desc, created_at limit 1`,
      )
    ).o,
  )
  const PA = String(
    (
      await one(
        `insert into public.projects (slug, name, office_id) values ('zz-wrq-a', 'Home batteries', ${lit(OP)}::uuid) returning project_id::text id`,
      )
    ).id,
  )
  const makeJob = async (config: Record<string, unknown>): Promise<Job> => {
    const id = String(
      (
        await one(
          `insert into public.jobs (kind, requested_by, project_id, office_id, idempotency_key, correlation_id, pinned_config, recipient_agent)
           values ('web.research', 'telegram:424242', ${lit(PA)}::uuid, ${lit(OP)}::uuid, 'wrq-' || gen_random_uuid(), gen_random_uuid(),
                   ${lit(JSON.stringify(config))}::jsonb, 'chief-of-staff') returning job_id::text id`,
        )
      ).id,
    )
    return {
      attempt: 1,
      correlationId: id,
      idempotencyKey: id,
      jobId: id,
      kind: 'web.research',
      projectId: PA,
    }
  }
  const handlerWith = (search: SearchProvider) =>
    webResearchHandler({
      adapter,
      db,
      projectRef: 'local',
      router,
      search,
      serviceKey: 'local',
      store: (async () => ({ bytes: 0, error: null, ok: true, path: '' })) as never,
    })
  const docsOf = async (jobId: string): Promise<string[]> =>
    (
      (
        await db.execute(
          `select external_ref u from public.documents where produced_by_job = ${lit(jobId)}::uuid order by created_at`,
        )
      ).rows as { u: string }[]
    ).map((r) => r.u)

  // ---- detectors, used on the run and again on planted defects -----------------------------------------------------
  const govukKept = (urls: readonly string[]): boolean => urls.some((u) => u.includes('gov.uk'))
  const govukCited = (body: string): boolean =>
    /visa|Universal Credit|Accessibility statement|Research and statistics -/.test(body)
  const figureNotOnPage = (body: string): boolean => /7 years|40%/.test(body)

  // ===== 1. the battery question, against the live run's results plus two real answers ===============================
  const results = [
    result(
      1,
      'Home battery storage for solar panels in the UK',
      BATTERY,
      'Costs, products and payback.',
    ),
    ...GOVUK_FOUR.map((r) => ({ ...r, rank: r.rank + 1 })),
    result(
      6,
      'Is solar battery storage worth it?',
      WORTH,
      'What a battery does with solar panels.',
    ),
  ]
  const job = await makeJob({ by: 'chief-of-staff', question: QUESTION, screenshot: false })
  const out = await handlerWith(fixtureSearch(results)).handle(job, db)
  console.log(`\n--- body ---\n${out.body}\n--- sources ---\n${(out.sources ?? []).join('\n')}\n`)

  check(
    'the search was asked for the subject, not the whole sentence, at most three times',
    searchedFor.length >= 1 &&
      searchedFor.length <= 3 &&
      searchedFor.every(
        (q) => q.startsWith('UK home battery storage solar') && !/Research|Cite/i.test(q),
      ),
    JSON.stringify(searchedFor),
  )
  const kept = await docsOf(job.jobId)
  check(
    'the two battery pages are kept as the project documents, and no GOV.UK page is',
    kept.includes(BATTERY) && kept.includes(WORTH) && !govukKept(kept),
    JSON.stringify(kept),
  )
  check(
    'the three plainly unrelated GOV.UK results were never opened',
    !fetched.some((f) => f.includes(VISA) || f.includes(CREDIT) || f.includes(ACCESS)),
    fetched.join(', '),
  )
  const ledger = (
    await db.execute(
      `select verb, url, ok, detail, found_via from public.browser_actions where job_id = ${lit(job.jobId)}::uuid`,
    )
  ).rows as { verb: string; url: string; ok: boolean; detail: string | null; found_via: unknown }[]
  const statsRead = ledger.find((l) => l.verb === 'read' && l.url === STATS)
  check(
    'the one opened on its snippet is on the ledger as read, "not about" the subject, "so not kept"',
    statsRead !== undefined &&
      /not about home battery storage.*so not kept/.test(statsRead.detail ?? ''),
    JSON.stringify(statsRead),
  )
  check(
    'the reply counts what was dropped: one page opened and not kept, three results not opened',
    /1 page I opened was not about home battery storage for solar and was not kept\./.test(
      out.body,
    ) && /3 search results were plainly about something else and were not opened\./.test(out.body),
  )
  check('the reply cites no GOV.UK page', !govukCited(out.body))
  check(
    'its sources carry browser:<id> for the two kept pages only',
    (out.sources ?? []).filter((s) => s.startsWith('browser:')).length === 2,
    JSON.stringify(out.sources),
  )
  check(
    'the model was shown the kept pages only',
    shown.length === 1 &&
      (shown[0] ?? '').includes('£4,500') &&
      !/visa|Universal Credit|battery recycling|Accessibility/.test(shown[0] ?? ''),
  )
  check(
    'the answer keeps the sentences that rest on a kept page, with the figure its page holds',
    out.body.includes('£4,500 to £6,000') && out.body.includes('Tesla Powerwall 3'),
  )
  check(
    'a figure the cited page does not hold, an uncited sentence and a page never read are removed, and counted',
    !figureNotOnPage(out.body) &&
      !out.body.includes('very popular') &&
      !out.body.includes('[9]') &&
      /\(3 sentences I drafted were left out because/.test(out.body),
  )
  check(
    'a model drafted it, so the output says inference and names the model',
    out.path === 'inference' && out.model === 'fixture/model',
    `${String(out.path)} ${String(out.model)}`,
  )
  const opens = ledger.filter((l) => l.verb === 'open' && J(l.found_via).how === 'search')
  check(
    'each search is on the ledger with the provider that answered and the query it was asked',
    opens.length === searchedFor.length &&
      opens.every(
        (l) =>
          J(l.found_via).provider === 'fixture-search' &&
          String(J(l.found_via).query).startsWith('UK home battery storage solar'),
      ),
    JSON.stringify(opens.map((l) => l.found_via)),
  )

  // ===== 2. nothing relevant: keep nothing, cite nothing, say so ====================================================
  fetched.length = 0
  searchedFor.length = 0
  shown.length = 0
  const empty = await makeJob({ question: QUESTION, screenshot: false })
  const none = await handlerWith(fixtureSearch(GOVUK_FOUR)).handle(empty, db)
  console.log(`\n--- body (nothing relevant) ---\n${none.body}\n`)
  check(
    'with only the four GOV.UK pages it keeps nothing',
    (await docsOf(empty.jobId)).length === 0,
  )
  check(
    'and says it has nothing to report because nothing was about the subject',
    /have nothing to report: nothing I found was about home battery storage for solar\./.test(
      none.body,
    ) && /kept nothing/.test(none.body),
  )
  check(
    'and cites nothing, asks no model, and claims no page',
    !(none.sources ?? []).some((s) => s.startsWith('browser:')) &&
      shown.length === 0 &&
      !govukCited(none.body),
  )

  // ===== 3. the status the page reads ================================================================================
  const status = async (office = OP): Promise<Record<string, unknown>> =>
    J((await one(`select app.hq_web_search(${lit(office)}::uuid) s`)).s)
  const before = await status()
  check(
    'the status reports the last provider that answered, with no query in it',
    J(before.last).provider === 'fixture-search' &&
      J(before.last).ok === true &&
      !JSON.stringify(before).includes('battery'),
    JSON.stringify(before),
  )
  check(
    'with no key saved: key_saved false, the operator may save one, and the order starts at DuckDuckGo',
    before.key_saved === false &&
      before.may_save === true &&
      JSON.stringify(before.order) === JSON.stringify(['duckduckgo-html', 'wikipedia']),
    JSON.stringify(before),
  )
  check('another office may not save it', (await status(OTHER)).may_save === false)
  check('the worker reads no key yet', (await tavilyKey(db)) === null)
  const chainBefore = (await searchProviderFor(db, QUESTION)) as ChainSearch
  check(
    'so the chain is DuckDuckGo then Wikipedia, and GOV.UK is not asked about batteries',
    JSON.stringify(chainBefore.order) === JSON.stringify(['duckduckgo-html', 'wikipedia']),
    JSON.stringify(chainBefore.order),
  )

  // ===== 4. the key: refusals, then a right one ======================================================================
  const save = async (
    office: string,
    token: string,
    by: string,
  ): Promise<Record<string, unknown>> =>
    J(
      (await one(`select app.hq_set_search_key(${lit(office)}::uuid, ${lit(token)}, ${lit(by)}) r`))
        .r,
    )
  const blank = await save(OP, '   ', ACTOR)
  // A fabricated OpenAI-shaped value, refused as another service's. secret-scan:allow-shape
  const openai = await save(OP, 'sk-abcdefghijklmnopqrstuvwxyz012345', ACTOR)
  const shapeless = await save(OP, 'tvly-short', ACTOR)
  const stranger = await save(
    OTHER,
    'tvly-abcdefghijklmnop0123456789',
    String((await one(`select app.office_actor(${lit(OTHER)}::uuid) a`)).a),
  )
  check('an empty box is refused', blank.reason === 'empty', JSON.stringify(blank))
  check(
    "another service's key is refused as the wrong shape, saying what a Tavily key looks like",
    openai.reason === 'wrong_shape' && /starts with tvly-/.test(String(openai.error)),
    JSON.stringify(openai),
  )
  check(
    "a key too short to be Tavily's is refused",
    shapeless.reason === 'wrong_shape',
    JSON.stringify(shapeless),
  )
  // The replica holds one person's office (the operator's); any other office is refused before the operator rule is
  // reached, by the authority check, and the gateway's OPERATOR_ONLY refuses it before either (tests/gateway).
  check(
    'another office is refused and stores nothing',
    typeof stranger.error === 'string' && stranger.stored === undefined,
    JSON.stringify(stranger),
  )
  check('and none of those saved anything', (await tavilyKey(db)) === null)
  const KEY = 'tvly-proofKey0123456789abcdefABCDEF'
  const saved = await save(OP, `  ${KEY}${String.fromCharCode(0x200b)}\n`, ACTOR)
  check(
    'a right one is stored, and the answer carries no key',
    saved.stored === true && saved.service === 'tavily' && !JSON.stringify(saved).includes('tvly-'),
    JSON.stringify(saved),
  )
  check(
    'the worker reads it back cleaned of whitespace and the zero-width space',
    (await tavilyKey(db)) === KEY,
  )
  const after = await status()
  const leaks = (s: Record<string, unknown>): boolean => JSON.stringify(s).includes('tvly-')
  check(
    'the status says a key is saved and Tavily is first, and never carries the key',
    after.key_saved === true &&
      JSON.stringify(after.order) === JSON.stringify(['tavily', 'duckduckgo-html', 'wikipedia']) &&
      !leaks(after),
    JSON.stringify(after),
  )
  const chainAfter = (await searchProviderFor(db, QUESTION)) as ChainSearch
  const chainGov = (await searchProviderFor(
    db,
    'What are the rules on council tax discounts for a single person?',
  )) as ChainSearch
  check(
    'the chain now starts at Tavily, and GOV.UK is asked only for a UK-government question',
    JSON.stringify(chainAfter.order) ===
      JSON.stringify(['tavily', 'duckduckgo-html', 'wikipedia']) &&
      JSON.stringify(chainGov.order) ===
        JSON.stringify(['tavily', 'duckduckgo-html', 'wikipedia', 'gov.uk']),
    `${JSON.stringify(chainAfter.order)} ${JSON.stringify(chainGov.order)}`,
  )
  check(
    'search.tavily_api_key is classified infra',
    (await one(`select app.credential_class('search.tavily_api_key') c`)).c === 'infra',
  )
  const priv = await one(`select
      has_function_privilege('authenticated', 'public.hq_set_search_key(uuid,text,text)', 'execute') a,
      has_function_privilege('anon', 'public.hq_web_search(uuid)', 'execute') b,
      has_function_privilege('service_role', 'public.hq_set_search_key(uuid,text,text)', 'execute') c,
      has_function_privilege('service_role', 'public.hq_web_search(uuid)', 'execute') d`)
  check(
    'only service_role may call the public doors',
    priv.a === false && priv.b === false && priv.c === true && priv.d === true,
    JSON.stringify(priv),
  )

  // ===== CONTROLS: each detector goes red on a planted defect ======================================================
  await db.execute('savepoint control')
  // The defect: one of the run's documents is the visa page.
  await db.execute(
    `update public.documents set external_ref = ${lit(VISA)}
      where document_id = (select document_id from public.documents
                            where produced_by_job = ${lit(job.jobId)}::uuid order by created_at limit 1)`,
  )
  const planted = await docsOf(job.jobId)
  await db.execute('rollback to savepoint control')
  check(
    'CONTROL: a GOV.UK page kept by the run is caught by the kept-pages detector',
    govukKept(planted),
    JSON.stringify(planted),
  )
  check(
    'CONTROL: a reply citing the visa page is caught',
    govukCited(`[3] Check if you need a UK visa - ${VISA}`),
  )
  check(
    'CONTROL: a reply keeping the 7-year figure is caught',
    figureNotOnPage('The payback period for battery storage is about 7 years [1].'),
  )
  check('CONTROL: a status that carried the key is caught', leaks({ ...after, key: KEY }))
  check('and the planted document is gone after the rollback', !govukKept(await docsOf(job.jobId)))
} finally {
  await db.execute('rollback')
  await db.end()
}
console.log(
  `\nweb-research-quality-1211: ${String(passed)}/${String(passed + failed)} passed (rolled back)`,
)
process.exitCode = failed === 0 ? 0 : 1
