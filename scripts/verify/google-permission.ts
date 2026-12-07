/**
 * The Google card offers a permission the office now asks for (#510, migration 1144), in a real browser against a fake
 * gateway. LOCAL ONLY: nothing here reaches production, holds a credential or needs a flag.
 *
 *   npx tsx scripts/verify/google-permission.ts
 *
 * A healthy Google sign-in made before the office asked for drive.file keeps working without it. Settings used to show
 * only "Disconnect Google" for a healthy sign-in, so the owner had no way to give the new permission short of
 * disconnecting. Asserted at desktop (1440x900) and phone (390x844):
 *   1. with `missing` = [drive.file], the card says what is missing in words (no Google address), and offers
 *      Allow in Google beside Disconnect Google, on one line, on screen, 44px tall on a phone; the sentence is shown
 *      whole (not clamped);
 *   2. pressing it asks the gateway to start the Google consent (google_connect_start) and opens Google's start
 *      address in a new tab, with no service named, so the consent is the whole set the office uses;
 *   3. CONTROL: the same healthy sign-in with nothing missing shows Disconnect Google alone and no sentence;
 *   4. no horizontal overflow on the page, and nothing thrown.
 * Screenshots: .out/google-permission-<device>.png
 */
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join } from 'node:path'
import { chromium } from 'playwright'

const FILE = 'https://www.googleapis.com/auth/drive.file'
const ALLOW = 'Allow in Google'
const GRANTED =
  'connected; scopes: https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.readonly'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
}
const server = createServer(async (rq, rs) => {
  let f = join('web/studio', decodeURIComponent((rq.url ?? '/').split('?')[0] ?? '/'))
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html')
  if (!existsSync(f) && extname(f) === '') f = join('web/studio', 'index.html')
  if (!existsSync(f)) {
    rs.writeHead(404)
    rs.end('not here')
    return
  }
  rs.writeHead(200, { 'content-type': TYPES[extname(f)] ?? 'application/octet-stream' })
  rs.end(await readFile(f))
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`

mkdirSync('.out', { recursive: true })
const browser = await chromium.launch()
const problems: string[] = []
const check = (ok: boolean, what: string, detail = ''): void => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}${detail === '' ? '' : ` - ${detail}`}`)
  if (!ok) problems.push(what)
}

type Seen = { posts: string[]; opened: string[]; errors: string[] }

async function settings(
  device: { name: string; width: number; height: number },
  missing: string[],
): Promise<{ page: import('playwright').Page; seen: Seen }> {
  const ctx = await browser.newContext({
    viewport: { width: device.width, height: device.height },
    hasTouch: device.width < 600,
  })
  const seen: Seen = { posts: [], opened: [], errors: [] }
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': '*',
  }
  await ctx.route('http://office.test/**', async (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    if (req.method() === 'POST') {
      const action = (JSON.parse(req.postData() ?? '{}') as { action?: string }).action ?? 'unknown'
      seen.posts.push(action)
      return route.fulfill({
        status: 200,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify(
          action === 'whoami'
            ? { ok: true, email: 'person@example.test' }
            : { result: { ok: true, state: 'proof-state' } },
        ),
      })
    }
    // The Google start address is the gateway's sibling (backend.js GOOGLE_START), so it lands on this fake host.
    if (new URL(req.url()).pathname.includes('/google-oauth/')) {
      seen.opened.push(req.url())
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<p>Google</p>' })
    }
    const section = new URL(req.url()).searchParams.get('section') ?? ''
    const viewer = { operator: true }
    const data =
      section === 'studio'
        ? { projects: [] }
        : section === 'google_connection'
          ? { state: 'ok', detail: GRANTED, checked_at: new Date().toISOString(), missing }
          : section === 'studio_connections'
            ? { connections: [], viewer }
            : section === 'studio_settings'
              ? { behaviours: [], team: [], spare_bots: [], viewer }
              : {}
    return route.fulfill({
      status: 200,
      headers: { ...cors, 'content-type': 'application/json' },
      body: JSON.stringify({ data }),
    })
  })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => seen.errors.push(String(e.message)))
  await page.addInitScript(`
    window.HQ_API = 'http://office.test/hq-api'
    try {
      localStorage.setItem('hq.session', JSON.stringify({
        access_token: 'local-test-session',
        refresh_token: 'local-test-refresh',
        expires_at: Date.now() + 365 * 86400000,
      }))
    } catch (e) {}
  `)
  await page.goto(`${origin}/settings/google`)
  await page
    .getByRole('button', { name: 'Disconnect Google' })
    .first()
    .waitFor({ state: 'visible', timeout: 20_000 })
    .catch(() => undefined)
  return { page, seen }
}

const box = async (page: import('playwright').Page, name: string) => {
  const b = page.getByRole('button', { name }).first()
  if ((await b.count()) === 0 || !(await b.isVisible())) return null
  return b.boundingBox()
}

for (const device of [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
]) {
  console.log(`\n${device.name}: a healthy sign-in without drive.file`)
  const { page, seen } = await settings(device, [FILE])
  const tile = page.locator('.svc-tile', { hasText: 'Google: Gmail, Drive and Calendar' }).first()
  const text = (await tile.textContent().catch(() => '')) ?? ''
  check(
    text.includes('One more permission is needed') && text.includes('weekly backup copy'),
    'the card says which permission is missing, in words',
    text.replace(/\s+/g, ' ').slice(0, 220),
  )
  check(!/https?:\/\//.test(text), 'no Google address is printed on the card')
  const notice = page.locator('.svc-tile__notice').first()
  const whole = await notice
    .evaluate((el) => {
      const e = el as unknown as { scrollHeight: number; clientHeight: number }
      return e.scrollHeight <= e.clientHeight + 1
    })
    .catch(() => false)
  check(whole, 'the sentence is shown whole, not cut off')
  const allow = await box(page, ALLOW)
  const off = await box(page, 'Disconnect Google')
  check(allow !== null, 'Allow in Google is offered')
  check(
    allow !== null && off !== null && Math.round(allow.height) <= Math.round(off.height) + 1,
    'its label fits on one line (no taller than Disconnect Google)',
    allow === null || off === null
      ? ''
      : `${Math.round(allow.height)} vs ${Math.round(off.height)}`,
  )
  check(off !== null, 'Disconnect Google is still there beside it')
  // The 44px floor is for touch (verify:ui); on desktop it matches the card's other button.
  const tall = device.width < 600 ? 44 : Math.round(off?.height ?? 44)
  check(
    allow !== null &&
      Math.round(allow.height) >= tall &&
      allow.x >= 0 &&
      allow.x + allow.width <= device.width,
    `Allow in Google is on screen and ${device.width < 600 ? 'at least 44px tall' : 'as tall as Disconnect Google'}`,
    allow === null
      ? 'absent'
      : `${Math.round(allow.width)}x${Math.round(allow.height)} at x=${Math.round(allow.x)}`,
  )
  const overflow = await page.evaluate('document.documentElement.scrollWidth - window.innerWidth')
  check(Number(overflow) <= 0, 'no horizontal overflow', `${String(overflow)}px`)
  await tile.scrollIntoViewIfNeeded().catch(() => undefined)
  await page.screenshot({ path: `.out/google-permission-${device.name}.png` })

  const popup = page
    .context()
    .waitForEvent('page', { timeout: 10_000 })
    .catch(() => null)
  await page.getByRole('button', { name: ALLOW }).first().click()
  const tab = await popup
  if (tab !== null) await tab.waitForLoadState('domcontentloaded').catch(() => undefined)
  await page.waitForTimeout(800)
  check(
    seen.posts.includes('google_connect_start'),
    'pressing it asks the gateway to start the consent',
  )
  const url = seen.opened[0] ?? ''
  check(
    url.includes('/google-oauth/start') &&
      url.includes('state=proof-state') &&
      !url.includes('service='),
    "it opens Google's start address in a new tab, naming no single service (the whole consent)",
    url.replace(/^https?:\/\/[^/]+/, ''),
  )
  check(seen.errors.length === 0, 'nothing thrown in the page', seen.errors.slice(0, 2).join(' | '))
  await page.context().close()

  console.log(`${device.name}: CONTROL, the same sign-in with nothing missing`)
  const control = await settings(device, [])
  const ctext =
    (await control.page
      .locator('.svc-tile', { hasText: 'Google: Gmail, Drive and Calendar' })
      .first()
      .textContent()
      .catch(() => '')) ?? ''
  check(
    (await box(control.page, 'Disconnect Google')) !== null &&
      (await box(control.page, ALLOW)) === null &&
      (await control.page.locator('.svc-tile__notice').count()) === 0 &&
      !ctext.includes('more permission'),
    'CONTROL: Disconnect Google alone, and no sentence',
  )
  await control.page.context().close()
}

await browser.close()
server.close()
console.log(problems.length === 0 ? '\nall passed' : `\n${String(problems.length)} failed`)
process.exit(problems.length === 0 ? 0 : 1)
