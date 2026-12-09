/**
 * Does the page render at all?
 *
 *   npm run smoke
 *
 * A single stray line of markup left in a JavaScript file makes the whole module fail to parse, and a module that fails
 * to parse renders NOTHING. That happened while splitting Settings into tabs, and the way it announced itself was a
 * capture run timing out after ten minutes on a selector that could not exist, with the actual cause,
 * `Unexpected token '<'`, nowhere in the output.
 *
 * This asks the only question that matters first: does every Team HQ address draw its shell, without throwing and
 * without the failure state? It takes a few seconds. `npm run shots` runs it first.
 *
 * Team HQ, not /classic/ (#518): ADR-0051 made Team HQ what web/studio renders at every address and left the older
 * studio unlinked, and this check went on driving the older one until it stopped completing. It contacts nothing: the
 * page is served by `serve-studio.ts` (the vercel.json rewrite, an office address that cannot be reached) and draws its
 * prototype office.
 */
import '../../src/safety/arm.ts'
import { chromium } from 'playwright'
import { serveStudio } from './serve-studio.ts'

const PORT = Number(process.env.SMOKE_PORT ?? 4613)
const SLUG = 'legacy-coaching-course'

/* Every route, because a view that throws only throws once you reach it. The tools are the ones verify:ui measures. */
const ROUTES = [
  '/',
  '/tasks',
  '/activity',
  '/search',
  `/p/${SLUG}`,
  ...[
    'tasks',
    'board',
    'chat',
    'schedule',
    'team',
    'documents',
    'activity',
    'contacts',
    'sources',
    'settings',
  ].map((tool) => `/p/${SLUG}/${tool}`),
]

const server = await serveStudio(PORT)
const browser = await chromium.launch()
const failures: string[] = []
const thrown: string[] = []

try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  let at = ''
  page.on('pageerror', (e) => thrown.push(`${at}: ${e.message.split('\n')[0] ?? e.message}`))
  for (const route of ROUTES) {
    at = route
    await page.goto(`http://127.0.0.1:${String(PORT)}${route}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    })
    const drew = await page
      .waitForSelector('.bcmain', { timeout: 8000 })
      .then(() => true)
      .catch(() => false)
    await page.waitForTimeout(250)
    /*
      The render boundary (#218) catches a throw and draws an apology instead, so `pageerror` never sees it. Check for
      that state explicitly and print what it captured, which names the real fault in one line.
    */
    const broke = (await page.evaluate(
      `(() => document.querySelector('.broke') === null ? null
        : (document.querySelector('.brokewhy')?.textContent ?? '').trim())()`,
    )) as string | null
    if (broke !== null) failures.push(`${route}: drew its failure state: ${broke}`)
    else if (!drew) failures.push(`${route}: no .bcmain (the Team HQ shell did not draw)`)
  }
  await ctx.close()
} finally {
  await browser.close()
  server.close()
}

for (const t of thrown) console.error(`THREW: ${t}`)
for (const f of failures) console.error(`EMPTY: ${f}`)
if (thrown.length > 0 || failures.length > 0) {
  console.error(
    `\nsmoke FAILED: ${String(thrown.length)} thrown, ${String(failures.length)} not drawn`,
  )
  process.exit(1)
}
console.log(`smoke: ${String(ROUTES.length)} Team HQ addresses drew, nothing threw`)
