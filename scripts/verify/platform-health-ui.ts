/*
 * PLATFORM HEALTH, DRIVEN IN A REAL BROWSER WITH A STUBBED OFFICE (ADR-0102, migration 1188).
 *   npx tsx scripts/verify/platform-health-ui.ts        (npm run verify:platform-health)
 *
 * Settings > Usage and health > Platform health, with the figures measured live on 11 December 2026 (database 310 MB of
 * 500 MB, Storage 856 MB of 1 GB with the backups bucket at 839 MB, the nightly prune refusing two nights running, 7
 * interrupted runs holding 112 MB, Vercel 1.18 GB of 100 GB) as the gateway would answer them, the Vercel token missing.
 * Rendered at 1440x900 and iPhone 14 (390x844), light and dark, and checked:
 *   - the three groups are drawn, each metric with its level in colour, shape and word, and its bar against the limit;
 *   - storage at 85.6% reads red, the refused prune orange with its sentence, a group with no token says what is missing
 *     and offers the box (type=password), and the Cost card no longer repeats the database and storage rows;
 *   - saving a token sends set_platform_token with the service and the value, empties the box, and measures again (fresh);
 *   - a non-operator is told the platform's health is the operator's and is shown no figure;
 *   - no text under 12px, every button, input and summary at least 44px tall on the phone, no sideways scroll.
 * Screenshots: .out/health-<desktop|phone>-<light|dark>.png
 */
import '../../src/safety/arm.ts'
import { mkdirSync, readFileSync } from 'node:fs'
import { chromium, type Page } from 'playwright'
import { serveStudio } from './serve-studio.ts'

const PORT = 4711
const server = await serveStudio(PORT)
const url = (p: string): string => `http://127.0.0.1:${String(PORT)}${p}`
mkdirSync('.out', { recursive: true })
/*
  The scheme the way a person asks for it, as scripts/verify/studio.ts does: the stored preference with the current
  APPEARANCE_REVISION (the page ignores prefers-color-scheme while its default is an explicit 'dark').
*/
const revision = Number(
  /export const APPEARANCE_REVISION = (\d+)/.exec(
    readFileSync('web/studio/appearance.js', 'utf8'),
  )?.[1] ?? 'NaN',
)
if (!Number.isFinite(revision))
  throw new Error('APPEARANCE_REVISION not found in web/studio/appearance.js')
let pass = 0
let fail = 0
const check = (what: string, ok: boolean, detail = ''): void => {
  if (ok) pass += 1
  else fail += 1
  console.log(
    `${ok ? 'ok   ' : 'FAIL '} ${what}${ok || detail === '' ? '' : `\n        ${detail}`}`,
  )
}

const now = new Date()
const minutesAgo = (m: number): string => new Date(now.getTime() - m * 60_000).toISOString()
const metric = (m: Record<string, unknown>): Record<string, unknown> => ({
  limit: null,
  percent: null,
  fix: null,
  ...m,
})

/** app.platform_health's answer plus the gateway's panels, shaped as on 11 December 2026. */
const PLATFORM = {
  ok: true,
  measured_at: minutesAgo(0),
  thresholds: { orange_percent: 70, red_percent: 85 },
  limits: { orange_percent: 70, red_percent: 85, api_cache_minutes: 10 },
  tokens: { supabase: true, vercel: false },
  metrics: [
    metric({
      key: 'database',
      group: 'supabase',
      name: 'Database size',
      used: 310_000_000,
      limit: 500_000_000,
      unit: 'bytes',
      percent: 62,
      level: 'green',
      says: 'Comfortably inside the free tier.',
    }),
    metric({
      key: 'storage',
      group: 'supabase',
      name: 'File storage',
      used: 856_000_000,
      limit: 1_000_000_000,
      unit: 'bytes',
      percent: 85.6,
      level: 'red',
      says: 'Files are at 85.6% of the free tier; backups holds the most (839 MB).',
      fix: 'Old and interrupted backups are what fills it: see Backups below. Above 1 GB the project stops being free.',
      buckets: [
        { bucket: 'backups', bytes: 839_000_000, objects: 1210 },
        { bucket: 'documents', bytes: 14_200_000, objects: 88 },
        { bucket: 'backgrounds', bytes: 2_800_000, objects: 6 },
      ],
    }),
    metric({
      key: 'connections',
      group: 'supabase',
      name: 'Database connections',
      used: 15,
      limit: 60,
      unit: 'count',
      percent: 25,
      level: 'green',
      says: 'Plenty of room for more connections.',
    }),
    metric({
      key: 'cache_hit',
      group: 'supabase',
      name: 'Cache hit rate',
      used: 99.7,
      limit: 100,
      unit: 'percent',
      percent: 99.7,
      level: 'green',
      says: 'Almost every read is served from memory.',
    }),
    metric({
      key: 'cron',
      group: 'supabase',
      name: 'Scheduled jobs',
      used: 0,
      unit: 'count',
      level: 'green',
      says: '5 scheduled jobs, no failures in the last 24 hours.',
    }),
    metric({
      key: 'heartbeat',
      group: 'supabase',
      name: 'Worker heartbeat',
      used: 0.6,
      unit: 'minutes',
      level: 'green',
      says: 'The worker was woken 1 minute ago.',
    }),
    metric({
      key: 'backups',
      group: 'backups',
      name: 'Nightly backup',
      used: 9,
      unit: 'count',
      level: 'green',
      says: '9 finished backups kept; the newest is 7.2 hours old.',
    }),
    metric({
      key: 'interrupted',
      group: 'backups',
      name: 'Interrupted backups',
      used: 7,
      unit: 'count',
      level: 'orange',
      bytes: 112_000_000,
      says: '7 backups stopped halfway and hold 112 MB that restore nothing.',
      fix: 'They are safe to remove: the attended prune with --interrupted deletes only folders with no manifest.',
    }),
    metric({
      key: 'prune',
      group: 'backups',
      name: 'Nightly prune',
      used: null,
      unit: null,
      level: 'orange',
      outcome: 'refused',
      refused_in_a_row: 2,
      says: 'The nightly prune refused 2 nights running: the plan names 6 runs to delete, more than the 3 a night it may delete on its own.',
      fix: 'Nothing old is being deleted, so backups keep filling Storage. Run the attended prune once to catch up; the nightly one then keeps up.',
    }),
  ],
  largest_tables: [
    { table: 'public.job_state_transitions', bytes: 61_000_000 },
    { table: 'public.documents', bytes: 48_000_000 },
    { table: 'public.activity_events', bytes: 33_000_000 },
    { table: 'public.jobs', bytes: 21_000_000 },
    { table: 'public.outputs', bytes: 17_000_000 },
  ],
  panels: [
    {
      source: 'supabase',
      state: 'ok',
      detail: 'From the Supabase Management API.',
      measured_at: minutesAgo(4),
      metrics: [
        metric({
          key: 'services',
          group: 'supabase',
          name: 'Supabase services',
          used: 6,
          limit: 6,
          unit: 'count',
          level: 'green',
          says: 'All 6 services are healthy.',
        }),
        metric({
          key: 'disk',
          group: 'supabase',
          name: 'Database disk',
          used: 666_000_000,
          limit: 2_000_000_000,
          unit: 'bytes',
          percent: 33.3,
          level: 'green',
          says: 'Plenty of room on the database disk.',
        }),
        metric({
          key: 'api_requests',
          group: 'supabase',
          name: 'Requests, last 7 days',
          used: 22_200,
          unit: 'count',
          level: 'green',
          says: '14.7k data, 1.7k sign-in, 5.8k file and 0 realtime requests. The free tier does not limit these.',
        }),
        metric({
          key: 'advisors',
          group: 'supabase',
          name: 'Supabase advisors',
          used: 20,
          unit: 'count',
          level: 'orange',
          says: '20 security warnings (function search path mutable, extension in public, auth leaked password protection) and 164 performance notes.',
          fix: "Open the project's Security Advisor in the Supabase dashboard; each warning links to its one-line fix.",
        }),
      ],
    },
    {
      source: 'vercel',
      state: 'missing',
      measured_at: null,
      metrics: [],
      detail:
        'No Vercel token is saved, so bandwidth, requests, function calls and builds cannot be read. Make one at vercel.com/account/settings/tokens and save it below.',
    },
  ],
}

/** The Vercel group once a token is held, for the second desktop capture. */
const WITH_VERCEL = {
  ...PLATFORM,
  tokens: { supabase: true, vercel: true },
  panels: [
    PLATFORM.panels[0],
    {
      source: 'vercel',
      state: 'ok',
      detail: 'From Vercel, the last 30 days.',
      measured_at: minutesAgo(2),
      metrics: [
        metric({
          key: 'vercel_transfer',
          group: 'vercel',
          name: 'Data transfer, 30 days',
          used: 1_180_000_000,
          limit: 100_000_000_000,
          unit: 'bytes',
          percent: 1.2,
          level: 'green',
          says: 'Comfortably inside the Hobby allowance.',
        }),
        metric({
          key: 'vercel_requests',
          group: 'vercel',
          name: 'Edge requests, 30 days',
          used: 133_000,
          limit: 1_000_000,
          unit: 'count',
          percent: 13.3,
          level: 'green',
          says: 'Comfortably inside the Hobby allowance.',
        }),
        metric({
          key: 'vercel_invocations',
          group: 'vercel',
          name: 'Function calls, 30 days',
          used: 3818,
          limit: 1_000_000,
          unit: 'count',
          percent: 0.4,
          level: 'green',
          says: 'Comfortably inside the Hobby allowance.',
        }),
        metric({
          key: 'vercel_duration',
          group: 'vercel',
          name: 'Function time, 30 days',
          used: 3.9,
          limit: 100,
          unit: 'gb_hours',
          percent: 3.9,
          level: 'green',
          says: 'Comfortably inside the Hobby allowance.',
        }),
        metric({
          key: 'vercel_builds',
          group: 'vercel',
          name: 'Builds, 30 days',
          used: 116,
          unit: 'count',
          level: 'green',
          says: '116 builds, 34 build minutes.',
        }),
      ],
    },
  ],
}

const USAGE = {
  generated_at: now.toISOString(),
  window_days: 30,
  services: [
    {
      key: 'openrouter',
      name: 'Model calls',
      detail: 'OpenRouter, free tier',
      unit: 'usd',
      used: 0,
      limit: null,
      window: 'last 30 days',
      provenance: 'measured',
      note: null,
      month: 0,
    },
    {
      key: 'supabase_db',
      name: 'Database',
      detail: 'Supabase, free tier',
      unit: 'bytes',
      used: 310_000_000,
      limit: 524_288_000,
      window: 'now',
      provenance: 'measured',
      note: null,
    },
    {
      key: 'supabase_storage',
      name: 'File storage',
      detail: 'Supabase, free tier',
      unit: 'bytes',
      used: 856_000_000,
      limit: 1_073_741_824,
      window: 'now',
      provenance: 'measured',
      note: null,
    },
  ],
  top_models: [],
}

interface Scenario {
  operator: boolean
  platform: unknown
}
const posted: { action: string; args: Record<string, unknown> }[] = []
const reads: string[] = []

async function open(page: Page, s: Scenario): Promise<void> {
  await page.route('**/*', async (route) => {
    const u = route.request().url()
    if (!u.includes('hq-api')) return route.continue()
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': '*',
    }
    const send = (body: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        headers,
        body: JSON.stringify(body),
      })
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (route.request().method() === 'POST') {
      const b = JSON.parse(route.request().postData() ?? '{}') as {
        action?: string
        args?: Record<string, unknown>
      }
      posted.push({ action: String(b.action ?? ''), args: b.args ?? {} })
      if (b.action === 'set_platform_token')
        return send({ result: { stored: true, service: b.args?.p_service } })
      return send({ error: 'stub' }, 500)
    }
    const q = new URL(u).searchParams
    const section = q.get('section') ?? ''
    reads.push(`${section}${q.get('fresh') === '1' ? '?fresh' : ''}`)
    if (section === 'studio_settings')
      return send({ data: { behaviours: [], viewer: { operator: s.operator }, connections: [] } })
    if (section === 'usage_overview') return send({ data: USAGE })
    if (section === 'platform_health') {
      return s.operator
        ? send({ data: s.platform })
        : send(
            {
              error: 'operator_required',
              message:
                'That page describes the deployment itself, so only its operator can read it.',
            },
            403,
          )
    }
    return send({ error: 'stub' }, 500)
  })
  // The tab's own address (Settings has one per tab since 0.111.0), as a link from a message would open it.
  await page.goto(url('/settings/models'), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('#settings .stg', { timeout: 10_000 })
  await page.waitForTimeout(1200)
}

const browser = await chromium.launch({ args: ['--lang=en-GB'] })
const thrown: string[] = []

for (const scheme of ['light', 'dark'] as const) {
  for (const [label, w, h, mobile] of [
    ['desktop', 1440, 900, false],
    ['phone', 390, 844, true],
  ] as const) {
    const ctx = await browser.newContext({
      viewport: { width: w, height: h },
      deviceScaleFactor: mobile ? 3 : 1,
      isMobile: mobile,
      hasTouch: mobile,
      colorScheme: scheme,
    })
    await ctx.addInitScript(
      ([v, s]) => {
        localStorage.setItem('hq.token', 'stub-token-for-test')
        localStorage.setItem('studio.appearance', JSON.stringify({ v, scheme: s }))
      },
      [revision, scheme] as const,
    )
    const page = await ctx.newPage()
    page.on('pageerror', (e) => thrown.push(e.message))
    await open(page, { operator: true, platform: PLATFORM })
    const tag = `${label} ${scheme}`
    const painted = await page.evaluate(
      () => getComputedStyle(document.querySelector('#settings') as Element).backgroundColor,
    )
    const dark = await page.evaluate((c) => {
      const n = (c.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number)
      return (n[0] ?? 0) + (n[1] ?? 0) + (n[2] ?? 0) < 384
    }, painted)
    check(
      `${tag}: the page is drawn in the ${scheme} scheme`,
      dark === (scheme === 'dark'),
      painted,
    )
    const sec = page.locator('#platform-health')
    await sec.waitFor({ timeout: 8000 }).catch(() => undefined)
    check(`${tag}: Platform health is drawn in Usage and health`, (await sec.count()) === 1)
    check(
      `${tag}: three groups, Supabase, Backups and Vercel`,
      (await sec
        .locator('.ph-group')
        .evaluateAll((els) => els.map((e) => e.getAttribute('data-group')).join(','))) ===
        'supabase,backups,vercel',
    )
    const storage = sec.locator('[data-metric="storage"]')
    check(
      `${tag}: storage at 85.6% reads red, "Act now", with its number against the limit and a bar`,
      (await storage.getAttribute('data-level')) === 'red' &&
        /Act now/.test(await storage.locator('.st-chip').innerText()) &&
        /856 MB of 1 GB/.test(await storage.locator('.ph-val').innerText()) &&
        (await storage.locator('.ph-bar[role="meter"]').count()) === 1,
      await storage.innerText(),
    )
    const prune = sec.locator('[data-metric="prune"]')
    check(
      `${tag}: the refused prune reads orange with its sentence and what to do`,
      (await prune.getAttribute('data-level')) === 'orange' &&
        /refused 2 nights running/.test(await prune.innerText()) &&
        (await prune.locator('.ph-fix').count()) === 1,
    )
    check(
      `${tag}: Vercel with no token says what is missing and offers a password box`,
      /No Vercel token is saved/.test(await sec.locator('[data-group="vercel"]').innerText()) &&
        (await sec.locator('[data-platform-token="vercel"] input[type="password"]').count()) === 1,
    )
    check(
      `${tag}: the Cost card no longer repeats the database and storage rows`,
      (await page
        .locator('#settings .st-sec', { hasText: 'Spent in the last 30 days' })
        .locator('.st-name', { hasText: /^Database$|^File storage$/ })
        .count()) === 0,
    )
    const small = await sec.evaluate((root) =>
      [...root.querySelectorAll<HTMLElement>('*')]
        .filter(
          (e) =>
            e.childNodes.length > 0 &&
            [...e.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? '').trim() !== ''),
        )
        .filter((e) => Number.parseFloat(getComputedStyle(e).fontSize) < 12)
        .map((e) => `${e.className}:${getComputedStyle(e).fontSize}`),
    )
    check(`${tag}: no text under 12px`, small.length === 0, small.slice(0, 5).join(' '))
    const sideways = await page.evaluate(() => {
      const m = document.querySelector('#settings .stg-main') as HTMLElement | null
      return m === null ? 0 : m.scrollWidth - m.clientWidth
    })
    check(`${tag}: nothing scrolls sideways`, sideways <= 1, `${String(sideways)}px`)
    if (mobile) {
      const short = await sec.evaluate((root) =>
        [...root.querySelectorAll<HTMLElement>('button, input, a.st-btn, summary')]
          .filter(
            (e) => e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().height < 44,
          )
          .map(
            (e) => `${e.tagName}.${e.className}:${Math.round(e.getBoundingClientRect().height)}`,
          ),
      )
      check(`${tag}: every control is at least 44px tall`, short.length === 0, short.join(' '))
    }
    // What a person sees on arriving at the section, then the whole section: Settings scrolls inside its own column, so
    // the window is made as tall as the section for the second capture rather than relying on a full-page capture.
    await page.evaluate(() =>
      document.querySelector('#platform-health')?.scrollIntoView({ block: 'start' }),
    )
    await page.waitForTimeout(200)
    await page.screenshot({ path: `.out/health-${label}-${scheme}.png` })
    const tall = await sec.evaluate((e) => Math.ceil(e.getBoundingClientRect().height) + 260)
    await page.setViewportSize({ width: w, height: Math.max(h, tall) })
    await page.waitForTimeout(250)
    await page.evaluate(() =>
      document.querySelector('#platform-health')?.scrollIntoView({ block: 'start' }),
    )
    await sec.screenshot({ path: `.out/health-${label}-${scheme}-section.png` })
    await ctx.close()
  }
}

// Vercel connected, desktop light: the second capture.
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 2200 } })
  await ctx.addInitScript((v) => {
    localStorage.setItem('hq.token', 'stub-token-for-test')
    localStorage.setItem('studio.appearance', JSON.stringify({ v, scheme: 'light' }))
  }, revision)
  const page = await ctx.newPage()
  page.on('pageerror', (e) => thrown.push(e.message))
  await open(page, { operator: true, platform: WITH_VERCEL })
  const sec = page.locator('#platform-health')
  await sec.waitFor({ timeout: 8000 }).catch(() => undefined)
  check(
    'connected Vercel: five metrics, transfer 1.18 GB of 100 GB, green',
    (await sec.locator('[data-group="vercel"] .ph-m').count()) === 5 &&
      /1\.18 GB of 100 GB/.test(await sec.locator('[data-metric="vercel_transfer"]').innerText()),
  )
  await sec.screenshot({ path: '.out/health-desktop-light-vercel.png' })
  await ctx.close()
}

// Saving a token: the action, the empty box, a fresh read.
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await ctx.addInitScript(() => localStorage.setItem('hq.token', 'stub-token-for-test'))
  const page = await ctx.newPage()
  page.on('pageerror', (e) => thrown.push(e.message))
  posted.length = 0
  reads.length = 0
  await open(page, { operator: true, platform: PLATFORM })
  const form = page.locator('[data-platform-token="vercel"]')
  await form.locator('input').fill('abcdefghijklmnopqrstuvwx')
  await form.locator('button[type="submit"]').click()
  await page.waitForTimeout(900)
  const sent = posted.find((p) => p.action === 'set_platform_token')
  check(
    'saving sends set_platform_token with the service and the value',
    sent?.args.p_service === 'vercel' && sent?.args.p_token === 'abcdefghijklmnopqrstuvwx',
    JSON.stringify(posted),
  )
  check(
    'and the box is empty afterwards',
    (await page
      .locator('[data-platform-token="vercel"] input')
      .evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value).join(''))) === '',
  )
  check(
    'and the platform is measured again, fresh',
    reads.includes('platform_health?fresh'),
    reads.join(' '),
  )
  await ctx.close()
}

// Not the operator: told so, shown nothing, and the page does not ask.
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await ctx.addInitScript(() => localStorage.setItem('hq.token', 'stub-token-for-test'))
  const page = await ctx.newPage()
  reads.length = 0
  await open(page, { operator: false, platform: PLATFORM })
  const body = await page.locator('#settings').innerText()
  check(
    'a person who is not the operator is told whose it is, and shown no figure',
    /only whoever runs it sees it here/.test(body) && (await page.locator('.ph-m').count()) === 0,
  )
  check(
    'and the page did not ask for it',
    !reads.some((r) => r.startsWith('platform_health')),
    reads.join(' '),
  )
  await ctx.close()
}

check('no script error on any page', thrown.length === 0, thrown.slice(0, 3).join(' | '))
await browser.close()
server.close()
console.log(`\n${String(pass)}/${String(pass + fail)} passed`)
process.exit(fail === 0 ? 0 : 1)
