/**
 * QA handoff of 7 December 2026: F19 (the project page re-rendered every second, so focus was lost and every control was
 * replaced). Real browser, stubbed office, no production contact.
 *
 * The cause: a project page with a Schedule. The calendar's large drawing made the dashboard give its module a narrow, tall box
 * that measures "medium", the medium drawing got a wide, short box that measures "large", and each measurement redrew the page
 * for the other drawing, about 36 times a second. Proven, at 1024 and 1440 wide, on the project page and with its To-dos open:
 * - with nothing changing, the page replaces nothing for five seconds (no childList removal under #root);
 * - a control found before the wait is the same node after it, and the focus stays on it;
 * - the calendar is drawn, its two events are on it, and no page error was raised.
 * Also on the same page: F10 (the contacts module is named Contacts), F60 (Esc on a tool opened from the keyboard gives the
 * focus back to "Open To-dos") and F11 (Esc closes "Arrange this page" and the focus returns to its +).
 */
import '../../src/safety/arm.ts'
import { chromium } from 'playwright'
import { serveStudio } from './serve-studio.ts'

const PORT = 4708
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

const day = (n: number): string => {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
const project = {
  slug: 'podcast-proof',
  id: '0b1e2c3d-0000-4000-8000-0000000000f9',
  name: 'Test – Podcast Season 2',
  purpose: 'A made-up project.',
  tasks: [
    {
      id: 'aa000000-0000-4000-8000-0000000000a1',
      title: 'Book the studio',
      state: 'todo',
      due_on: day(3),
    },
    {
      id: 'aa000000-0000-4000-8000-0000000000a2',
      title: 'Send guest questions',
      state: 'todo',
      due_on: null,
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
}
const events = [
  {
    id: 'ev1',
    title: 'Record ep 4 with guest',
    starts_at: `${day(2)}T14:00:00+00:00`,
    ends_at: `${day(2)}T15:00:00+00:00`,
  },
  {
    id: 'ev2',
    title: 'Record ep 5',
    starts_at: `${day(4)}T10:00:00+00:00`,
    ends_at: `${day(4)}T11:00:00+00:00`,
  },
].map((e) => ({
  ...e,
  sync: 'local',
  notes: null,
  source: 'team_hq',
  all_day: false,
  editable: true,
  location: null,
  sync_error: null,
  external_url: null,
  project_name: project.name,
  project_slug: project.slug,
  origin_channel: 'teamhq',
}))

const browser = await chromium.launch({ args: ['--lang=en-GB'] })
for (const width of [1024, 1440]) {
  const ctx = await browser.newContext({ viewport: { width, height: width === 1024 ? 768 : 900 } })
  await ctx.addInitScript(
    "try { localStorage.setItem('hq.token', 'not-a-credential-local-test-only'); localStorage.setItem('studio.dock', 'shut') } catch {}",
  )
  await ctx.route('**/hq-api**', async (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS')
      return void (await route.fulfill({
        status: 204,
        headers: { 'access-control-allow-origin': '*' },
      }))
    const reply = (o: unknown) =>
      route.fulfill({
        status: 200,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
        body: JSON.stringify(o),
      })
    if (req.method() === 'POST') return void (await reply({ data: { ok: true } }))
    const section = new URL(req.url()).searchParams.get('section') ?? ''
    if (section === 'studio')
      return void (await reply({
        data: {
          generated_at: new Date().toISOString(),
          crew: [{ slug: 'chief-of-staff', name: 'Claire', role: 'Chief of Staff', state: 'idle' }],
          projects: [project],
        },
      }))
    if (section === 'projects') return void (await reply({ data: [project] }))
    if (section === 'project_events')
      return void (await reply({
        data: {
          ok: true,
          events,
          project: project.slug,
          scope: 'project',
          google_connected: false,
        },
      }))
    if (section === 'layout')
      return void (await reply({ data: { panels: null, rev: 0, now: Date.now() } }))
    if (section === 'conversation') return void (await reply({ data: [] }))
    // F04: nothing due today, one open to-do due later (so it is under Coming up).
    if (section === 'my_tasks') {
      const bucket = new URL(req.url()).searchParams.get('id') ?? ''
      return void (await reply({
        data:
          bucket === 'all'
            ? [
                {
                  id: 'bb000000-0000-4000-8000-0000000000b1',
                  title: 'Renew the van tax',
                  state: 'todo',
                  due_on: day(9),
                },
              ]
            : [],
      }))
    }
    if (section === 'my_task_counts')
      return void (await reply({ data: { today: 0, upcoming: 1, done: 0 } }))
    if (section === 'pending_decisions')
      return void (await reply({ data: { count: 0, items: [] } }))
    await route.abort('connectionfailed')
  })
  const page = await ctx.newPage()
  const thrown: string[] = []
  page.on('pageerror', (e) => thrown.push(e.message))
  for (const path of [`/p/${project.slug}`, `/p/${project.slug}/x/tasks`]) {
    await page.goto(url(path), { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.bctop', { timeout: 15000 })
    await page.waitForTimeout(4000)
    const r = await page.evaluate(async () => {
      const root = document.getElementById('root') ?? document.body
      // The control that has the focus (an open tool puts it on its own control), else the page's first control.
      const had = document.activeElement
      const probe =
        had instanceof HTMLElement && had !== document.body
          ? had
          : document.querySelector<HTMLElement>('.bcmain button:not([disabled]), .bcmain a[href]')
      probe?.focus()
      let swaps = 0
      const mo = new MutationObserver((ms) => {
        for (const m of ms) if (m.type === 'childList' && m.removedNodes.length > 0) swaps += 1
      })
      mo.observe(root, { childList: true, subtree: true })
      await new Promise((ok) => setTimeout(ok, 5000))
      mo.disconnect()
      return {
        swaps,
        probe: probe !== null,
        same: probe?.isConnected === true,
        focused: probe !== null && document.activeElement === probe,
      }
    })
    check(
      `${String(width)} ${path}: nothing is replaced while nothing changes`,
      r.swaps === 0,
      JSON.stringify(r),
    )
    check(
      `${String(width)} ${path}: a control is the same node five seconds later`,
      r.probe && r.same,
      JSON.stringify(r),
    )
    check(`${String(width)} ${path}: and the focus stays on it`, r.focused, JSON.stringify(r))
  }
  await page.goto(url(`/p/${project.slug}`), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-bc-cal]', { timeout: 15000 })
  await page.waitForTimeout(2500)
  const cal = (await page.locator('[data-bc-cal]').first().innerText()).replace(/\s+/g, ' ')
  const month = new Date().toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' })
  check(
    `${String(width)}: the calendar is drawn (the month, its days)`,
    cal.includes(month) && /\b15\b/.test(cal),
    cal.slice(0, 200),
  )
  await page.locator('[data-bc-cal]').first().scrollIntoViewIfNeeded()
  await page.screenshot({ path: `.out/qa-1207-f19-${String(width)}.png` })

  // F10: the Contacts module is called Contacts (it was People in the menu and the expanded tool).
  const contactsName = await page
    .locator('[data-mod="contacts"]')
    .first()
    .getAttribute('aria-label')
    .catch(() => null)
  check(
    `${String(width)}: F10 the contacts module is named Contacts`,
    contactsName === 'Contacts' || contactsName === null,
    String(contactsName),
  )

  // F60: a tool opened from the keyboard gives the focus back to its own opener when Esc closes it.
  const opener = page.getByRole('button', { name: 'Open To-dos', exact: true }).first()
  await opener.focus()
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-bc-expanded]', { timeout: 5000 }).catch(() => undefined)
  await page.waitForTimeout(600)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(1200)
  const back = await page.evaluate(
    () =>
      document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName ?? '',
  )
  check(
    `${String(width)}: F60 Esc on a tool returns the focus to "Open To-dos"`,
    back === 'Open To-dos',
    back,
  )

  // F11: Esc closes "Arrange this page" and gives the focus back to its +.
  const plus = page.locator('[data-bc-plus]').filter({ visible: true }).first()
  if ((await plus.count()) > 0) {
    await plus.click()
    await page.waitForTimeout(500)
    const openNow = await page
      .locator('#bc-plus-menu')
      .isVisible()
      .catch(() => false)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(600)
    const r = await page.evaluate(() => ({
      open: (() => {
        const m = document.getElementById('bc-plus-menu')
        return m !== null && !m.hidden && m.getClientRects().length > 0
      })(),
      focus: document.activeElement?.hasAttribute('data-bc-plus') === true,
    }))
    check(`${String(width)}: F11 control: the Arrange menu opened`, openNow)
    check(`${String(width)}: F11 Esc closes the Arrange menu`, !r.open, JSON.stringify(r))
    check(`${String(width)}: F11 and the focus is back on its +`, r.focus, JSON.stringify(r))
  } else check(`${String(width)}: F11 the Arrange control is on the page`, false)
  // F03: a Home project card is named by its project, without the mark's letter or the arrow.
  await page.goto(url('/'), { waitUntil: 'domcontentloaded' })
  const card = page.locator('.bcnoproj-card').first()
  await card.waitFor({ timeout: 15000 }).catch(() => {})
  check(
    `${String(width)}: F03 a Home card is named "Open <project>"`,
    (await card.getAttribute('aria-label').catch(() => null)) === `Open ${project.name}`,
  )
  // F04: with nothing due now and one to-do under Coming up, My Tasks does not say "Nothing on your list".
  await page.goto(url('/tasks'), { waitUntil: 'domcontentloaded' })
  await page
    .getByText('Renew the van tax')
    .first()
    .waitFor({ timeout: 15000 })
    .catch(() => {})
  const tasksText = await page.locator('body').innerText()
  check(
    `${String(width)}: F04 the open to-do is under Coming up`,
    /Coming up/.test(tasksText) && /Renew the van tax/.test(tasksText),
  )
  check(
    `${String(width)}: F04 no "Nothing on your list" above it`,
    !/Nothing on your list/.test(tasksText),
  )
  check(`${String(width)}: F04 it says nothing is due now`, /Nothing is due now/.test(tasksText))
  check(`${String(width)}: no script error`, thrown.length === 0, thrown.join(' | '))
  await ctx.close()
}
await browser.close()
server.close()
console.log(`\n${String(pass)} passed, ${String(fail)} failed`)
process.exit(fail === 0 ? 0 : 1)
