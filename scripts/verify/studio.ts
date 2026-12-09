/**
 * Render Team HQ, capture it, and put the pictures where they can be judged.
 *
 *   npm run shots
 *
 * §14A: *"Never evaluate visual quality from source code alone."* This runs the real files in a real browser at real
 * sizes and writes PNGs. It is not a pass/fail harness: it is the capture half of the render→capture→critique loop, and
 * the critique is done by opening the images.
 *
 * WHAT IT CAPTURES (#518). Six of Team HQ's surfaces, each at 1440×900 and on an iPhone 14, so twelve PNGs. The six are
 * split between the two schemes, three each, so a run shows both themes on both devices without doubling the set. It
 * used to drive the older studio at /classic/, which ADR-0051 left unlinked; it stopped completing there and nobody
 * looks at that page, so a capture of it was a capture of nothing a person sees.
 *
 * It contacts nothing. The page is served from web/studio by `serve-studio.ts`, which applies the vercel.json rewrite
 * (so `/p/<slug>/<tool>` reaches the app as it does when deployed) and serves a config.js whose office address cannot be
 * reached. Without a token the page draws its prototype office: the product's own rendering with invented data, the
 * same thing `verify:ui` measures.
 */
import '../../src/safety/arm.ts'
import { readFileSync } from 'node:fs'
import { mkdir, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, devices, type Page } from 'playwright'
import { serveStudio } from './serve-studio.ts'

const OUT = '.out'
const PORT = Number(process.env.SHOTS_PORT ?? 4610)
const SLUG = 'legacy-coaching-course' // a project the prototype office carries; verify:ui uses the same one

/*
  The six surfaces, and the scheme each is shown in, three each; dark is the page's default (appearance.js DEFAULTS).

  To-dos is the project's list rather than /tasks: My Tasks is drawn only for a signed-in person, so without an office
  it is one "sign in" card, and a capture of that is a capture of nothing to judge. Search is photographed with a query
  typed, because it filters as you type and an empty box proves only that a box exists.
*/
type Surface = {
  name: string
  path: string
  scheme: 'light' | 'dark'
  act?: (page: Page) => Promise<void>
}
const SURFACES: readonly Surface[] = [
  { name: 'home', path: '/', scheme: 'dark' },
  { name: 'project', path: `/p/${SLUG}`, scheme: 'light' },
  { name: 'chat', path: `/p/${SLUG}/chat`, scheme: 'dark' },
  { name: 'todos', path: `/p/${SLUG}/tasks`, scheme: 'light' },
  { name: 'activity', path: '/activity', scheme: 'dark' },
  {
    name: 'search',
    path: '/search',
    scheme: 'light',
    act: async (page) => {
      await page.locator('#bc-search-q').pressSequentially('interview', { delay: 20 })
      await page.waitForTimeout(500)
      await page.locator('#bc-search-q').blur()
      await page.waitForTimeout(200)
    },
  },
]

const SIZES = [
  ['desktop', { viewport: { width: 1440, height: 900 } }],
  ['phone', { ...devices['iPhone 14'], viewport: { width: 390, height: 844 } }],
] as const

/*
  Ask for the scheme the way a person does: through the stored preference. `colorScheme` on the context only sets
  `prefers-color-scheme`, which the page ignores while its default is an explicit 'dark'. The stored choice must carry
  the current APPEARANCE_REVISION, or appearance.js resets the look fields (scheme among them) to the default and every
  "light" capture comes out dark. Read from the page's own source so the two cannot drift apart.
*/
const revision = /export const APPEARANCE_REVISION = (\d+)/.exec(
  readFileSync('web/studio/appearance.js', 'utf8'),
)?.[1]
if (revision === undefined) {
  console.error(
    'shots: APPEARANCE_REVISION not found in web/studio/appearance.js; cannot ask for a scheme',
  )
  process.exit(1)
}
const seedScheme = (scheme: 'light' | 'dark'): string =>
  `try { localStorage.setItem('studio.appearance', ${JSON.stringify(
    JSON.stringify({ v: Number(revision), scheme }),
  )}) } catch {}`

await mkdir(OUT, { recursive: true })

/*
  Clear this script's previous captures first, so `.out` holds exactly what THIS run rendered: a stale PNG from a
  retired screen once produced a confident finding about a screen that no longer existed. Only names this script
  writes (and wrote before #518) are matched; other tools' captures and the .jsonl history in `.out` are left alone.
*/
{
  const MINE = /-(?:desktop|phone)-(?:light|dark)(?:-compact)?\.png$/
  let cleared = 0
  for (const name of await readdir(OUT)) {
    if (!MINE.test(name)) continue
    await unlink(join(OUT, name))
    cleared += 1
  }
  console.log(`cleared ${String(cleared)} previous capture(s) from ${OUT}`)
}

const started = Date.now()
const server = await serveStudio(PORT)
const browser = await chromium.launch({ args: ['--lang=en-GB'] })
const shots: string[] = []
// A screen that could not be photographed is a result, and is listed rather than quietly omitted.
const missed: string[] = []
const notes: string[] = []

try {
  for (const [size, opts] of SIZES) {
    for (const s of SURFACES) {
      const ctx = await browser.newContext({
        ...opts,
        colorScheme: s.scheme,
        locale: 'en-GB',
        timezoneId: 'Europe/London',
      })
      await ctx.addInitScript(seedScheme(s.scheme))
      const page = await ctx.newPage()
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message.split('\n')[0] ?? e.message))
      const file = `${OUT}/${s.name}-${size}-${s.scheme}.png`
      try {
        await page.goto(`http://127.0.0.1:${String(PORT)}${s.path}`, {
          waitUntil: 'domcontentloaded',
          timeout: 30_000,
        })
        await page.waitForSelector('.bcmain', { timeout: 10_000 })
        await page.waitForTimeout(900)
        if (s.act !== undefined) await s.act(page)
        // Document thumbnails are drawn by pdf.js, lazily; wait for the real page rather than photograph the fallback.
        if ((await page.locator('[data-bc-thumb]').count()) > 0) {
          await page.waitForSelector('.bcthumb .realpage', { timeout: 6000 }).catch(() => null)
          await page.waitForTimeout(250)
        }
        const seen = (await page.evaluate(`(() => ({
          broke: document.querySelector('.broke') !== null
            ? (document.querySelector('.brokewhy')?.textContent ?? '').trim() : null,
          scheme: document.documentElement.dataset.scheme ?? 'system',
          chars: ((document.querySelector('.bcmain') || document.body).innerText || '').trim().length,
          wide: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        }))()`)) as { broke: string | null; scheme: string; chars: number; wide: boolean }
        await page.screenshot({ path: file, fullPage: false })
        shots.push(file)
        const where = `${s.name}-${size}-${s.scheme}`
        if (seen.broke !== null) notes.push(`${where}: drew its failure state: ${seen.broke}`)
        if (seen.scheme !== s.scheme)
          notes.push(`${where}: asked for ${s.scheme}, page is ${seen.scheme}`)
        if (seen.chars < 60)
          notes.push(`${where}: drew almost nothing (${String(seen.chars)} characters)`)
        if (seen.wide) notes.push(`${where}: overflows sideways`)
        for (const e of errors) notes.push(`${where}: threw: ${e}`)
      } catch (e) {
        missed.push(
          `${s.name}-${size}-${s.scheme}: ${e instanceof Error ? (e.message.split('\n')[0] ?? '') : String(e)}`,
        )
      } finally {
        await ctx.close()
      }
    }
  }
} finally {
  await browser.close()
  server.close()
}

console.log(shots.join('\n'))
console.log(
  `captured ${String(shots.length)} of ${String(SURFACES.length * SIZES.length)} in ${String(
    Math.round((Date.now() - started) / 1000),
  )}s`,
)
if (notes.length > 0) {
  console.error(`\nNOTED (${String(notes.length)}), for whoever opens the images:`)
  for (const n of notes) console.error(`  ${n}`)
}
if (missed.length > 0) {
  console.error(`\nCOULD NOT CAPTURE (${String(missed.length)}):`)
  for (const m of missed) console.error(`  ${m}`)
  // Capture-only, but a run that photographed nothing it was asked to is not a completed run.
  process.exit(1)
}
console.log('\nThis passes and fails nothing. Open the images.')
