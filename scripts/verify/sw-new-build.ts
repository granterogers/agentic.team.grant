/**
 * The first visit after a release runs THIS release's code (#521). Local only, real Chromium, the real sw.js and sw-register.js.
 *
 *   npm run verify:sw
 *
 * A tiny server plays two builds of a page that loads config.js, sw-register.js and a module app.js, as web/studio/index.html
 * does. Build A is loaded until its worker controls the page and has cached app.js; the server then switches to build B and
 * the page is loaded once more, exactly as a person returning after a release:
 *
 *   - with the shipped sw-register.js, build B's app.js has run within 10 seconds, after at most one automatic reload;
 *   - a later load of the same build does not reload again;
 *   - CONTROL: with the registration the page used before #521 (register only), the same returning visit runs build A's
 *     app.js, the defect this guards against. If the control stops showing it, the test can no longer see the defect and fails.
 */
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { chromium } from 'playwright'

const SW = await readFile('web/studio/sw.js', 'utf8')
const REGISTER = await readFile('web/studio/sw-register.js', 'utf8')
const LEGACY = `if ('serviceWorker' in navigator && window.HQ_VERSION) {
  navigator.serviceWorker.register('/sw.js?v=' + encodeURIComponent(window.HQ_VERSION)).catch(function () {})
}`

let build = 'A'
let register = REGISTER
const server = createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://x').pathname
  const send = (type: string, body: string) => {
    res.writeHead(200, {
      'content-type': type,
      'cache-control': 'public, max-age=0, must-revalidate',
    })
    res.end(body)
  }
  if (path === '/sw.js') return send('text/javascript', SW)
  if (path === '/sw-register.js') return send('text/javascript', register)
  if (path === '/config.js')
    return send('text/javascript', `window.HQ_VERSION = '0.0.${build === 'A' ? 1 : 2}'`)
  if (path === '/app.js') return send('text/javascript', `window.BUILD_RAN = '${build}'`)
  return send(
    'text/html',
    '<!doctype html><meta charset="utf-8"><title>sw</title><script src="/config.js"></script><script src="/sw-register.js"></script><script type="module" src="/app.js"></script><p>sw</p>',
  )
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`

const browser = await chromium.launch()
let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail = '') => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === '' ? '' : ` - ${detail}`}`)
}
const ran = async (page: import('playwright').Page) =>
  await page.evaluate(() => (window as unknown as { BUILD_RAN?: string }).BUILD_RAN ?? '')

const scenario = async (shipped: boolean) => {
  build = 'A'
  register = shipped ? REGISTER : LEGACY
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  let navigations = 0
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) navigations++
  })
  // Build A until its worker controls the page and app.js is in its cache.
  await page.goto(origin)
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.reload()
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, {
    timeout: 10_000,
  })
  await page.reload()
  const before = await ran(page)
  // The release.
  build = 'B'
  navigations = 0
  await page.reload()
  let now = ''
  const until = Date.now() + 10_000
  while (Date.now() < until) {
    try {
      now = await ran(page)
    } catch {
      now = '' // mid-reload
    }
    if (now === 'B') break
    await page.waitForTimeout(250)
  }
  const afterRelease = navigations
  // Settle, then a later visit of the same build.
  await page.waitForTimeout(1500)
  navigations = 0
  await page.reload()
  await page.waitForTimeout(1500)
  const later = navigations
  const laterRan = await ran(page)
  await ctx.close()
  return { before, now, afterRelease, later, laterRan }
}

const shipped = await scenario(true)
check('build A ran before the release', shipped.before === 'A', JSON.stringify(shipped))
check(
  "the first visit after the release runs build B's code",
  shipped.now === 'B',
  `ran ${shipped.now}`,
)
check(
  'after at most one automatic reload',
  shipped.afterRelease <= 2,
  `${String(shipped.afterRelease)} navigation(s)`,
)
check(
  'a later visit of the same build does not reload again',
  shipped.later === 1 && shipped.laterRan === 'B',
  `${String(shipped.later)} navigation(s), ran ${shipped.laterRan}`,
)

const legacy = await scenario(false)
check(
  "CONTROL: the registration before #521 runs the previous build's code on that visit",
  legacy.before === 'A' && legacy.now !== 'B',
  `ran ${legacy.now}`,
)

await browser.close()
server.close()
console.log(`\nverify:sw ${String(passed)}/${String(passed + failed)} passed`)
process.exit(failed === 0 ? 0 : 1)
