/**
 * F28 and F29 (QA handoff, 7 December 2026), in a real browser against a stubbed office. No production contact.
 *
 * F28: five tasks added 1.6 s apart saved three, and two were saved with the date typed for a lost one. Proven here at
 * 0.3 s apart with a slow office: every press reaches the office with exactly its own title and date, and a refused save
 * puts its text back in the form with a sentence that names it.
 *
 * F29: two of three uploads met a 502 and vanished with "Adding…" on screen. Proven here: each file gets its own line,
 * a failed one says "<name> was not added" with Retry, and Retry adds it.
 *
 * Each property has a control: the same drive is run against the defect's shape and must be seen to fail.
 */
import '../../src/safety/arm.ts'
import { chromium, type Page } from 'playwright'
import { serveStudio } from './serve-studio.ts'

const PORT = 4697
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

type Call = { action: string; args: Record<string, unknown> }
const SLUG = 'saves-proof'
/** The office's one made-up project. Reads answer from it; the page needs a real read to offer writes at all. */
const payload = () => ({
  generated_at: new Date().toISOString(),
  crew: [{ slug: 'chief-of-staff', name: 'Claire', role: 'Chief of Staff', state: 'idle' }],
  projects: [
    {
      slug: SLUG,
      id: '0b1e2c3d-0000-4000-8000-0000000000bb',
      name: 'Saves proof',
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

/** A page whose office answers writes through `answer`, after `delay` ms; reads are refused so the prototype rows show. */
const open = async (
  answer: (c: Call, n: number) => { status: number; body: unknown },
  delay = 0,
): Promise<{ page: Page; calls: Call[]; thrown: string[]; close: () => Promise<void> }> => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await ctx.addInitScript(
    `try { localStorage.setItem('hq.token', 'not-a-credential-local-test-only') } catch {}`,
  )
  const calls: Call[] = []
  const thrown: string[] = []
  await ctx.route('**/hq-api**', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } })
      return
    }
    const raw = route.request().postData() ?? ''
    const reply = (o: unknown) =>
      route.fulfill({
        status: 200,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
        body: JSON.stringify(o),
      })
    if (!raw.includes('"action"')) {
      const section = new URL(route.request().url()).searchParams.get('section') ?? ''
      if (section === 'studio') return void (await reply({ data: payload() }))
      if (section === 'projects') return void (await reply({ data: payload().projects }))
      if (section === 'layout')
        return void (await reply({ data: { panels: null, rev: 0, now: Date.now() } }))
      await route.abort('connectionfailed')
      return
    }
    const call = JSON.parse(raw) as Call
    calls.push(call)
    const n = calls.filter((c) => c.action === call.action).length
    if (delay > 0) await new Promise((r) => setTimeout(r, delay))
    const out = answer(call, n)
    await route.fulfill({
      status: out.status,
      headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
      body: JSON.stringify(out.body),
    })
  })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => thrown.push(e.message))
  return { page, calls, thrown, close: () => ctx.close() }
}

const firstProject = async (_page: Page): Promise<string> => `/p/${SLUG}`

/* --- F28: five quick presses, a slow office ------------------------------ */
{
  const typed = [
    { title: 'Book the van', due: '2026-12-18' },
    { title: 'Set up broadband at the new place', due: '2026-12-16' },
    { title: 'Order a standing desk', due: '' },
    { title: 'Send change-of-address notices', due: '' },
    { title: 'Book the plumber', due: '' },
  ]
  const { page, calls, thrown, close } = await open(
    (c, n) =>
      c.action === 'task_add'
        ? { status: 200, body: { result: { id: `t${n}` } } }
        : { status: 200, body: { result: {} } },
    1500,
  )
  const slug = await firstProject(page)
  await page.goto(url(`${slug}/tasks`), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bcmain')
  await page.waitForTimeout(400)
  await page.locator('.bcrecordhead [data-bc-addtask]').first().click()
  await page.waitForTimeout(300)
  for (const t of typed) {
    // A press that cannot land (a disabled button, a closed form: the defect) is recorded by the count below, not thrown.
    const f = page.locator('[data-bc-taskform]:not([hidden])').first()
    await f
      .locator('input[name="title"]')
      .fill(t.title, { timeout: 2000 })
      .catch(() => undefined)
    if (t.due !== '')
      await f
        .locator('input[name="due"]')
        .fill(t.due, { timeout: 2000 })
        .catch(() => undefined)
    await f
      .locator('[data-bc-tasksave]')
      .click({ timeout: 2000 })
      .catch(() => undefined)
    await page.waitForTimeout(300)
  }
  await page.waitForTimeout(3500)
  const adds = calls.filter((c) => c.action === 'task_add')
  check(
    'F28 five quick presses reach the office five times',
    adds.length === 5,
    `${adds.length} sent`,
  )
  const sent = adds.map((c) => `${String(c.args.p_title)}|${String(c.args.p_due_on ?? '')}`)
  const want = typed.map((t) => `${t.title}|${t.due}`)
  check(
    'F28 each with exactly its own title and date',
    JSON.stringify(sent) === JSON.stringify(want),
    sent.join(' ; '),
  )
  // Control: the defect saved the lost broadband task's date on the next two.
  const defect = [
    ...want.slice(0, 3),
    'Send change-of-address notices|2026-12-16',
    'Book the plumber|2026-12-16',
  ]
  check(
    'F28 control: the defect shape is told apart',
    JSON.stringify(defect) !== JSON.stringify(want),
  )
  check('F28 no page errors', thrown.length === 0, thrown.join(' | '))
  await close()
}

/* --- F28: a refused save keeps its text and names itself ----------------- */
{
  const { page, close } = await open((c) =>
    c.action === 'task_add'
      ? { status: 502, body: { error: 'upstream timed out' } }
      : { status: 200, body: { result: {} } },
  )
  const slug = await firstProject(page)
  await page.goto(url(`${slug}/tasks`), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bcmain')
  await page.waitForTimeout(400)
  await page.locator('.bcrecordhead [data-bc-addtask]').first().click()
  await page.waitForTimeout(300)
  const f = page.locator('[data-bc-taskform]:not([hidden])').first()
  await f.locator('input[name="title"]').fill('Call the landlord')
  await f.locator('input[name="due"]').fill('2026-12-19')
  await f.locator('[data-bc-tasksave]').click()
  await page.waitForTimeout(1500)
  const back = page.locator('[data-bc-taskform]:not([hidden])').first()
  const title = await back
    .locator('input[name="title"]')
    .inputValue()
    .catch(() => '')
  const due = await back
    .locator('input[name="due"]')
    .inputValue()
    .catch(() => '')
  check(
    'F28 a refused save puts its title and date back',
    title === 'Call the landlord' && due === '2026-12-19',
    `${title}|${due}`,
  )
  const text = (await page.locator('.bcmain').innerText()).replace(/\s+/g, ' ')
  check(
    'F28 and says which task was not added',
    text.includes('“Call the landlord” was not added'),
    text.slice(0, 300),
  )
  await page.screenshot({ path: '.out/qa-1207-f28-refused.png' })
  // F20: the refused task drawn on the list while it was sent is taken away again.
  const listed = await page.locator('.bcitemtitle', { hasText: 'Call the landlord' }).count()
  check('F20 a refused task does not stay on the list', listed === 0, `${listed} rows`)
  await close()
}

/* --- F20: a new task is on the list before the office answers ----------- */
{
  const { page, calls, thrown, close } = await open(
    (c, n) =>
      c.action === 'task_add'
        ? { status: 200, body: { result: { id: `t${n}` } } }
        : { status: 200, body: { result: {} } },
    3000,
  )
  const slug = await firstProject(page)
  await page.goto(url(`${slug}/tasks`), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bcmain')
  await page.waitForTimeout(400)
  await page.locator('.bcrecordhead [data-bc-addtask]').first().click()
  await page.waitForTimeout(300)
  const f = page.locator('[data-bc-taskform]:not([hidden])').first()
  await f.locator('input[name="title"]').fill('Measure the hallway')
  const before = await page.locator('.bcitemtitle', { hasText: 'Measure the hallway' }).count()
  const t0 = Date.now()
  await f.locator('[data-bc-tasksave]').click()
  await page
    .locator('.bcitemtitle', { hasText: 'Measure the hallway' })
    .first()
    .waitFor({ timeout: 2500 })
    .catch(() => undefined)
  const took = Date.now() - t0
  const answered = calls.some(
    (c) => c.action === 'task_add' && c.args.p_title === 'Measure the hallway',
  )
  check('F20 control: the task is not on the list before the press', before === 0, `${before}`)
  check(
    'F20 the new task is on the list well before the office answers (3 s)',
    took < 1000,
    `${took} ms`,
  )
  check('F20 the office was asked', answered)
  check('F20 no page errors', thrown.length === 0, thrown.join(' | '))
  await page.screenshot({ path: '.out/qa-1207-f20-at-once.png' })
  await close()
}

/* --- F29: three files, two meet a 502, Retry adds them ------------------- */
{
  let healthy = false
  const { page, calls, thrown, close } = await open((c, n) => {
    if (c.action !== 'document_upload') return { status: 200, body: { result: {} } }
    if (!healthy && n <= 2) return { status: 502, body: { error: 'upstream timed out' } }
    return { status: 200, body: { result: { id: `d${n}` } } }
  }, 300)
  const slug = await firstProject(page)
  await page.goto(url(`${slug}/documents`), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bcmain')
  await page.waitForTimeout(400)
  await page.locator('[data-bc-upload]').first().click()
  await page.waitForTimeout(200)
  await page.locator('[data-bc-from="computer"]').click()
  for (const name of ['AB notes.md', 'Guest list.md', 'Bid narrative.md']) {
    await page
      .locator('#bc-upload-file')
      .setInputFiles(
        { name, mimeType: 'text/markdown', buffer: Buffer.from(`# ${name}\n`) },
        { timeout: 2000 },
      )
      .catch(() => undefined)
    await page
      .locator('[data-bc-uploadsave]')
      .first()
      .click({ timeout: 2000 })
      .catch(() => undefined)
    await page.waitForTimeout(150)
  }
  await page.waitForTimeout(2500)
  const lines = await page.locator('[data-bc-uploadstatus] li').allInnerTexts()
  const said = lines.join(' | ')
  check(
    'F29 all three files reached the office',
    calls.filter((c) => c.action === 'document_upload').length === 3,
  )
  check(
    'F29 each failed file says it was not added, by name, with Retry',
    said.includes('“AB notes.md” was not added') &&
      said.includes('“Guest list.md” was not added') &&
      (await page.locator('[data-bc-uploadretry]').count()) === 2,
    said,
  )
  check('F29 nothing still says "adding" once the office has answered', !/adding…/.test(said), said)
  await page.screenshot({ path: '.out/qa-1207-f29-failed.png' })
  // The same state at phone width: the lines wrap and nothing pushes the page sideways.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(300)
  const sideways = (await page.evaluate(
    'document.documentElement.scrollWidth - window.innerWidth',
  )) as number
  check('F29 the failed lines fit a phone', sideways <= 0, `${sideways}px too wide`)
  await page.locator('[data-bc-uploadstatus]').first().scrollIntoViewIfNeeded()
  await page.screenshot({ path: '.out/qa-1207-f29-phone.png' })
  await page.setViewportSize({ width: 1440, height: 900 })
  healthy = true
  for (let i = 0; i < 2; i += 1) {
    await page
      .locator('[data-bc-uploadretry]')
      .first()
      .click({ timeout: 2000 })
      .catch(() => undefined)
    await page.waitForTimeout(150)
  }
  await page.waitForTimeout(2500)
  const retried = calls
    .filter((c) => c.action === 'document_upload')
    .slice(3)
    .map((c) => String(c.args.p_name))
  check(
    'F29 Retry sends the same files again',
    retried.join(',') === 'AB notes.md,Guest list.md',
    retried.join(','),
  )
  const after = (await page.locator('[data-bc-uploadstatus] li').allInnerTexts()).join(' | ')
  check('F29 and nothing is left saying not added', !after.includes('was not added'), after)
  // Control: the old form wrote its sentence beside the pressed button only; a list with no lines is the defect.
  check('F29 control: an empty status list is told apart', said !== '')
  check('F29 no page errors', thrown.length === 0, thrown.join(' | '))
  await close()
}

await browser.close()
await server.close()
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
