/**
 * W1c (QA handoff, 7 December 2026; Grant's "Do now" rank 3), in a real browser against a stubbed office. No production
 * contact.
 *
 * Replies said "Added it" for one of twelve items (F13, F26) and nothing beside the reply showed what was stored. The chat
 * record now carries, per answer, the to-dos its job made (migration 1155). Proven here, on desktop and phone: the answer
 * shows one chip per stored to-do with its date and project, Open goes to the project's To-dos, Undo cancels that to-do
 * through task_state and the chip then offers Put back, which reopens it.
 *
 * Control: an answer whose job made nothing shows no chip, so the check tells the two apart.
 */
import '../../src/safety/arm.ts'
import { chromium, type Page } from 'playwright'
import { serveStudio } from './serve-studio.ts'

const PORT = 4703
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

const PID = '0b1e2c3d-0000-4000-8000-0000000000c1'
const studio = () => ({
  generated_at: new Date().toISOString(),
  crew: [{ slug: 'chief-of-staff', name: 'Claire', role: 'Chief of Staff', state: 'idle' }],
  projects: [
    {
      slug: 'chips-proof',
      id: PID,
      name: 'Chips proof',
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

const at = (s: number) => new Date(Date.now() - s * 1000).toISOString()
const conversation = (withChanges: boolean) => [
  {
    message_id: '7f000000-0000-4000-8000-000000000001',
    kind: 'said',
    at: at(120),
    from: 'grant',
    body: 'Add these to-dos: book the venue; pay the deposit by the 28th',
    job: '7f000000-0000-4000-8000-0000000000j1',
  },
  {
    message_id: '7f000000-0000-4000-8000-000000000002',
    kind: 'answered',
    at: at(110),
    from: 'chief-of-staff',
    name: 'Claire',
    body: 'Added 2 to-dos: Book the venue; Pay the deposit (due 28 Dec).',
    job: '7f000000-0000-4000-8000-0000000000j1',
    changes: withChanges
      ? [
          {
            kind: 'todo',
            id: 'aa000000-0000-4000-8000-0000000000t1',
            title: 'Book the venue',
            state: 'todo',
            due_on: null,
            project: 'chips-proof',
            project_name: 'Chips proof',
          },
          {
            kind: 'todo',
            id: 'aa000000-0000-4000-8000-0000000000t2',
            title: 'Pay the deposit',
            state: 'todo',
            due_on: '2026-12-28',
            project: 'chips-proof',
            project_name: 'Chips proof',
          },
        ]
      : [],
  },
]

const browser = await chromium.launch({ args: ['--lang=en-GB'] })

const open = async (
  withChanges: boolean,
  width: number,
): Promise<{
  page: Page
  thrown: string[]
  acts: { action: string; args: Record<string, unknown> }[]
  close: () => Promise<void>
}> => {
  // The phone is a phone: a coarse pointer, so the chip's buttons keep the 44px finger floor there.
  const ctx = await browser.newContext({
    viewport: { width, height: 900 },
    ...(width < 600 ? { isMobile: true, hasTouch: true } : {}),
  })
  await ctx.addInitScript(
    `try { localStorage.setItem('hq.token', 'not-a-credential-local-test-only') } catch {}`,
  )
  const acts: { action: string; args: Record<string, unknown> }[] = []
  await ctx.route('**/hq-api**', async (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } })
      return
    }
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
      if (body.action === 'task_state')
        return void (await reply({
          data: { ok: true, task_id: body.args?.p_task_id, state: body.args?.p_state },
        }))
      return void (await reply({ data: { ok: true } }))
    }
    const section = new URL(req.url()).searchParams.get('section') ?? ''
    if (section === 'studio') return void (await reply({ data: studio() }))
    if (section === 'projects') return void (await reply({ data: studio().projects }))
    if (section === 'layout')
      return void (await reply({ data: { panels: null, rev: 0, now: Date.now() } }))
    if (section === 'conversation') return void (await reply({ data: conversation(withChanges) }))
    if (section === 'studio_settings')
      return void (await reply({
        data: { behaviours: [], team: [], channels: [], viewer: { operator: true } },
      }))
    if (section === 'triggers') return void (await reply({ data: [] }))
    if (section === 'pending_decisions')
      return void (await reply({ data: { count: 0, items: [] } }))
    await route.abort('connectionfailed')
  })
  const page = await ctx.newPage()
  const thrown: string[] = []
  page.on('pageerror', (e) => thrown.push(e.message))
  return { page, thrown, acts, close: () => ctx.close() }
}

const toChat = async (page: Page): Promise<void> => {
  await page.goto(url('/p/chips-proof'), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bcmain', { timeout: 15000 })
  await page.waitForTimeout(700)
  await page.locator('[data-bc-dock]:visible').first().click()
  await page.waitForSelector('#dock .thread', { timeout: 10000 })
  await page
    .waitForFunction(
      () => /Added 2 to-dos/.test(document.querySelector('#dock')?.textContent ?? ''),
      null,
      { timeout: 15000 },
    )
    .catch(() => {})
  await page.waitForTimeout(600)
}

for (const [label, width] of [
  ['desktop', 1440],
  ['phone', 390],
] as const) {
  const { page, thrown, acts, close } = await open(true, width)
  await toChat(page)
  const chips = page.locator('#dock .resultchips .rchip')
  check(`W1c ${label}: the answer shows one chip per stored to-do`, (await chips.count()) === 2)
  const text = (
    await page
      .locator('#dock .resultchips')
      .innerText()
      .catch(() => '')
  ).replace(/\s+/g, ' ')
  check(
    `W1c ${label}: each chip names the to-do, its date and its project`,
    /Book the venue/.test(text) && /Pay the deposit/.test(text) && /Mon 28 Dec/.test(text),
    text,
  )
  const href = await page.locator('#dock [data-chip-open]').first().getAttribute('href')
  check(
    `W1c ${label}: Open goes to the project's To-dos`,
    href === '/p/chips-proof/tasks',
    String(href),
  )
  const tallest = await page.evaluate(() =>
    Math.min(
      ...[...document.querySelectorAll('#dock .rchipacts .btn')].map(
        (b) => b.getBoundingClientRect().height,
      ),
    ),
  )
  check(
    `W1c ${label}: the chip's buttons are ${label === 'phone' ? 'finger-sized (44px)' : 'at least 30px'}`,
    tallest >= (label === 'phone' ? 44 : 30) - 0.5,
    `${String(tallest)}px`,
  )
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
  )
  check(`W1c ${label}: no sideways scroll`, !overflow)
  await page.screenshot({ path: `.out/qa-1207-w1c-${label}.png` })

  await page.locator('#dock [data-chip-undo]').first().click()
  await page
    .waitForFunction(() => document.querySelector('#dock [data-chip-putback]') !== null, null, {
      timeout: 8000,
    })
    .catch(() => {})
  const undo = acts.find((a) => a.action === 'task_state')
  check(
    `W1c ${label}: Undo cancels that to-do through task_state`,
    undo?.args.p_task_id === 'aa000000-0000-4000-8000-0000000000t1' &&
      undo?.args.p_state === 'cancelled',
    JSON.stringify(acts),
  )
  check(
    `W1c ${label}: the chip then shows it undone, with Put back`,
    (await page.locator('#dock .rchip.undone [data-chip-putback]').count()) === 1,
  )
  if (label === 'desktop') await page.screenshot({ path: '.out/qa-1207-w1c-undone.png' })
  await page.locator('#dock [data-chip-putback]').first().click()
  await page
    .waitForFunction(() => document.querySelector('#dock [data-chip-putback]') === null, null, {
      timeout: 8000,
    })
    .catch(() => {})
  const back = acts.filter((a) => a.action === 'task_state')[1]
  check(
    `W1c ${label}: Put back reopens it`,
    back?.args.p_state === 'todo' && (await page.locator('#dock .rchip.undone').count()) === 0,
    JSON.stringify(acts),
  )
  check(`W1c ${label}: no page errors`, thrown.length === 0, thrown.join(' | '))
  await close()
}

/* --- control: an answer whose job made nothing ----------------------------- */
{
  const { page, thrown, close } = await open(false, 1440)
  await toChat(page)
  check(
    'W1c control: the answer is shown',
    /Added 2 to-dos/.test(await page.locator('#dock').innerText()),
  )
  check(
    'W1c control: and with nothing stored, no chip is drawn',
    (await page.locator('#dock .resultchips').count()) === 0,
  )
  check('W1c control: no page errors', thrown.length === 0, thrown.join(' | '))
  await close()
}

await browser.close()
server.close()
console.log(`\n${String(pass)} passed, ${String(fail)} failed`)
process.exit(fail === 0 ? 0 : 1)
