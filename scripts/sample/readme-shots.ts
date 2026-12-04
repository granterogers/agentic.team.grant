/**
 * Captures the README gallery and the hero walkthrough from the Sample Office (read only). Every name in it is
 * fictional test data. Nothing is sent: no chat message, no model call, no change to any office.
 *
 *   ALLOW_PRODUCTION_CHECKS=1 npx tsx scripts/sample/readme-shots.ts            # stills and the walkthrough
 *   ALLOW_PRODUCTION_CHECKS=1 npx tsx scripts/sample/readme-shots.ts --stills   # stills only
 *   ALLOW_PRODUCTION_CHECKS=1 npx tsx scripts/sample/readme-shots.ts --tour     # the walkthrough only
 *
 * Stills go to docs/readme/shots/*.png at device scale 2, the way a person sees them. The walkthrough is recorded as
 * video to .out/readme-tour/ and turned into docs/readme/tour.gif with ffmpeg (scripts/sample/readme-tour-gif.sh).
 */
import { mkdirSync, readdirSync, renameSync } from 'node:fs'
import type { Page } from 'playwright'
import { settle, signIn, startStudio } from './browser.ts'
import { ENDPOINT, session } from './lib.ts'

const OUT = 'docs/readme/shots'
const PROJECT = '/p/wellness-studio-launch'
const studio = await startStudio(4815)
const s = await session()
/** `--only=search,team` retakes just those stills (and skips the walkthrough). */
const onlyArg = process.argv.find((a) => a.startsWith('--only='))
const only = onlyArg === undefined ? null : onlyArg.slice('--only='.length).split(',')
const stillsOnly = process.argv.includes('--stills') || only !== null
/** `--tour` records only the walkthrough. */
const tourOnly = process.argv.includes('--tour')

const open = async (opts: {
  width: number
  height: number
  touch?: boolean
  video?: string
}): Promise<{ page: Page; close: () => Promise<void>; errors: string[] }> => {
  const ctx = await studio.browser.newContext({
    viewport: { width: opts.width, height: opts.height },
    deviceScaleFactor: opts.video === undefined ? 2 : 1,
    hasTouch: opts.touch === true,
    isMobile: opts.touch === true,
    ...(opts.video === undefined
      ? {}
      : { recordVideo: { dir: opts.video, size: { width: opts.width, height: opts.height } } }),
  })
  await ctx.addInitScript(`window.HQ_API = ${JSON.stringify(ENDPOINT)}`)
  const page = await ctx.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 160)))
  await signIn(studio, page, s)
  return { page, errors, close: () => ctx.close() }
}

const scheme = async (page: Page, which: 'light' | 'dark') => {
  await page.evaluate(`document.documentElement.dataset.scheme = '${which}'`)
  await page.waitForTimeout(300)
}

const go = async (page: Page, path: string, which: 'light' | 'dark') => {
  await page.goto(`${studio.base}${path}`, { waitUntil: 'domcontentloaded' })
  await settle(page)
  await scheme(page, which)
}

const openChat = async (page: Page) => {
  await page
    .getByRole('button', { name: 'Chat with Team' })
    .first()
    .click()
    .catch(() => {})
  await settle(page)
}

const shot = async (
  label: string,
  opts: {
    width: number
    height: number
    touch?: boolean
    scheme: 'light' | 'dark'
    path: string
    prepare?: (page: Page) => Promise<void>
  },
) => {
  if (tourOnly || (only !== null && !only.includes(label))) return
  const { page, close, errors } = await open(opts)
  await go(page, opts.path, opts.scheme)
  if (opts.prepare !== undefined) await opts.prepare(page)
  await page.waitForTimeout(900)
  await page.screenshot({ path: `${OUT}/${label}.png` })
  await close()
  console.log(label, 'errors', errors.length)
}

const DESK = { width: 1440, height: 900 }
const PHONE = { width: 390, height: 844, touch: true }

await shot('home-light', { ...DESK, scheme: 'light', path: '/' })
await shot('home-dark', { ...DESK, scheme: 'dark', path: '/' })
await shot('project-desktop-light', { ...DESK, scheme: 'light', path: PROJECT })
await shot('project-desktop-dark', { ...DESK, scheme: 'dark', path: PROJECT })
await shot('chat-with-team', { ...DESK, scheme: 'dark', path: PROJECT, prepare: openChat })
await shot('chat-with-team-light', { ...DESK, scheme: 'light', path: PROJECT, prepare: openChat })
await shot('my-tasks', { ...DESK, scheme: 'dark', path: '/tasks' })
await shot('my-tasks-light', { ...DESK, scheme: 'light', path: '/tasks' })
await shot('activity', { ...DESK, scheme: 'dark', path: '/activity' })
await shot('search', {
  ...DESK,
  scheme: 'light',
  path: '/search',
  prepare: async (page) => {
    const box = page.getByLabel('Search everything').first()
    await box.fill('instructor').catch(() => {})
    await box.press('Enter').catch(() => {})
    await page.waitForTimeout(3500)
  },
})
await shot('services', { ...DESK, scheme: 'dark', path: '/settings/connections' })
const settingsPage = (name: string) => async (page: Page) => {
  await page
    .getByRole('link', { name })
    .or(page.getByRole('button', { name }))
    .first()
    .click()
    .catch(() => {})
  await settle(page)
  await page.waitForTimeout(1500)
}
await shot('team', {
  ...DESK,
  scheme: 'dark',
  path: '/settings/connections',
  prepare: settingsPage('Team'),
})
await shot('autonomy', {
  ...DESK,
  scheme: 'light',
  path: '/settings/connections',
  prepare: settingsPage('Autonomy and approvals'),
})
await shot('project-phone', { ...PHONE, scheme: 'dark', path: PROJECT })
await shot('project-phone-light', { ...PHONE, scheme: 'light', path: PROJECT })
await shot('tasks-phone', { ...PHONE, scheme: 'light', path: '/tasks' })
await shot('home-phone', { ...PHONE, scheme: 'dark', path: '/' })

if (!stillsOnly) {
  // The walkthrough: home, into a project, the team beside it, then your own list and the activity. Read only.
  const dir = '.out/readme-tour'
  mkdirSync(dir, { recursive: true })
  for (const f of readdirSync(dir)) renameSync(`${dir}/${f}`, `${dir}/old-${Date.now()}-${f}`)
  const { page, close } = await open({ width: 1280, height: 800, video: dir })
  /*
    The page is loaded once and then moved within, the way a person moves through it: Back and Forward's own route
    (one history entry and the popstate the page listens for). Loading every step afresh put the loading skeleton in a
    third of the frames. readme-tour-gif.sh trims the first load off the front, and prints where it ends.
  */
  const within = async (path: string, wait: number) => {
    await page.evaluate((p) => {
      history.pushState({ path: p }, '', p)
      window.dispatchEvent(new PopStateEvent('popstate', { state: { path: p } }))
    }, path)
    await page.waitForTimeout(wait)
  }
  const t0 = Date.now()
  await go(page, '/', 'dark')
  console.log(`first load settled at ${((Date.now() - t0) / 1000).toFixed(1)} s into the recording`)
  await page.waitForTimeout(2200)
  await within(PROJECT, 3200)
  await page.mouse.move(640, 400)
  await page.mouse.wheel(0, 300)
  await page.waitForTimeout(1200)
  await page.mouse.wheel(0, -300)
  await page.waitForTimeout(600)
  await openChat(page)
  await page.waitForTimeout(3200)
  await within('/tasks', 2800)
  await within('/activity', 2800)
  await close()
  console.log('tour recorded in', dir)
}
await studio.close()
