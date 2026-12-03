/**
 * A message sent and then reloaded at once is not lost (known-problems: "A message sent and reloaded within a second").
 *   ALLOW_PRODUCTION_CHECKS=1 ALLOW_PRODUCTION_WRITES=1 PAGE=https://ai-team-hq.vercel.app npx tsx scripts/p4/send-then-reload.ts
 *
 * Writes ONE chat message, as the second person, into the Sample Office's general chat ("Conversations"). Nothing of Grant's is read
 * or touched. The loop:
 *   1. the second person, signed in, types into the real composer and presses Send
 *   2. the page is reloaded IMMEDIATELY (DELAY_MS, default 0, after the click returns), well inside the one second the
 *      problem names, so a request the browser cancels on unload would be lost
 *   3. the office's canonical row decides: exactly one inbound_commands row with these words, in the second office and
 *      the Personal project
 *   4. the reloaded page, and a brand-new context with empty storage, both show the person's own bubble with these words
 *      (read from the office, not from a copy the page kept)
 * The request's own fate in the first page is recorded too (finished, failed, or cut off by the reload), as evidence.
 */
import '../../src/safety/require-production-writes.ts'
import { type BrowserContext, chromium, type Page } from 'playwright'
import { check, db, ENDPOINT, results, SECOND_OFFICE, secondSession } from './lib.ts'

const BASE = process.env.PAGE ?? 'https://ai-team-hq.vercel.app'
const DELAY_MS = Number(process.env.DELAY_MS ?? '0')
// The Sample Office's general chat (shown as "Conversations"); its old Personal project no longer opens as a route.
const SLUG = process.env.SLUG ?? 'unnamed'
const rows = async (sql: string): Promise<Record<string, unknown>[]> =>
  (await db.execute(sql)).rows as Record<string, unknown>[]
const sleep = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms))

const second = await secondSession()
const personal = String(
  (
    await rows(
      `select project_id::text v from public.projects where office_id = '${SECOND_OFFICE}' and slug = '${SLUG}'`,
    )
  )[0]?.v,
)

const browser = await chromium.launch()
const errors: string[] = []
const open = async (): Promise<{ ctx: BrowserContext; page: Page }> => {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
  })
  // The local page needs to be told where the office is; the deployed page has its own configuration.
  if (BASE.startsWith('http://127.0.0.1'))
    await ctx.addInitScript(`window.HQ_API = ${JSON.stringify(ENDPOINT)}`)
  // Signed in the way session.js stores a session, and only when none is held, so a refreshed one is never overwritten.
  const held = JSON.stringify(
    JSON.stringify({
      access_token: second.access_token,
      refresh_token: second.refresh_token,
      expires_at: second.expires_at,
    }),
  )
  await ctx.addInitScript(
    `try { if (!localStorage.getItem('hq.session')) localStorage.setItem('hq.session', ${held}) } catch {}`,
  )
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 160)))
  return { ctx, page }
}
const adopt = async (_page: Page): Promise<void> => {}
const mineShown = async (page: Page, words: string): Promise<boolean> => {
  await page
    .waitForFunction(
      (w) =>
        Array.from(document.querySelectorAll('.bcsaid--mine')).some((b) =>
          (b as HTMLElement).innerText.includes(w),
        ),
      words,
      { timeout: 60000 },
    )
    .catch(() => null)
  return page.evaluate(
    (w) =>
      Array.from(document.querySelectorAll('.bcsaid--mine')).some((b) =>
        (b as HTMLElement).innerText.includes(w),
      ),
    words,
  )
}

// 1. signed in, the real composer
const { ctx, page } = await open()
await adopt(page)
await page.goto(`${BASE}/p/${SLUG}/chat`, { waitUntil: 'domcontentloaded', timeout: 45000 })
await page.waitForSelector('#bc-say', { timeout: 90000 })
// Ready to write: the office has accepted the session and the history it holds is drawn (a click before that is told
// "read-only", which is the page working, not the problem this probe is about).
await page.waitForSelector('.bcsaid[data-message-id]', { timeout: 60000 }).catch(() => null)
await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => null)
const said = `reload proof ${Date.now().toString(36)}: reply with the single word ok.`
const turn: { sent: boolean; outcome: string } = { sent: false, outcome: 'never sent' }
page.on('request', (r) => {
  if (r.method() === 'POST' && r.url().endsWith('/turn')) {
    turn.sent = true
    turn.outcome = 'in flight at reload'
  }
})
page.on('requestfinished', (r) => {
  if (r.url().endsWith('/turn')) turn.outcome = 'finished'
})
page.on('requestfailed', (r) => {
  if (r.url().endsWith('/turn'))
    turn.outcome = `failed in the page: ${r.failure()?.errorText ?? '?'}`
})
await page.fill('#bc-say', said)
await page.getByRole('button', { name: 'Send', exact: true }).click()
const clickedAt = Date.now()
const afterClick = (await page.evaluate(
  (w) => ({
    mine: Array.from(document.querySelectorAll('.bcsaid--mine')).some((b) =>
      (b as HTMLElement).innerText.includes(w),
    ),
    refused:
      (document.querySelector('[data-bc-sayform]') as HTMLElement | null)?.innerText.match(
        /read-only[^\n]*|Say something first/,
      )?.[0] ?? '',
  }),
  said,
)) as { mine: boolean; refused: string }
console.log(
  `   after Send, before the reload: own bubble shown ${afterClick.mine}; refusal "${afterClick.refused}"`,
)
check(
  '1. the click was accepted (the page showed the message and refused nothing)',
  afterClick.mine && afterClick.refused === '',
)

// 2. reload at once
if (DELAY_MS > 0) await page.waitForTimeout(DELAY_MS)
const clickedToReload = Date.now()
const gap = clickedToReload - clickedAt
await page.reload({ waitUntil: 'domcontentloaded' })
console.log(
  `   reload began ${gap} ms after the click returned; the request in the first page: ${turn.outcome}`,
)
check('2. the page sent the message before the reload began', turn.sent, turn.outcome)

// 3. the office's own row
const quoted = said.replace(/'/g, "''")
let found: Record<string, unknown>[] = []
for (let i = 0; i < 40 && found.length === 0; i++) {
  await sleep(1500)
  found = await rows(
    `select command_id::text cmd, office_id::text off, project_id::text proj from public.inbound_commands where instruction = '${quoted}'`,
  )
}
check(
  '3. the office recorded the message despite the reload',
  found.length >= 1,
  `${found.length} row(s), ${Math.round((Date.now() - clickedToReload) / 1000)} s`,
)
check('3. ...exactly once', found.length === 1)
check(
  "3. ...in the second person's office and project",
  found[0]?.off === SECOND_OFFICE && found[0]?.proj === personal,
)

// 4. the reloaded page, and a fresh context, show it from the office
await page.waitForSelector('#bc-say', { timeout: 90000 })
check('4. the reloaded page shows the message', await mineShown(page, said))
const fresh = await open()
await adopt(fresh.page)
await fresh.page.goto(`${BASE}/p/${SLUG}/chat`, { waitUntil: 'domcontentloaded', timeout: 45000 })
await fresh.page.waitForSelector('#bc-say', { timeout: 90000 })
check('4. a brand-new context with empty storage shows it too', await mineShown(fresh.page, said))
check('4. zero page errors', errors.length === 0, JSON.stringify([...new Set(errors)].slice(0, 3)))
await fresh.page.screenshot({ path: '.out/send-then-reload.png' }).catch(() => null)

await ctx.close()
await fresh.ctx.close()
await browser.close()
const failed = results.filter((r) => !r.ok)
console.log(
  `\n${results.length - failed.length}/${results.length} ok${failed.length === 0 ? '' : ` — FAILED: ${failed.map((f) => f.what).join(' | ')}`}`,
)
process.exitCode = failed.length === 0 ? 0 : 1
