/**
 * Settings > Services > Web search (ADR-0107, migration 1193), driven in a REAL browser: the tile and its card in each
 * stage, at 1440 and on an iPhone 14 (390 x 844), light and dark.
 *
 *   unset SUPABASE_ACCESS_TOKEN SUPABASE_PROJECT_REF SUPABASE_SERVICE_ROLE_KEY SUPABASE_DB_URL
 *   npx tsx scripts/verify/websearch-ui.ts
 *
 * The gateway is STUBBED and nothing leaves the machine (every request that is not to the local static server is aborted).
 * The question here is what the page DRAWS for a reading; the reading itself is proved against the replica by
 * scripts/isolated/web-research-quality-1211.ts. Screenshots: .out/websearch-<stage>-<1440|390>[-dark].png. Open them.
 *
 * Asserted: each stage's words and controls; the three steps with app.tavily.com and tvly-; the key box is a password
 * field, sends set_search_key with the value, and is empty after a refused save, which says why; a person who does not
 * run this Team HQ gets no box; type of at least 12px, targets of at least 44px and inputs of at least 16px on the phone,
 * and nothing wider than the phone.
 */
import '../../src/safety/arm.ts'
import { readFileSync } from 'node:fs'
import { chromium, type Page } from 'playwright'
import { serveStudio } from './serve-studio.ts'

const REVISION = Number(
  /export const APPEARANCE_REVISION = (\d+)/.exec(
    readFileSync('web/studio/appearance.js', 'utf8'),
  )?.[1] ?? NaN,
)
if (Number.isNaN(REVISION))
  throw new Error('APPEARANCE_REVISION not found in web/studio/appearance.js')
const EMPTY_STUDIO = { projects: [], crew: [], appearance: null, avatar_base: '' }

const PORT = 47000 + Math.floor(Math.random() * 2000)
const server = await serveStudio(PORT)
const origin = `http://127.0.0.1:${String(PORT)}`
let pass = 0
let fail = 0
const check = (what: string, ok: boolean, detail = ''): void => {
  if (ok) pass += 1
  else fail += 1
  console.log(
    `${ok ? 'ok   ' : 'FAIL '} ${what}${ok || detail === '' ? '' : `\n        ${detail}`}`,
  )
}
const HOURS = (n: number): string => new Date(Date.now() - n * 3_600_000).toISOString()

const STAGES = {
  missing: {
    key_saved: false,
    may_save: true,
    order: ['duckduckgo-html', 'wikipedia'],
    last: {
      provider: 'wikipedia',
      at: HOURS(3),
      ok: true,
      detail:
        '4 result(s); Tavily is not set up (no key saved in Settings, Services, Web search); DuckDuckGo was unavailable (it answered http 202 twice); these results are from Wikipedia only',
    },
  },
  saved: {
    key_saved: true,
    may_save: true,
    order: ['tavily', 'duckduckgo-html', 'wikipedia'],
    last: { provider: 'tavily', at: HOURS(0.5), ok: true, detail: '8 result(s)' },
  },
  failing: {
    key_saved: true,
    may_save: true,
    order: ['tavily', 'duckduckgo-html', 'wikipedia'],
    last: {
      provider: 'tavily',
      at: HOURS(1),
      ok: false,
      detail:
        'web search is unavailable right now: Tavily was unavailable (Tavily refused the key (http 401)); DuckDuckGo was unavailable (it answered http 202 twice); Wikipedia found nothing for this',
    },
  },
  someone: {
    key_saved: false,
    may_save: false,
    order: ['duckduckgo-html', 'wikipedia'],
    last: null,
  },
} as const

const browser = await chromium.launch({ args: ['--lang=en-GB'] })
const thrown: string[] = []
const SIZES = [
  { id: '1440', viewport: { width: 1440, height: 900 }, phone: false },
  { id: '390', viewport: { width: 390, height: 844 }, phone: true },
] as const

const open = async (
  size: (typeof SIZES)[number],
  scheme: 'light' | 'dark',
  sections: Record<string, unknown>,
  act: Record<string, unknown> = {},
): Promise<{ page: Page; posted: () => Promise<unknown[]>; close: () => Promise<void> }> => {
  const ctx = await browser.newContext({
    viewport: size.viewport,
    hasTouch: size.phone,
    isMobile: size.phone,
    deviceScaleFactor: size.phone ? 3 : 1,
    colorScheme: scheme,
    locale: 'en-GB',
  })
  await ctx.route('**/*', (route) =>
    route.request().url().startsWith(origin) ? route.continue() : route.abort(),
  )
  await ctx.addInitScript(`(() => {
    try {
      localStorage.setItem('hq.token', 'stub-token-not-a-secret')
      localStorage.setItem('hq.session', JSON.stringify({ access_token: 'stub-session-not-a-secret', refresh_token: 'stub', expires_at: Date.now() + 3600000 }))
      localStorage.setItem('studio.appearance', ${JSON.stringify(JSON.stringify({ v: REVISION, scheme }))})
    } catch {}
    const sections = ${JSON.stringify({ studio: EMPTY_STUDIO, projects: [], ...sections })}
    const acts = ${JSON.stringify(act)}
    window.__posted = []
    const real = window.fetch.bind(window)
    const answer = (v) => Promise.resolve(new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } }))
    window.fetch = (input, init) => {
      const url = String(typeof input === 'string' ? input : input.url)
      const m = /[?&]section=([a-z_]+)/.exec(url)
      if (m && Object.prototype.hasOwnProperty.call(sections, m[1])) return answer({ data: sections[m[1]] })
      if (init && init.method === 'POST' && typeof init.body === 'string' && init.body.includes('"action"')) {
        const b = JSON.parse(init.body)
        window.__posted.push(b)
        if (Object.prototype.hasOwnProperty.call(acts, b.action)) return answer({ result: acts[b.action] })
      }
      if (!url.startsWith(location.origin)) return Promise.reject(new TypeError('Failed to fetch'))
      return real(input, init)
    }
  })()`)
  ctx.setDefaultTimeout(4000)
  const page = await ctx.newPage()
  page.on('pageerror', (e) => thrown.push(`${size.id}: ${e.message.slice(0, 160)}`))
  await page.goto(`${origin}/settings/connections`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(800)
  return {
    close: () => ctx.close(),
    page,
    posted: async () => (await page.evaluate('window.__posted')) as unknown[],
  }
}

const floors = async (page: Page, label: string, scope: string, phone: boolean) => {
  const r = (await page.evaluate(
    `(() => {
      const els = [...document.querySelectorAll(${JSON.stringify(scope)})].flatMap((s) => [s, ...s.querySelectorAll('*')])
      const small = [], tiny = [], inputs = []
      for (const el of els) {
        const cs = getComputedStyle(el)
        const box = el.getBoundingClientRect()
        if (box.width === 0 || box.height === 0 || cs.visibility === 'hidden') continue
        const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() !== '')
        if (hasText && parseFloat(cs.fontSize) < 12) small.push(el.className + ' ' + cs.fontSize)
        if (el.matches('button, a[href], summary, input:not([type=hidden])') && box.height < 44) tiny.push((el.className || el.tagName) + ' ' + Math.round(box.height))
        if (el.matches('input, select, textarea') && parseFloat(cs.fontSize) < 16) inputs.push(el.className + ' ' + cs.fontSize)
      }
      const d = document.documentElement
      return { n: els.length, small, tiny, inputs, over: d.scrollWidth - d.clientWidth }
    })()`,
  )) as { n: number; small: string[]; tiny: string[]; inputs: string[]; over: number }
  check(`${label}: something was measured`, r.n > 0, scope)
  check(`${label}: no type under 12px`, r.small.length === 0, r.small.slice(0, 4).join(' | '))
  if (phone) {
    check(
      `${label}: every control is at least 44px tall`,
      r.tiny.length === 0,
      r.tiny.slice(0, 4).join(' | '),
    )
    check(
      `${label}: inputs are at least 16px (no zoom on focus)`,
      r.inputs.length === 0,
      r.inputs.slice(0, 4).join(' | '),
    )
    check(`${label}: nothing pushes the phone sideways`, r.over <= 1, `${String(r.over)}px`)
  }
}

const settingsBase = (operator: boolean) => ({
  studio_settings: {
    behaviours: [],
    team: [],
    spare_bots: [],
    services: [],
    channels: [],
    viewer: { operator },
  },
  studio_connections: { connections: [], viewer: { operator } },
})

const CARD = '.st-sec:has([data-search-status])'
const toCard = async (page: Page): Promise<boolean> => {
  for (let i = 0; i < 20; i += 1) {
    await page.waitForTimeout(250)
    if ((await page.locator('[data-tile="websearch"]').count()) > 0) break
  }
  const tile = page.locator('[data-tile="websearch"]').first()
  if ((await tile.count()) === 0) return false
  await tile.locator('[data-svc-open="websearch"]').first().click({ force: true })
  for (let i = 0; i < 20; i += 1) {
    await page.waitForTimeout(250)
    if ((await page.locator(CARD).count()) > 0) return true
  }
  return false
}

for (const size of SIZES) {
  for (const scheme of ['light', 'dark'] as const) {
    const sfx = `${size.id}${scheme === 'dark' ? '-dark' : ''}`
    for (const [stage, d] of Object.entries(STAGES)) {
      if (scheme === 'dark' && (stage === 'failing' || stage === 'someone')) continue
      const operator = stage !== 'someone'
      const { page, posted, close } = await open(
        size,
        scheme,
        { ...settingsBase(operator), web_search: d },
        {
          set_search_key: {
            error:
              'That is not a Tavily API key. It starts with tvly- and is on app.tavily.com, under API Keys.',
            reason: 'wrong_shape',
          },
        },
      )
      const tileText = (
        await page
          .locator('[data-tile="websearch"]')
          .innerText()
          .catch(() => '')
      ).replace(/\s+/g, ' ')
      const wantWord = {
        missing: /No key saved/,
        saved: /Key saved/,
        failing: /Last search failed/,
        someone: /No key saved/,
      }[stage] as RegExp
      check(`${sfx} ${stage}: the tile says ${wantWord.source}`, wantWord.test(tileText), tileText)
      const ok = await toCard(page)
      check(`${sfx} ${stage}: the Web search card opens from its tile`, ok)
      if (ok) {
        const card = page.locator(CARD).first()
        const text = (await card.innerText()).replace(/\s+/g, ' ')
        if (stage === 'missing') {
          check(
            `${sfx} missing: the three steps name app.tavily.com, API Keys and tvly-, and the order without a key`,
            /Sign up free at app\.tavily\.com/.test(text) &&
              /API Keys/.test(text) &&
              /tvly-/.test(text) &&
              /DuckDuckGo first, then Wikipedia/.test(text),
            text.slice(0, 300),
          )
          check(
            `${sfx} missing: the last search says Wikipedia answered`,
            /answered by Wikipedia/.test(text),
            text.slice(0, 300),
          )
          check(
            `${sfx} missing: the key box is a password field`,
            (await card.locator('[data-search-key-value]').getAttribute('type')) === 'password',
          )
          check(
            `${sfx} missing: Open Tavily goes to app.tavily.com in a new tab`,
            (await card.locator('a[href="https://app.tavily.com"][target="_blank"]').count()) === 1,
          )
          if (scheme === 'light') {
            await card.locator('[data-search-key-value]').fill('sk-not-a-tavily-key-000000000000')
            await card.locator('[data-search-key] button[type="submit"]').click()
            await page.waitForTimeout(500)
            const said = (
              await card
                .locator('[data-search-key] [data-said]')
                .innerText()
                .catch(() => '')
            ).trim()
            check(`${sfx} missing: a refused save says why`, /starts with tvly-/.test(said), said)
            check(
              `${sfx} missing: and the key box is emptied`,
              (await card.locator('[data-search-key-value]').inputValue()) === '',
            )
            const sent = (await posted()).find(
              (p) => (p as { action?: string }).action === 'set_search_key',
            ) as
              | { action: string; args?: Record<string, unknown>; params?: Record<string, unknown> }
              | undefined
            check(
              `${sfx} missing: the save sends set_search_key with the value`,
              sent !== undefined &&
                JSON.stringify(sent).includes('sk-not-a-tavily-key-000000000000'),
              JSON.stringify(sent ?? {}).slice(0, 200),
            )
          }
        }
        if (stage === 'saved') {
          check(
            `${sfx} saved: says saved, Tavily first, and the last search answered by Tavily`,
            /Tavily key saved/.test(text) &&
              /Tavily first, then DuckDuckGo, then Wikipedia/.test(text) &&
              /answered by Tavily/.test(text),
            text.slice(0, 300),
          )
          check(
            `${sfx} saved: no open key box; a Replace behind a disclosure`,
            (await card.locator('details.ph-replace [data-search-key]').count()) === 1 &&
              !(await card.locator('[data-search-key-value]').isVisible()),
          )
        }
        if (stage === 'failing') {
          check(
            `${sfx} failing: says it failed, with the reason`,
            /it did not work/.test(text) && /refused the key \(http 401\)/.test(text),
            text.slice(0, 300),
          )
        }
        if (stage === 'someone') {
          check(
            `${sfx} someone: no key box for a person who does not run this Team HQ`,
            (await card.locator('[data-search-key]').count()) === 0 &&
              /Whoever runs this Team HQ saves the search key/.test(text),
            text.slice(0, 300),
          )
        }
        await floors(page, `${sfx} ${stage}`, `[data-tile="websearch"], ${CARD}`, size.phone)
        // The dialog from its top (its title, the status), then on the phone the key form as well.
        await page.evaluate(`document.querySelector('[data-svc-dialog]')?.scrollTo(0, 0)`)
        await page.waitForTimeout(150)
        await page.screenshot({ path: `.out/websearch-${stage}-${sfx}.png`, fullPage: false })
        if (size.phone && stage === 'missing') {
          await card.locator('[data-search-key]').scrollIntoViewIfNeeded()
          await page.waitForTimeout(150)
          await page.screenshot({
            path: `.out/websearch-${stage}-form-${sfx}.png`,
            fullPage: false,
          })
        }
      }
      await close()
    }
  }
}
await browser.close()
server.close()
check('no page error was thrown', thrown.length === 0, thrown.join(' | '))
console.log(`\n${String(pass)} passed, ${String(fail)} failed`)
process.exitCode = fail === 0 ? 0 : 1
