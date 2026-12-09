/* Activity filters and channel provenance in a real browser. npx tsx scripts/verify/activity-ui.ts */
import '../../src/safety/arm.ts'
import { chromium } from 'playwright'
import { serveStudio } from './serve-studio.ts'

const PORT = 4693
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
const browser = await chromium.launch()
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
const thrown: string[] = []
page.on('pageerror', (e) => {
  thrown.push(e.message)
})
await page.goto(url('/'))
await page.waitForTimeout(500)
const slug = (await page.evaluate(
  `document.querySelector('[data-bc-go^="/p/"]').dataset.bcGo`,
)) as string
/*
  THE TIMELINE, NOT THE OLD LIST. Since 3b439236c (12 October) the project Activity page draws the office's activity rows through
  the Activity timeline (bc/activity.js) when the ledger is off, which it is: rows are .bcact-item inside [data-act-list], the door
  is .bcact-via, and the filters live in the Filters panel. The category and door filters this suite proves (HQ-ACT-003 to 009)
  did not come across with that change; they are the panel's "What" filter now. Everything is read inside the list, so the
  Happening now rows above it and the Needs attention view are never counted as activity.
*/
await page.goto(url(`${slug}/activity`))
await page.waitForSelector('[data-act-list] .bcact-item')
await page.waitForTimeout(300)
const ROW = '[data-act-list] .bcact-item'
const VIA = '[data-act-list] .bcact-via'
const count = async (): Promise<number> => page.locator(ROW).count()
const all = await count()
check('the project Activity lists real rows', all >= 4, String(all))
check(
  'a row done through ChatGPT says so, as "via ChatGPT"',
  (await page.locator(VIA, { hasText: 'via ChatGPT' }).count()) === 1,
)
check(
  'a row done through Telegram says so',
  (await page.locator(VIA, { hasText: 'via Telegram' }).count()) === 1,
)
check(
  'rows with no known door say nothing about one',
  (await page.locator(ROW).count()) > (await page.locator(VIA).count()),
)
await page.locator('[data-act-panel]').click()
await page.waitForSelector('#bcact-panel:not([hidden])')
const KIND = '#bcact-panel select[data-act-sel="kind"]'
const offered = (await page.locator(`${KIND} option`).allTextContents()).map((t) =>
  t.replace(/\s+/g, ' ').trim(),
)
check(
  'only filters that can match something are offered',
  offered.some((c) => c.startsWith('Calendar')) && !offered.some((c) => c.startsWith('Documents')),
  offered.join(' | '),
)
await page.screenshot({ path: '.out/ux-activity-01.png' })
/* A missing filter is a FAIL line for each check that needed it, never a thirty-second timeout that hides the rest. */
const choose = async (value: string): Promise<boolean> => {
  if ((await page.locator(KIND).count()) !== 1) return false
  await page.locator(KIND).selectOption(value)
  await page.waitForTimeout(250)
  return true
}
const CHIP = '.bcact-active [data-act-clear="kind"]'
check(
  'Integrations shows only rows from ChatGPT, Claude, Telegram, Slack or voice',
  (await choose('integration')) && (await count()) === 2,
  String(await count()),
)
check(
  'and says it is filtering, with a chip that removes it',
  (await page.locator(CHIP, { hasText: 'Integrations' }).count()) === 1,
)
check('Calendar shows only the calendar row', (await choose('calendar')) && (await count()) === 1)
check('Everything brings them back', (await choose('')) && (await count()) === all)
const chipped = (await choose('calendar')) && (await page.locator(CHIP).count()) === 1
if (chipped) {
  await page.locator(CHIP).click()
  await page.waitForTimeout(250)
}
check('and removing the chip brings them back too', chipped && (await count()) === all)
check('no page errors', thrown.length === 0, thrown.join(' | '))
console.log(`\n${String(pass)} passed, ${String(fail)} failed`)
await browser.close()
server.close()
process.exitCode = fail === 0 ? 0 : 1
