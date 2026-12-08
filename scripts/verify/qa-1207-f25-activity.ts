/**
 * F25 (QA handoff, 7 December 2026), in a real browser against a stubbed office. No production contact.
 *
 * With the office not answering, /activity said "Nothing yet" (and "nothing is running") under the banner that said the
 * office had not answered: an unknown shown as an empty. Proven here: with every office read refused, the body says the
 * activity could not be loaded and offers Try again, and says nothing about what is or is not running.
 *
 * Control: the same page with an office that answers with one project and no activity still says "Nothing yet", so the
 * check tells the two apart.
 */
import '../../src/safety/arm.ts'
import { chromium, type Page } from 'playwright'
import { serveStudio } from './serve-studio.ts'

const PORT = 4698
const server = await serveStudio(PORT)
const url = (p: string): string => `http://127.0.0.1:${String(PORT)}${p}`

let pass = 0
let fail = 0
const check = (what: string, ok: boolean, detail = ''): void => {
  if (ok) pass += 1
  else fail += 1
  console.log(
    `${ok ? 'ok   ' : 'FAIL '} ${what}${ok || detail === '' ? '' : `\n        ${detail}`}`,
  )
}

const payload = () => ({
  generated_at: new Date().toISOString(),
  crew: [{ slug: 'chief-of-staff', name: 'Claire', role: 'Chief of Staff', state: 'idle' }],
  projects: [
    {
      slug: 'activity-proof',
      id: '0b1e2c3d-0000-4000-8000-0000000000cc',
      name: 'Activity proof',
      purpose: 'A made-up project.',
      tasks: [],
      documents: [],
      contacts: [],
      sources: [],
      activity: [],
      modules: [],
      requests: [],
      waiting: [],
      layout_board: null,
    },
  ],
})

const browser = await chromium.launch({ args: ['--lang=en-GB'] })

/** A signed-in page whose office either answers (`answers`) or refuses every read. */
const open = async (
  answers: boolean,
  width: number,
): Promise<{ page: Page; thrown: string[]; close: () => Promise<void> }> => {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } })
  await ctx.addInitScript(
    `try { localStorage.setItem('hq.token', 'not-a-credential-local-test-only') } catch {}`,
  )
  await ctx.route('**/hq-api**', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } })
      return
    }
    if (!answers) {
      await route.abort('connectionfailed')
      return
    }
    const reply = (o: unknown) =>
      route.fulfill({
        status: 200,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
        body: JSON.stringify(o),
      })
    const section = new URL(route.request().url()).searchParams.get('section') ?? ''
    if (section === 'studio') return void (await reply({ data: payload() }))
    if (section === 'projects') return void (await reply({ data: payload().projects }))
    if (section === 'layout')
      return void (await reply({ data: { panels: null, rev: 0, now: Date.now() } }))
    await route.abort('connectionfailed')
  })
  const page = await ctx.newPage()
  const thrown: string[] = []
  page.on('pageerror', (e) => thrown.push(e.message))
  return { page, thrown, close: () => ctx.close() }
}

const body = async (page: Page): Promise<string> =>
  ((await page.locator('.bcmain').first().textContent()) ?? '').replace(/\s+/g, ' ')

/* --- the office does not answer ------------------------------------------ */
for (const [label, width] of [
  ['desktop', 1440],
  ['phone', 390],
] as const) {
  const { page, thrown, close } = await open(false, width)
  await page.goto(url('/activity'), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bcmain')
  await page.waitForTimeout(6000)
  const text = await body(page)
  check(
    `F25 ${label}: an unanswered office does not say "Nothing yet"`,
    !/Nothing yet/.test(text),
    text.slice(0, 300),
  )
  check(
    `F25 ${label}: it says the activity could not be loaded`,
    /could not be loaded/.test(text),
    text.slice(0, 300),
  )
  check(
    `F25 ${label}: it offers Try again`,
    (await page.locator('.bcmain [data-bc-retry-office]').count()) >= 1,
  )
  check(
    `F25 ${label}: it says nothing about what is or is not running`,
    !/nothing is running|Nothing running/i.test(text),
    text.slice(0, 300),
  )
  check(`F25 ${label}: no page errors`, thrown.length === 0, thrown.join(' | '))
  await page.screenshot({ path: `.out/qa-1207-f25-${label}.png` })
  await close()
}

/* --- control: the office answers with no activity -------------------------- */
{
  const { page, thrown, close } = await open(true, 1440)
  await page.goto(url('/activity'), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bcmain')
  await page.waitForTimeout(2500)
  const text = await body(page)
  check(
    'F25 control: an answering office with no activity still says "Nothing yet"',
    /Nothing yet/.test(text),
    text.slice(0, 300),
  )
  check(
    'F25 control: and does not say it failed',
    !/could not be loaded/.test(text),
    text.slice(0, 300),
  )
  check('F25 control: no page errors', thrown.length === 0, thrown.join(' | '))
  await close()
}

await browser.close()
server.close()
console.log(`\n${String(pass)} passed, ${String(fail)} failed`)
process.exit(fail === 0 ? 0 : 1)
