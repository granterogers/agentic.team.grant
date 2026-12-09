/**
 * QA handoff of 7 December 2026: F57 (My Tasks: stopping and removing a reminder, and the clock its times are written on).
 * Real browser, stubbed office, no production contact.
 *
 * The finding: "Stop repeating" asked for a second press, the reminders section was redrawn before the second press landed,
 * the fresh button knew nothing, and the reminder kept firing with no word said. The list also printed 07:00 for a reminder the
 * chat had confirmed as 09:00 (Europe/Athens), because it used the browser's clock.
 *
 * Proven, with the browser on Cape Verde time (UTC-1) and the office on Athens time (UTC+2):
 * - ONE press of Stop repeating sends reminder_series_stop for that reminder, the series leaves the list, and a toast says what
 *   was stopped and offers Undo; Undo sends task_state back to todo for the same reminder and the series is listed again.
 * - Remove's first press survives a redraw: after the list is drawn again, the new button still says "Press again to remove",
 *   and pressing it sends my_task_delete. The first press is also said to a screen reader.
 * - Every reminder time is on the office's clock (09:00, not the browser's 06:00), and the zone is named once.
 * - Control: an office that sends no zone keeps the browser's clock and names no zone.
 * - On a phone (390) the toast is on screen and its Undo is a 44px target.
 */
import '../../src/safety/arm.ts'
import { chromium } from 'playwright'
import { serveStudio } from './serve-studio.ts'

const PORT = 4707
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

const today = new Date().toISOString().slice(0, 10)
const studio = () => ({
  generated_at: new Date().toISOString(),
  crew: [{ slug: 'chief-of-staff', name: 'Claire', role: 'Chief of Staff', state: 'idle' }],
  projects: [],
})

const browser = await chromium.launch({ args: ['--lang=en-GB'] })
const open = async (width: number, officeZone: string | null) => {
  const ctx = await browser.newContext({
    viewport: { width, height: 860 },
    timezoneId: 'Atlantic/Cape_Verde',
    ...(width < 600 ? { isMobile: true, hasTouch: true } : {}),
  })
  await ctx.addInitScript(
    "try { localStorage.setItem('hq.token', 'not-a-credential-local-test-only'); localStorage.setItem('studio.dock', 'shut') } catch {}",
  )
  const zone = officeZone === null ? {} : { zone: officeZone }
  // The office's state: a series is listed until it is stopped and again once it is put back; a removed to-do is gone.
  const office = { seriesOpen: true, removed: false }
  const rows = () => [
    ...(office.removed
      ? []
      : [
          {
            id: 'aa000000-0000-4000-8000-0000000000t1',
            title: 'Water the plants',
            state: 'todo',
            due_on: today,
            ...zone,
          },
        ]),
    ...(office.seriesOpen
      ? [
          {
            id: 'aa000000-0000-4000-8000-0000000000s1',
            title: 'Weekly call with Ana',
            state: 'todo',
            due_on: null,
            remind_at: '2026-12-14T07:00:00Z',
            repeats: { series: true, every: '7 days' },
            ...zone,
          },
        ]
      : []),
  ]
  const acts: { action: string; args: Record<string, unknown> }[] = []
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
    if (req.method() === 'POST') {
      const body = JSON.parse(req.postData() ?? '{}') as {
        action?: string
        args?: Record<string, unknown>
      }
      const action = String(body.action ?? '')
      acts.push({ action, args: body.args ?? {} })
      if (action === 'reminder_series_stop') office.seriesOpen = false
      if (action === 'task_state' && body.args?.p_state === 'todo') office.seriesOpen = true
      if (action === 'my_task_delete') office.removed = true
      return void (await reply({ data: { ok: true } }))
    }
    const q = new URL(req.url()).searchParams
    const section = q.get('section') ?? ''
    if (section === 'studio') return void (await reply({ data: studio() }))
    if (section === 'projects') return void (await reply({ data: [] }))
    if (section === 'my_tasks') {
      const bucket = q.get('id') ?? 'all'
      if (bucket === 'done') return void (await reply({ data: [] }))
      // Today lists the dated to-do; "all" lists the series too, so it is drawn under Repeating reminders.
      const list = bucket === 'all' ? rows() : rows().filter((r) => r.due_on === today)
      return void (await reply({ data: list }))
    }
    if (section === 'my_task_counts')
      return void (await reply({
        data: { today: office.removed ? 0 : 1, overdue: 0, upcoming: 0, all: rows().length },
      }))
    if (section === 'layout')
      return void (await reply({ data: { panels: null, rev: 0, now: Date.now() } }))
    if (section === 'conversation') return void (await reply({ data: [] }))
    if (section === 'pending_decisions')
      return void (await reply({ data: { count: 0, items: [] } }))
    await route.abort('connectionfailed')
  })
  const page = await ctx.newPage()
  const thrown: string[] = []
  page.on('pageerror', (e) => thrown.push(e.message))
  await page.goto(url('/tasks'), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-bc-series-list], [data-bc-mytaskremove]', { timeout: 15000 })
  await page.waitForTimeout(1200)
  return { page, thrown, acts, close: () => ctx.close() }
}

// Desktop, with the office's zone.
{
  const { page, thrown, acts, close } = await open(1440, 'Europe/Athens')
  const blurb = (
    await page
      .locator('[data-bc-series-list]')
      .evaluate((el) => el.previousElementSibling?.textContent ?? '')
  ).replace(/\s+/g, ' ')
  check(
    'the zone is named once, above the reminders',
    /Times are shown in Athens time, the clock they fire on\./.test(blurb),
    blurb,
  )
  const meta = (await page.locator('[data-bc-series-list] .bcitemmeta').first().textContent()) ?? ''
  check(
    'the reminder time is on the office clock (09:00), not the browser clock (06:00)',
    /09:00/.test(meta) && !/06:00/.test(meta),
    meta,
  )
  await page.screenshot({ path: '.out/qa-1207-f57-list.png' })

  // Remove: arm it, redraw, press the NEW button.
  const remove = page.locator('[data-bc-mytaskremove]').first()
  await remove.evaluate((el) => {
    ;(el as HTMLElement & { _old?: boolean })._old = true
  })
  await remove.click()
  check(
    'Remove asks for a second press',
    ((await remove.textContent()) ?? '').includes('Press again to remove'),
  )
  await page.waitForTimeout(200)
  const said = (await page.locator('#bc-announce').textContent()) ?? ''
  check('the second press is asked for out loud as well', /Press Remove again/.test(said), said)

  // Stop repeating: ONE press (this also redraws the list).
  const before = acts.length
  await page.locator('[data-bc-mystopseries]').first().click()
  await page.waitForSelector('.bcundotoast', { timeout: 5000 })
  const stopped = acts.slice(before).filter((a) => a.action === 'reminder_series_stop')
  check(
    'one press of Stop repeating stops that reminder',
    stopped.length === 1 && stopped[0]?.args.p_task_id === 'aa000000-0000-4000-8000-0000000000s1',
    JSON.stringify(acts.slice(before)),
  )
  await page.waitForTimeout(600)
  check(
    'the stopped reminder leaves the list',
    (await page.locator('[data-bc-series-list]').count()) === 0,
  )
  const toast = (await page.locator('.bcundotoast').textContent()) ?? ''
  check(
    'the toast says what was stopped',
    toast.includes('Stopped repeating “Weekly call with Ana”.'),
    toast,
  )
  check(
    'the toast offers Undo',
    (await page.locator('.bcundotoast button', { hasText: 'Undo' }).count()) === 1,
  )
  await page.screenshot({ path: '.out/qa-1207-f57-stopped.png' })

  // Remove survived the redraw the stop caused.
  const fresh = page.locator('[data-bc-mytaskremove]').first()
  const isNew = await fresh.evaluate((el) => (el as HTMLElement & { _old?: boolean })._old !== true)
  check('the list was drawn again (a new Remove button)', isNew)
  check(
    'the new Remove button still waits for its second press',
    ((await fresh.textContent()) ?? '').includes('Press again to remove'),
    (await fresh.textContent()) ?? '',
  )
  const b2 = acts.length
  await fresh.click()
  await page.waitForTimeout(800)
  check(
    'the second press after the redraw removes it',
    acts
      .slice(b2)
      .some(
        (a) =>
          a.action === 'my_task_delete' &&
          a.args.p_task_id === 'aa000000-0000-4000-8000-0000000000t1',
      ),
    JSON.stringify(acts.slice(b2)),
  )

  // Undo puts the series back.
  const b3 = acts.length
  await page.locator('.bcundotoast button', { hasText: 'Undo' }).click()
  await page.waitForFunction(
    () => document.querySelector('.bcundotoast')?.textContent?.includes('Put back.') === true,
    null,
    { timeout: 5000 },
  )
  check(
    'Undo puts that reminder back',
    acts
      .slice(b3)
      .some(
        (a) =>
          a.action === 'task_state' &&
          a.args.p_task_id === 'aa000000-0000-4000-8000-0000000000s1' &&
          a.args.p_state === 'todo',
      ),
    JSON.stringify(acts.slice(b3)),
  )
  await page.waitForTimeout(600)
  check(
    'the reminder is listed again after Undo',
    (await page
      .locator('[data-bc-series-list] .bcitemtitle', { hasText: 'Weekly call with Ana' })
      .count()) === 1,
  )
  check('desktop: no script error', thrown.length === 0, thrown.join(' | '))
  await close()
}

// An office on UTC: the zone has no city, so it is said as written ("UTC", not "UTC time"), and 07:00Z is 07:00.
{
  const { page, thrown, close } = await open(1440, 'UTC')
  const blurb = (
    await page
      .locator('[data-bc-series-list]')
      .evaluate((el) => el.previousElementSibling?.textContent ?? '')
  ).replace(/\s+/g, ' ')
  check(
    'UTC office: the zone is said as "UTC"',
    /Times are shown in UTC, the clock they fire on\./.test(blurb),
    blurb,
  )
  const meta = (await page.locator('[data-bc-series-list] .bcitemmeta').first().textContent()) ?? ''
  check('UTC office: the time is 07:00', /07:00/.test(meta), meta)
  check('UTC office: no script error', thrown.length === 0, thrown.join(' | '))
  await close()
}

// Control: an office that sends no zone.
{
  const { page, thrown, close } = await open(1440, null)
  const blurb = (
    await page
      .locator('[data-bc-series-list]')
      .evaluate((el) => el.previousElementSibling?.textContent ?? '')
  ).replace(/\s+/g, ' ')
  check('control: no zone sent, no zone named', !/Times are/.test(blurb), blurb)
  const meta = (await page.locator('[data-bc-series-list] .bcitemmeta').first().textContent()) ?? ''
  check('control: no zone sent, the browser clock is kept (06:00)', /06:00/.test(meta), meta)
  check('control: no script error', thrown.length === 0, thrown.join(' | '))
  await close()
}

// Phone.
{
  const { page, thrown, close } = await open(390, 'Europe/Athens')
  await page.locator('[data-bc-mystopseries]').first().click()
  await page.waitForSelector('.bcundotoast', { timeout: 5000 })
  const r = await page.locator('.bcundotoast').evaluate((el) => {
    const b = el.getBoundingClientRect()
    return {
      left: b.left,
      right: b.right,
      top: b.top,
      bottom: b.bottom,
      vw: innerWidth,
      vh: innerHeight,
    }
  })
  check(
    'phone: the toast is wholly on screen',
    r.left >= 0 && r.right <= r.vw && r.top >= 0 && r.bottom <= r.vh,
    JSON.stringify(r),
  )
  const h = await page
    .locator('.bcundotoast button')
    .evaluate((el) => el.getBoundingClientRect().height)
  check('phone: Undo is a 44px target', h >= 44, String(h))
  const tray = await page
    .locator('.bctray')
    .first()
    .evaluate((el) => el.getBoundingClientRect().top)
    .catch(() => null)
  check(
    'phone: the toast sits above the tab bar, not over it',
    tray !== null && r.bottom <= tray,
    JSON.stringify({ toastBottom: r.bottom, trayTop: tray }),
  )
  await page.screenshot({ path: '.out/qa-1207-f57-phone.png' })
  check('phone: no script error', thrown.length === 0, thrown.join(' | '))
  await close()
}

await browser.close()
server.close()
console.log(`\n${String(pass)} passed, ${String(fail)} failed`)
process.exit(fail === 0 ? 0 : 1)
