/**
 * The depth finish, before and after (ADR-0104).
 *
 *   npx tsx scripts/verify/depth-shots.ts            # both
 *   DEPTH_ONLY=after npx tsx scripts/verify/depth-shots.ts
 *
 * Captures Team HQ's home, a project, its chat and its to-dos at 1440x900 and on an iPhone 14, in light and dark,
 * once in the current look (`.out/depth-before-*.png`) and once with the opt-in depth finish
 * (`.out/depth-after-*.png`), plus one open sheet per finish. Like `npm run shots` it passes and fails nothing: it is the
 * capture half of the render, capture, critique loop, and the critique is done by opening the images. It notes a
 * sideways overflow, a page error, and whether the self-hosted fonts actually loaded, because a capture in the fallback
 * face cannot be used to judge typography (#22).
 *
 * It contacts nothing: the page is served from web/studio by `serve-studio.ts` and draws its prototype office.
 */
import '../../src/safety/arm.ts'
import { readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { chromium, devices, type Page } from 'playwright'
import { serveStudio } from './serve-studio.ts'

const OUT = '.out'
const PORT = Number(process.env.SHOTS_PORT ?? 4614)
const SLUG = 'legacy-coaching-course'
const ONLY = process.env.DEPTH_ONLY // 'before' | 'after' | undefined
const SURFACES: readonly { name: string; path: string; act?: (p: Page) => Promise<void> }[] = [
  { name: 'home', path: '/' },
  { name: 'project', path: `/p/${SLUG}` },
  { name: 'chat', path: `/p/${SLUG}/chat` },
  { name: 'todos', path: `/p/${SLUG}/tasks` },
  {
    // The pointer resting near the top-right corner of the second project tile, where the tilt and highlight show.
    name: 'hover',
    path: '/',
    act: async (page) => {
      const card = page.locator('.bcnoproj-card').nth(1)
      const box = await card.boundingBox()
      if (box === null) return
      await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5)
      await page.mouse.move(box.x + box.width * 0.85, box.y + box.height * 0.2, { steps: 8 })
      await page.waitForTimeout(700)
    },
  },
  {
    // The project menu, the other floating layer every screen has.
    name: 'menu',
    path: `/p/${SLUG}`,
    act: async (page) => {
      await page.locator('.bcburger').first().click()
      await page.waitForTimeout(500)
    },
  },
  {
    name: 'sheet',
    path: '/',
    act: async (page) => {
      // The command bar is the sheet every screen shares; open it the way a person does.
      await page.keyboard.press('Control+k')
      await page.waitForTimeout(500)
    },
  },
]
const SIZES = [
  ['desktop', { viewport: { width: 1440, height: 900 } }],
  ['phone', { ...devices['iPhone 14'], viewport: { width: 390, height: 844 } }],
] as const
const SCHEMES = ['light', 'dark'] as const
const FINISHES = (['before', 'after'] as const).filter((f) => ONLY === undefined || ONLY === f)

const revision = /export const APPEARANCE_REVISION = (\d+)/.exec(
  readFileSync('web/studio/appearance.js', 'utf8'),
)?.[1]
if (revision === undefined) {
  console.error('depth-shots: APPEARANCE_REVISION not found')
  process.exit(1)
}
const seed = (scheme: string, finish: string): string =>
  `try { localStorage.setItem('studio.appearance', ${JSON.stringify(
    JSON.stringify({ v: Number(revision), scheme }),
  )}); ${
    finish === 'after'
      ? "localStorage.setItem('studio.finish', 'depth')"
      : "localStorage.removeItem('studio.finish')"
  } } catch {}`

await mkdir(OUT, { recursive: true })
const server = await serveStudio(PORT)
const browser = await chromium.launch({ args: ['--lang=en-GB'] })
const shots: string[] = []
const notes: string[] = []
try {
  for (const finish of FINISHES) {
    for (const [size, opts] of SIZES) {
      for (const scheme of SCHEMES) {
        for (const s of SURFACES) {
          const ctx = await browser.newContext({ ...opts, colorScheme: scheme, locale: 'en-GB' })
          await ctx.addInitScript(seed(scheme, finish))
          const page = await ctx.newPage()
          const errors: string[] = []
          page.on('pageerror', (e) => errors.push(e.message.split('\n')[0] ?? e.message))
          const where = `${finish}-${s.name}-${size}-${scheme}`
          const file = `${OUT}/depth-${where}.png`
          try {
            await page.goto(`http://127.0.0.1:${String(PORT)}${s.path}`, {
              waitUntil: 'domcontentloaded',
              timeout: 30_000,
            })
            await page.waitForSelector('.bcmain', { timeout: 10_000 })
            await page.evaluate('document.fonts.ready')
            // Past the depth finish's arrival (1.6s), so both finishes are photographed at rest.
            await page.waitForTimeout(1800)
            if (s.act !== undefined) await s.act(page)
            const seen = (await page.evaluate(`(() => ({
              finish: document.documentElement.dataset.finish ?? 'none',
              wide: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
              fonts: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/"/g, '')),
            }))()`)) as { finish: string; wide: boolean; fonts: string[] }
            await page.screenshot({ path: file })
            shots.push(file)
            if ((finish === 'after') !== (seen.finish === 'depth'))
              notes.push(`${where}: finish attribute is ${seen.finish}`)
            if (seen.wide) notes.push(`${where}: overflows sideways`)
            if (seen.fonts.length === 0) notes.push(`${where}: no webfont loaded (fallback face)`)
            else if (s.name === 'home' && size === 'desktop')
              notes.push(`${where}: fonts loaded: ${[...new Set(seen.fonts)].join(', ')}`)
            for (const e of errors) notes.push(`${where}: threw: ${e}`)
          } catch (e) {
            notes.push(
              `${where}: COULD NOT CAPTURE: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`,
            )
          } finally {
            await ctx.close()
          }
        }
      }
    }
  }
} finally {
  await browser.close()
  server.close()
}
console.log(shots.join('\n'))
console.log(`captured ${String(shots.length)}`)
for (const n of notes) console.log(`  ${n}`)
