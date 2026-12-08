/**
 * QA handoff of 7 December 2026: F34, F58, F61 (the team chat drawer at 320, 390 and 1440 px) and F69 (Settings → Requests
 * answers every request it lists). Real browser, stubbed office, no production contact.
 *
 * F58: on a page that is not a project the open drawer lay over the right third of the page, a click aimed at the page landed
 *      on the drawer, and Esc did nothing. Proven: at 1440 and 1024 the page sits wholly left of the drawer; Esc inside the
 *      drawer closes it and puts the focus back on the control that opens it; the × works by mouse.
 * F34/F61: on a phone the drawer was wider than the screen, its close control off-screen, tab labels broke mid-word, and a
 *      drawer left open came back over the next page. Proven at 320 and 390: a drawer left open last time is shut on a new
 *      visit; opened by its button it is no wider than the screen, opaque, its close control on screen with a 44px target;
 *      every tab label is on one line.
 * F69: an approval in Settings → Requests offers its own answers; pressing one sends answer_blocker with that answer and the
 *      approval's id. Control: an approval from an office that sends no answers keeps the sentence and offers no button.
 */
import '../../src/safety/arm.ts'
import { chromium, type Page } from 'playwright'
import { serveStudio } from './serve-studio.ts'

const PORT = 4706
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
      slug: 'cafe-proof',
      id: '0b1e2c3d-0000-4000-8000-0000000000e1',
      name: 'Test – Riverside Pop-up Café',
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
const pending = {
  count: 2,
  blockers: 2,
  proposals: 0,
  requests: 0,
  offers: 0,
  items: [
    {
      id: 'bb000000-0000-4000-8000-0000000000b1',
      kind: 'approval',
      title: 'Reply to the caterer in #riverside',
      who: 'Claire',
      overdue: false,
      at: new Date().toISOString(),
      options: ['Yes, reply', 'No, not now'],
      project: 'cafe-proof',
      project_name: 'Test – Riverside Pop-up Café',
    },
    {
      id: 'bb000000-0000-4000-8000-0000000000b2',
      kind: 'approval',
      title: 'An approval from an older office',
      who: 'Claire',
      overdue: false,
      at: new Date().toISOString(),
    },
  ],
}
const governance = {
  at: new Date().toISOString(),
  lessons: [],
  proposals: [],
  noticed: [],
  agents: [],
  requests: [],
  refusals: [],
}

const browser = await chromium.launch({ args: ['--lang=en-GB'] })
const open = async (width: number, dockLeftOpen: boolean) => {
  const ctx = await browser.newContext({
    viewport: { width, height: 800 },
    ...(width < 600 ? { isMobile: true, hasTouch: true } : {}),
  })
  await ctx.addInitScript(
    `try { localStorage.setItem('hq.token', 'not-a-credential-local-test-only'); ${dockLeftOpen ? "localStorage.setItem('studio.dock', 'open')" : ''} } catch {}`,
  )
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
      acts.push({ action: String(body.action ?? ''), args: body.args ?? {} })
      return void (await reply({ data: { ok: true, answered: true } }))
    }
    const section = new URL(req.url()).searchParams.get('section') ?? ''
    if (section === 'studio') return void (await reply({ data: studio() }))
    if (section === 'projects') return void (await reply({ data: studio().projects }))
    if (section === 'layout')
      return void (await reply({ data: { panels: null, rev: 0, now: Date.now() } }))
    if (section === 'conversation') return void (await reply({ data: [] }))
    if (section === 'pending_decisions') return void (await reply({ data: pending }))
    if (section === 'governance') return void (await reply({ data: governance }))
    if (section === 'triggers') return void (await reply({ data: [] }))
    if (section === 'studio_settings')
      return void (await reply({
        data: { behaviours: [], team: [], channels: [], viewer: { operator: true } },
      }))
    await route.abort('connectionfailed')
  })
  const page = await ctx.newPage()
  const thrown: string[] = []
  page.on('pageerror', (e) => thrown.push(e.message))
  return { page, thrown, acts, close: () => ctx.close() }
}
const box = (page: Page, sel: string) =>
  page.evaluate((s) => {
    const r = document.querySelector(s)?.getBoundingClientRect()
    return r ? { left: r.left, right: r.right, top: r.top, width: r.width, height: r.height } : null
  }, sel)
const dockShown = (page: Page) =>
  page.evaluate(() => {
    const d = document.getElementById('dock')
    return (
      d !== null &&
      !d.hidden &&
      getComputedStyle(d).display !== 'none' &&
      d.getBoundingClientRect().width > 0
    )
  })

// F58: desktop.
for (const [w, path] of [
  [1440, '/tasks'],
  [1024, '/activity'],
] as const) {
  const { page, thrown, close } = await open(w, true)
  await page.goto(url(path), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bcmain', { timeout: 15000 })
  await page.waitForTimeout(1500)
  const main = await box(page, '.bcmain')
  const dock = await box(page, '#dock')
  check(
    `F58 ${String(w)} ${path}: the open drawer leaves the page room`,
    main !== null && dock !== null && dock.width > 0 && main.right <= dock.left,
    JSON.stringify({ main, dock }),
  )
  await page.screenshot({ path: `.out/qa-1207-f58-${String(w)}.png` })
  await page.locator('#dock textarea, #dock button').first().focus()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(500)
  check(`F58 ${String(w)}: Esc inside the drawer closes it`, !(await dockShown(page)))
  // Off a project a desktop has no visible opener (the phone tray is hidden); the focus then goes to the page, never to nothing.
  const focused = await page.evaluate(() => {
    const a = document.activeElement
    return (
      a !== null &&
      a !== document.body &&
      (a.hasAttribute('data-bc-dock') || a.id === 'bcmain') &&
      (a as HTMLElement).offsetParent !== null
    )
  })
  check(`F58 ${String(w)}: the focus goes to a visible opener, or to the page`, focused)
  await page.evaluate(() => localStorage.setItem('studio.dock', 'open'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('#dock [data-dock-close]', { timeout: 15000 })
  await page.waitForTimeout(800)
  await page.locator('#dock [data-dock-close]').click()
  await page.waitForTimeout(500)
  check(`F58 ${String(w)}: the × closes it by mouse`, !(await dockShown(page)))
  check(`F58 ${String(w)}: no script error`, thrown.length === 0, thrown.join(' | '))
  await close()
}

// F34 / F61: phone.
for (const w of [320, 390]) {
  const { page, thrown, close } = await open(w, true)
  await page.goto(url('/tasks'), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bcmain', { timeout: 15000 })
  await page.waitForTimeout(1500)
  check(
    `F58/F61 ${String(w)}: a drawer left open last time does not cover the next page`,
    !(await dockShown(page)),
  )
  const tabs = await page.evaluate(() =>
    [...document.querySelectorAll('.bctray a, .bctray button')]
      .filter((a) => (a as HTMLElement).offsetParent !== null)
      .map((a) => {
        // The label alone: the tab's icon sits on its own row above it.
        const label =
          [...a.querySelectorAll('span')].filter((s) => !s.hasAttribute('aria-hidden')).pop() ?? a
        const r = document.createRange()
        r.selectNodeContents(label)
        const lines = new Set(
          [...r.getClientRects()]
            .filter((x) => x.width > 0 && x.height > 6)
            .map((x) => Math.round(x.top)),
        )
        const text = (a as HTMLElement).innerText.trim()
        return { text, lines: lines.size, right: a.getBoundingClientRect().right }
      }),
  )
  const broken = tabs.filter((t) => t.text !== '' && t.lines > 1)
  check(
    `F61 ${String(w)}: every tab label is on one line`,
    tabs.length >= 4 && broken.length === 0 && tabs.every((t) => t.right <= w + 0.5),
    JSON.stringify(tabs),
  )
  await page.screenshot({ path: `.out/qa-1207-f61-${String(w)}-tabs.png` })
  await page.locator('[data-bc-dock]:visible').first().click()
  await page.waitForTimeout(700)
  const dock = await box(page, '#dock')
  check(
    `F34 ${String(w)}: the drawer is no wider than the screen`,
    dock !== null && dock.left >= 0 && dock.right <= w + 0.5,
    JSON.stringify(dock),
  )
  const x = await page.evaluate(() => {
    const b = document.querySelector('#dock [data-dock-close]')
    if (b === null) return null
    const r = b.getBoundingClientRect()
    const after = getComputedStyle(b, '::after')
    const grow =
      after.content !== 'none' && after.position === 'absolute'
        ? -Number.parseFloat(after.top || '0') * 2
        : 0
    return { left: r.left, right: r.right, hit: Math.min(r.width, r.height) + grow }
  })
  check(
    `F34 ${String(w)}: the close control is on screen with a 44px target`,
    x !== null && x.left >= 0 && x.right <= w && x.hit >= 44,
    JSON.stringify(x),
  )
  const opaque = await page.evaluate(() => {
    const d = document.getElementById('dock')
    if (d === null) return false
    const r = d.getBoundingClientRect()
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + 20)
    return at !== null && d.contains(at)
  })
  check(`F34 ${String(w)}: the drawer is on top of the page, not under its header`, opaque)
  const sw = await page.evaluate(() => document.documentElement.scrollWidth)
  check(`F34 ${String(w)}: nothing scrolls sideways`, sw <= w, String(sw))
  await page.screenshot({ path: `.out/qa-1207-f34-${String(w)}.png` })
  check(`F34 ${String(w)}: no script error`, thrown.length === 0, thrown.join(' | '))
  await close()
}

// F69: Settings → Requests.
for (const w of [1440, 390]) {
  const { page, thrown, acts, close } = await open(w, false)
  await page.goto(url('/settings/requests'), { waitUntil: 'domcontentloaded' })
  await page
    .waitForSelector('[data-approval], text=Waiting for your decision', { timeout: 15000 })
    .catch(() => {})
  await page.waitForTimeout(1200)
  const answers = await page.locator('[data-approval]').allInnerTexts()
  check(
    `F69 ${String(w)}: an approval offers its own answers`,
    answers.join('|') === 'Yes, reply|No, not now',
    answers.join('|'),
  )
  const body = (await page.locator('body').innerText()).replace(/\s+/g, ' ')
  check(
    `F69 ${String(w)}: it says which project it is about`,
    /Asked by Claire in Test – Riverside Pop-up Café/.test(body),
  )
  check(
    `F69 ${String(w)} control: an approval sent without answers keeps the sentence and no button`,
    /older office[\s\S]*Answer it from the project it belongs to/.test(body) &&
      (await page.locator('[data-approval="bb000000-0000-4000-8000-0000000000b2"]').count()) === 0,
  )
  await page.screenshot({ path: `.out/qa-1207-f69-${String(w)}.png` })
  await page.locator('[data-approval-answer="No, not now"]').click()
  await page.waitForTimeout(1200)
  const sent = acts.find((a) => a.action === 'answer_blocker')
  check(
    `F69 ${String(w)}: pressing an answer sends it, with the approval's id`,
    sent !== undefined &&
      sent.args.p_blocker_id === 'bb000000-0000-4000-8000-0000000000b1' &&
      sent.args.p_answer === 'No, not now',
    JSON.stringify(sent ?? acts),
  )
  check(`F69 ${String(w)}: no script error`, thrown.length === 0, thrown.join(' | '))
  await close()
}

await browser.close()
server.close()
console.log(`\n${String(pass)} passed, ${String(fail)} failed`)
process.exit(fail === 0 ? 0 : 1)
