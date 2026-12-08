/**
 * F06 (QA handoff, 7 December 2026), in a real browser against a stubbed office. No production contact.
 *
 * Settings → Usage and health said "Everything that is connected is working" while Requests asked to rotate an expired
 * Slack configuration token. Proven here: with every service reading OK and that question waiting, the Services row
 * says a sign-in needs renewing, shows a warning chip and a Review button that goes to Requests, on desktop and phone.
 *
 * Control: the same office with no such question still says "Everything that is connected is working", so the check
 * tells the two apart.
 */
import '../../src/safety/arm.ts'
import { chromium, type Page } from 'playwright'
import { serveStudio } from './serve-studio.ts'

const PORT = 4699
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

const studio = () => ({
  generated_at: new Date().toISOString(),
  crew: [{ slug: 'chief-of-staff', name: 'Claire', role: 'Chief of Staff', state: 'idle' }],
  projects: [
    {
      slug: 'health-proof',
      id: '0b1e2c3d-0000-4000-8000-0000000000dd',
      name: 'Health proof',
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

const ROTATE =
  'Rotate the Slack configuration token? It expires already (the last pair has run out), and rotating replaces the pair the Slack app is administered with.'

const governance = {
  at: new Date().toISOString(),
  lessons: [],
  proposals: [],
  noticed: [],
  agents: [],
  requests: [],
  refusals: [],
  stranded: { total: 0 },
  scoring: [],
}

const browser = await chromium.launch({ args: ['--lang=en-GB'] })

const open = async (
  waitingRotation: boolean,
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
    const reply = (o: unknown) =>
      route.fulfill({
        status: 200,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
        body: JSON.stringify(o),
      })
    const section = new URL(route.request().url()).searchParams.get('section') ?? ''
    if (section === 'studio') return void (await reply({ data: studio() }))
    if (section === 'projects') return void (await reply({ data: studio().projects }))
    if (section === 'layout')
      return void (await reply({ data: { panels: null, rev: 0, now: Date.now() } }))
    if (section === 'governance') return void (await reply({ data: governance }))
    if (section === 'studio_settings')
      return void (await reply({
        data: { behaviours: [], team: [], channels: [], viewer: { operator: true } },
      }))
    if (section === 'triggers') return void (await reply({ data: [] }))
    if (section === 'pending_decisions')
      return void (await reply({
        data: waitingRotation
          ? { count: 1, items: [{ kind: 'approval', title: ROTATE, who: 'Operations Director' }] }
          : { count: 0, items: [] },
      }))
    if (section === 'studio_connections')
      return void (await reply({
        data: {
          connections: [
            { id: 'slack', name: 'Slack', state: 'ok', detail: 'valid' },
            { id: 'telegram', name: 'Telegram', state: 'ok', detail: 'valid' },
          ],
          viewer: { operator: true },
        },
      }))
    await route.abort('connectionfailed')
  })
  const page = await ctx.newPage()
  const thrown: string[] = []
  page.on('pageerror', (e) => thrown.push(e.message))
  return { page, thrown, close: () => ctx.close() }
}

/** Team HQ, then the office menu, then Settings, then Usage and health: the way a person gets there. */
const toHealth = async (page: Page): Promise<void> => {
  await page.goto(url('/p/health-proof'), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bcmain', { timeout: 15000 })
  await page
    .locator('.bcofficemenu [data-bc-menu], .bcofficemenu button')
    .first()
    .click({ force: true })
    .catch(() => null)
  // The menu item is hidden until the menu opens, which differs by width; dispatching the press is what the item does.
  await page.locator('[data-bc-settings]').first().dispatchEvent('click')
  await page.waitForSelector('#settings .stg', { timeout: 10000 })
  await page.locator('#settings [data-setting="models"]').first().click({ force: true })
}

/** The Services row of the health card, as text. */
const servicesRow = async (page: Page): Promise<string> =>
  (
    await page.evaluate(() => {
      const rows = [...document.querySelectorAll('*')].filter(
        (e) => e.children.length > 0 && /^\s*Services\b/.test(e.textContent ?? ''),
      )
      const smallest = rows.sort(
        (a, b) => (a.textContent ?? '').length - (b.textContent ?? '').length,
      )[0]
      return smallest?.textContent ?? ''
    })
  ).replace(/\s+/g, ' ')

for (const [label, width] of [
  ['desktop', 1440],
  ['phone', 390],
] as const) {
  const { page, thrown, close } = await open(true, width)
  await toHealth(page)
  await page
    .waitForFunction(
      () => /needs renewing|connected is working|Checking which/.test(document.body.innerText),
      null,
      {
        timeout: 15000,
      },
    )
    .catch(() => {})
  await page.waitForTimeout(2500)
  const text = (
    await page.evaluate(
      () => (document.querySelector('#settings') as HTMLElement | null)?.innerText ?? '',
    )
  ).replace(/\s+/g, ' ')
  check(
    `F06 ${label}: it does not say everything connected is working`,
    !/Everything that is connected is working/.test(text),
    text.slice(0, 400),
  )
  check(
    `F06 ${label}: it says a sign-in needs renewing and names the Slack token`,
    /A sign-in needs renewing: Rotate the Slack configuration token/.test(text),
    text.slice(0, 400),
  )
  check(
    `F06 ${label}: the chip says 1 to renew`,
    /1 to renew/.test(text),
    (await servicesRow(page)).slice(0, 300),
  )
  const review = page.locator('[data-goto-setting="requests"]').first()
  check(`F06 ${label}: a Review button links to Requests`, (await review.count()) === 1)
  await page.screenshot({ path: `.out/qa-1207-f06-${label}.png` })
  if ((await review.count()) === 1) {
    await review.click()
    await page.waitForTimeout(1200)
    const after = (
      await page.evaluate(
        () => (document.querySelector('#settings') as HTMLElement | null)?.innerText ?? '',
      )
    ).replace(/\s+/g, ' ')
    check(
      `F06 ${label}: Review opens Requests, where the question is`,
      /Waiting for your decision/.test(after) && /Rotate the Slack configuration token/.test(after),
      after.slice(0, 300),
    )
  }
  check(`F06 ${label}: no page errors`, thrown.length === 0, thrown.join(' | '))
  await close()
}

/* --- control: nothing waiting about a sign-in ------------------------------ */
{
  const { page, thrown, close } = await open(false, 1440)
  await toHealth(page)
  await page
    .waitForFunction(
      () => /connected is working|needs renewing/.test(document.body.innerText),
      null,
      {
        timeout: 15000,
      },
    )
    .catch(() => {})
  await page.waitForTimeout(1500)
  const text = (
    await page.evaluate(
      () => (document.querySelector('#settings') as HTMLElement | null)?.innerText ?? '',
    )
  ).replace(/\s+/g, ' ')
  check(
    'F06 control: with nothing to renew it still says everything connected is working',
    /Everything that is connected is working/.test(text),
    text.slice(0, 400),
  )
  check('F06 control: and says nothing about renewing', !/needs renewing/.test(text))
  check('F06 control: no page errors', thrown.length === 0, thrown.join(' | '))
  await close()
}

await browser.close()
server.close()
console.log(`\n${String(pass)} passed, ${String(fail)} failed`)
process.exit(fail === 0 ? 0 : 1)
