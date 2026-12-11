/**
 * What the depth finish costs, in frames (ADR-0104).
 *
 *   npx tsx scripts/verify/depth-frames.ts
 *
 * A Lighthouse-free proxy: in real Chromium, the page records the interval between animation frames while a scripted
 * interaction runs (scrolling the project board; the pointer sweeping across the home tiles, which drives the tilt), once
 * in the standard finish and once in depth, at 1440x900 unthrottled, at 1440x900 with the CPU throttled 4x, and on an
 * iPhone 14 viewport throttled 4x. It reports the median and 95th-percentile frame interval and the share of frames
 * over 25ms (a dropped frame at 60Hz, with margin). Headless Chromium rasterises on the CPU, so absolute numbers are
 * pessimistic against a phone's GPU; the comparison between the two finishes is the finding. It contacts nothing.
 */
import '../../src/safety/arm.ts'
import { readFileSync } from 'node:fs'
import { chromium, devices, type Page } from 'playwright'
import { serveStudio } from './serve-studio.ts'

const PORT = Number(process.env.FRAMES_PORT ?? 4617)
const SLUG = 'legacy-coaching-course'
const revision = /export const APPEARANCE_REVISION = (\d+)/.exec(
  readFileSync('web/studio/appearance.js', 'utf8'),
)?.[1]

const RECORD = `window.__dpFrames = []; (() => { let last = performance.now(); const tick = (t) => { window.__dpFrames.push(t - last); last = t; if (!window.__dpStop) requestAnimationFrame(tick) }; requestAnimationFrame(tick) })()`

type Run = { name: string; path: string; act: (p: Page) => Promise<void> }
const RUNS: Run[] = [
  {
    name: 'board scroll',
    path: `/p/${SLUG}`,
    act: async (page) => {
      await page.evaluate(`(async () => {
        const pane = [...document.querySelectorAll('.bcpanes, .bcstage, .bcworkspace')].find((e) => e.scrollHeight > e.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(e).overflowY))
        const el = pane || document.scrollingElement
        const end = performance.now() + 2400
        let dir = 1
        while (performance.now() < end) {
          el.scrollBy(0, 18 * dir)
          if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) dir = -1
          if (el.scrollTop <= 0) dir = 1
          await new Promise((r) => requestAnimationFrame(r))
        }
      })()`)
    },
  },
  {
    name: 'home tilt sweep',
    path: '/',
    act: async (page) => {
      const cards = page.locator('.bcnoproj-card')
      const n = await cards.count()
      for (let round = 0; round < 3; round++) {
        for (let i = 0; i < n; i++) {
          const b = await cards.nth(i).boundingBox()
          if (b === null) continue
          await page.mouse.move(b.x + 10, b.y + 10)
          await page.mouse.move(b.x + b.width - 10, b.y + b.height - 10, { steps: 12 })
        }
      }
    },
  },
  {
    // The glass sheet over the page, with its list redrawing under the blur as a person types.
    name: 'sheet typing',
    path: `/p/${SLUG}`,
    act: async (page) => {
      await page.keyboard.press('Control+k')
      await page.waitForTimeout(300)
      await page.keyboard.type('interview cla', { delay: 120 })
      await page.waitForTimeout(400)
    },
  },
]
const SETUPS = [
  { name: '1440 x1', opts: { viewport: { width: 1440, height: 900 } }, cpu: 1 },
  { name: '1440 x4', opts: { viewport: { width: 1440, height: 900 } }, cpu: 4 },
  {
    name: 'phone x4',
    opts: { ...devices['iPhone 14'], viewport: { width: 390, height: 844 } },
    cpu: 4,
  },
] as const

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0
  return {
    n: s.length,
    p50: q(0.5),
    p95: q(0.95),
    slow: s.length === 0 ? 0 : s.filter((x) => x > 25).length / s.length,
  }
}

const server = await serveStudio(PORT)
const browser = await chromium.launch()
const rows: string[] = []
try {
  for (const setup of SETUPS) {
    for (const run of RUNS) {
      if (run.name === 'home tilt sweep' && setup.name.startsWith('phone')) continue // no hover on a phone
      for (const finish of ['standard', 'depth'] as const) {
        const ctx = await browser.newContext({ ...setup.opts, colorScheme: 'dark' })
        await ctx.addInitScript(
          `try { localStorage.setItem('studio.appearance', '${JSON.stringify({ v: Number(revision), scheme: 'dark' })}'); ${
            finish === 'depth'
              ? "localStorage.setItem('studio.finish','depth')"
              : "localStorage.removeItem('studio.finish')"
          } } catch {}`,
        )
        const page = await ctx.newPage()
        await page.goto(`http://127.0.0.1:${String(PORT)}${run.path}`, {
          waitUntil: 'domcontentloaded',
        })
        await page.waitForSelector('.bcmain')
        await page.waitForTimeout(2000)
        const cdp = await ctx.newCDPSession(page)
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: setup.cpu })
        await page.evaluate(RECORD)
        await browser.startTracing(page, {
          categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline'],
        })
        await run.act(page)
        const trace = JSON.parse((await browser.stopTracing()).toString('utf8')) as {
          traceEvents: { name: string; ph: string; dur?: number }[]
        }
        const frames = (await page.evaluate(
          '(window.__dpStop = true, window.__dpFrames.slice(2))',
        )) as number[]
        const s = stats(frames)
        /* rAF intervals only see the main thread; raster and paint run beside it, so they are summed from the trace. */
        const sum = (names: string[]) =>
          trace.traceEvents
            .filter((e) => e.ph === 'X' && names.includes(e.name))
            .reduce((a, e) => a + (e.dur ?? 0), 0) / 1000
        const paint = sum(['Paint', 'RasterTask'])
        const style = sum(['UpdateLayoutTree', 'Layout', 'PrePaint'])
        rows.push(
          `${setup.name.padEnd(9)} ${run.name.padEnd(16)} ${finish.padEnd(8)} frames ${String(s.n).padStart(4)}  p50 ${s.p50.toFixed(1).padStart(5)}ms  p95 ${s.p95.toFixed(1).padStart(5)}ms  >25ms ${(s.slow * 100).toFixed(1).padStart(5)}%  paint+raster ${paint.toFixed(0).padStart(5)}ms  style+layout ${style.toFixed(0).padStart(4)}ms`,
        )
        await ctx.close()
      }
    }
  }
} finally {
  await browser.close()
  server.close()
}
console.log(rows.join('\n'))
