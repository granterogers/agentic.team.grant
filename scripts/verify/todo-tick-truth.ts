/*
 * A TICK, AND ITS UNDO, SHOW WHAT THE OFFICE HOLDS.
 *
 *   npm run verify:todo-tick-truth
 *
 * Cowork session, 7 December 2026 (F13, F14). On a project's To-dos:
 *   - ticking a to-do said "Done." and offered Undo, but the count stayed 0/1 and the Card Table card stayed in Not started;
 *   - pressing Undo then DREW the task as done (struck through, 1/1, card in Done), while the office held it NOT done.
 * The screen showed the opposite of the saved state.
 *
 * Fake office throughout: every request to the gateway is answered here, from one task whose state follows the writes, so
 * nothing reaches any office. After each press the check reads three places, which must all agree with the office:
 * the row's checkbox, the list's done count, and the card's column on the Card Table.
 */
import '../../src/safety/arm.ts'
import { chromium, type Page } from 'playwright'
import { serveStudio } from './serve-studio.ts'

const PORT = 4698
const server = await serveStudio(PORT)
const url = (p: string): string => `http://127.0.0.1:${String(PORT)}${p}`
const SLUG = 'tick-truth'
/* How long the fake office takes to answer the full read once the page has loaded (the first load answers at once). */
let STUDIO_MS = 0
const TASK = '0b1e2c3d-0000-4000-8000-000000000001'

let pass = 0
let fail = 0
const check = (what: string, ok: boolean, detail = ''): void => {
  if (ok) {
    pass += 1
    console.log(`ok    ${what}`)
  } else {
    fail += 1
    console.log(`FAIL  ${what}${detail === '' ? '' : `\n        ${detail}`}`)
  }
}

/* What the office holds. Reads answer from it; writes change it. */
const office = { state: 'todo' as 'todo' | 'done', reads: 0 }
const payload = () => ({
  generated_at: new Date().toISOString(),
  crew: [{ slug: 'chief-of-staff', name: 'Claire', role: 'Chief of Staff', state: 'idle' }],
  projects: [
    {
      slug: SLUG,
      id: '0b1e2c3d-0000-4000-8000-0000000000aa',
      name: 'Tick truth',
      purpose: 'A made-up project.',
      tasks: [
        {
          id: TASK,
          title: 'Chase the caterers',
          state: office.state,
          state_raw: office.state,
          parent: null,
          milestone: false,
          created_at: '2026-12-01T09:00:00Z',
        },
      ],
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

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
await ctx.addInitScript(
  `try { localStorage.setItem('hq.token', 'not-a-credential-local-test-only') } catch {}`,
)
await ctx.route('**/turn**', (r) => r.abort('connectionfailed'))
await ctx.route('**/hq-api**', async (route) => {
  const req = route.request()
  if (req.method() === 'OPTIONS') {
    await route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } })
    return
  }
  const body = req.postData() ?? ''
  const json = (o: unknown) =>
    route.fulfill({
      status: 200,
      headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
      body: JSON.stringify(o),
    })
  if (!body.includes('"action"')) {
    const section = new URL(req.url()).searchParams.get('section') ?? ''
    if (section === 'studio' || section === 'projects') {
      office.reads += 1
      /*
        The answer is computed NOW, then delivered after the office's real delay: the studio read takes 8 to 10 seconds on
        the real office and the project list about two. That delay is the defect's whole premise, so the fake keeps it
        (scaled down). The project list carries no tasks, exactly as app.hq_projects does not.
      */
      const p = payload()
      const data = section === 'studio' ? p : p.projects.map(({ tasks: _t, ...rest }) => rest)
      await new Promise((ok) => setTimeout(ok, section === 'studio' ? STUDIO_MS : 300))
      await json({ data })
      return
    }
    if (section === 'layout') {
      await json({ data: { panels: null, rev: 0, now: Date.now() } })
      return
    }
    await route.abort('connectionfailed')
    return
  }
  const parsed = JSON.parse(body) as { action?: string; args?: { p_state?: string } }
  if (parsed.action === 'task_state') {
    office.state = parsed.args?.p_state === 'done' ? 'done' : 'todo'
    await json({ result: { ok: true, undo: 'undo-1', kind: 'task_state' } })
    return
  }
  if (parsed.action === 'undo') {
    office.state = office.state === 'done' ? 'todo' : 'done'
    await json({ result: { ok: true } })
    return
  }
  await json({ result: { ok: true } })
})

const page: Page = await ctx.newPage()
const errors: string[] = []
page.on('pageerror', (e) => errors.push(e.message))

/* What the screen says: the row's box, and the board card's column. */
const boxTicked = async (): Promise<boolean | null> =>
  (await page.evaluate(
    `(() => { const c = document.querySelector('[data-bc-tick="${TASK}"]'); return c === null ? null : c.checked })()`,
  )) as boolean | null
const settle = async (): Promise<void> => {
  // A refresh is a read; wait for the page to have asked and drawn.
  await page.waitForTimeout(1500)
}

await page.goto(url(`/p/${SLUG}/tasks`), { waitUntil: 'domcontentloaded' })
await page.waitForSelector(`[data-bc-tick="${TASK}"]`, { timeout: 15000 })
check('the to-do is drawn not done, as the office holds it', (await boxTicked()) === false)
STUDIO_MS = 3000

// ---- tick ----
await page.locator(`[data-bc-tick="${TASK}"]`).check()
await page.waitForTimeout(600)
check(
  'the to-do is still drawn while the refresh is in flight (not swapped for a task-less row)',
  (await boxTicked()) !== null,
  String(await boxTicked()),
)
await settle()
check('the office holds it done after the tick', office.state === 'done', office.state)
check(
  'the box shows done after the tick (F13)',
  (await boxTicked()) === true,
  String(await boxTicked()),
)
const countAfterTick =
  (await page.locator('.bcmain').innerText()).match(/\b(\d+)\s*\/\s*(\d+)\b/)?.[0] ?? ''
check(
  'the count reads 1/1 after the tick (F13)',
  countAfterTick.replace(/\s/g, '') === '1/1',
  countAfterTick,
)

// ---- undo ----
const undo = page.locator('[data-undo]')
const offered = (await undo.count()) > 0 && (await undo.isVisible())
check('Undo is offered after the tick', offered)
if (offered) {
  await undo.click()
  // The tick's refresh was computed while the task was done and lands during this wait; the Undo's lands after it.
  await settle()
  check('the office holds it not done after Undo', office.state === 'todo', office.state)
  check(
    'the box shows NOT done once the older read has landed (F14)',
    (await boxTicked()) === false,
    String(await boxTicked()),
  )
  const countMid =
    (await page.locator('.bcmain').innerText()).match(/\b(\d+)\s*\/\s*(\d+)\b/)?.[0] ?? ''
  check(
    'the count reads 0/1 once the older read has landed (F14)',
    countMid.replace(/\s/g, '') === '0/1',
    countMid,
  )
  await page.waitForTimeout(3000)
  check(
    'the box shows NOT done after Undo, matching the office (F14)',
    (await boxTicked()) === false,
    String(await boxTicked()),
  )
  const countAfterUndo =
    (await page.locator('.bcmain').innerText()).match(/\b(\d+)\s*\/\s*(\d+)\b/)?.[0] ?? ''
  check(
    'the count reads 0/1 after Undo (F14)',
    countAfterUndo.replace(/\s/g, '') === '0/1',
    countAfterUndo,
  )
}

// ---- the Card Table agrees ----
await page.goto(url(`/p/${SLUG}/board`), { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(1500)
const column = (await page.evaluate(`(() => {
  const card = [...document.querySelectorAll('.bcmain *')].find((n) => n.children.length === 0 && /Chase the caterers/.test(n.textContent ?? ''))
  const col = card?.closest('[data-bc-col], [data-stage], section, .bccol')
  return col === null || col === undefined ? '' : (col.getAttribute('data-bc-col') ?? col.getAttribute('data-stage') ?? col.querySelector('h2,h3,header')?.textContent ?? '')
})()`)) as string
check(
  'the Card Table shows the card where the office holds it (not done)',
  !/done/i.test(column),
  column,
)

check('no page error', errors.length === 0, errors.join(' | '))
console.log(
  `\n${String(pass)} passed, ${String(fail)} failed (office reads: ${String(office.reads)})`,
)
await browser.close()
server.close()
process.exitCode = fail === 0 ? 0 : 1
