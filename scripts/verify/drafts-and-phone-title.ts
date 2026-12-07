/*
 * DOCS & FILES SAYS WHEN DRAFTS ARE HELD BACK, AND A PHONE SHOWS THE PROJECT'S NAME.
 *
 *   npm run verify:drafts-and-phone-title
 *
 * The Sample Person tour (#411, P3) found two things:
 *   - Docs & Files left out four of the eight documents in one project, because they were drafts (#28: an output nobody
 *     has approved is not in the project), and nothing on the page said so;
 *   - at 390px the top bar showed the project's mark and a letter or two of its name. By 7 December it showed
 *     "2027 Finan…".
 *
 * Fake office throughout: every request to the gateway is answered here, so nothing reaches any office.
 */
import '../../src/safety/arm.ts'
import { type BrowserContextOptions, chromium, devices } from 'playwright'
import { serveStudio } from './serve-studio.ts'

const PORT = 4703
const server = await serveStudio(PORT)
const url = (p: string): string => `http://127.0.0.1:${String(PORT)}${p}`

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

const doc = (n: number) => ({
  id: `d${String(n)}`,
  title: `Approved paper ${String(n)}`,
  kind: 'doc',
  state: 'approved',
  origin: 'made',
  added: '2026-12-01T10:00:00Z',
})
const made = (n: number, state: string, imported = false) => ({
  id: `r${String(n)}`,
  who: 'chief-of-staff',
  state,
  ask: 'office.instruction',
  delivered: '2 hours ago',
  output: { id: `o${String(n)}`, title: `Draft budget ${String(n)}`, kind: 'doc', imported },
})
/*
 * Two drafts waiting, plus the three kinds that must NOT be counted: one already added, one set aside and one still running.
 */
const payload = (name: string, drafts: boolean) => ({
  generated_at: new Date().toISOString(),
  crew: [{ slug: 'chief-of-staff', name: 'Claire', role: 'Chief of Staff', state: 'idle' }],
  projects: [
    {
      slug: 'plan',
      id: '0b1e2c3d-0000-4000-8000-0000000000ab',
      name,
      purpose: 'A made-up project.',
      tasks: [],
      documents: [doc(1), doc(2)],
      contacts: [],
      sources: [],
      activity: [],
      modules: [],
      waiting: [],
      layout_board: null,
      requests: drafts
        ? [
            made(1, 'review'),
            made(2, 'review'),
            made(3, 'review', true),
            made(4, 'discarded'),
            made(5, 'working'),
          ]
        : [made(3, 'review', true)],
    },
  ],
})

const browser = await chromium.launch()
const open = async (opts: BrowserContextOptions, name: string, drafts: boolean) => {
  const ctx = await browser.newContext(opts)
  await ctx.addInitScript(
    `try { localStorage.setItem('hq.token', 'not-a-credential-local-test-only') } catch {}`,
  )
  await ctx.route('**/turn**', (r) => r.abort('connectionfailed'))
  await ctx.route('**/hq-api**', async (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS')
      return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } })
    const json = (o: unknown) =>
      route.fulfill({
        status: 200,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
        body: JSON.stringify(o),
      })
    if ((req.postData() ?? '').includes('"action"')) return json({ result: { ok: true } })
    const section = new URL(req.url()).searchParams.get('section') ?? ''
    if (section === 'studio') return json({ data: payload(name, drafts) })
    if (section === 'projects')
      return json({ data: payload(name, drafts).projects.map(({ tasks: _t, ...r }) => r) })
    if (section === 'layout') return json({ data: { panels: null, rev: 0, now: Date.now() } })
    if (section === 'my_tasks') return json({ data: [] })
    if (section === 'my_task_counts') return json({ data: {} })
    return route.abort('connectionfailed')
  })
  const page = await ctx.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  return { ctx, page, errors }
}

try {
  /* 1. The held-back note, at desktop and phone, with and without drafts. */
  for (const [label, opts] of [
    ['desktop', { viewport: { width: 1440, height: 900 } }],
    ['phone', { ...devices['iPhone 14'] }],
  ] as const) {
    for (const drafts of [true, false]) {
      const { ctx, page, errors } = await open(opts, '2027 Financial Plan', drafts)
      await page.goto(url('/p/plan/documents'), { waitUntil: 'domcontentloaded' })
      await page.locator('.bcrecordhead h1').waitFor({ timeout: 15_000 })
      await page.waitForTimeout(800)
      const note = page.locator('[data-bc-heldback]')
      const tag = `${label}${drafts ? '' : ', nothing held back'}`
      if (drafts && (await note.count()) === 0) {
        check(
          `${tag}: Docs & Files says drafts are held back`,
          false,
          'no [data-bc-heldback] note on the page',
        )
      } else if (drafts) {
        check(`${tag}: Docs & Files says drafts are held back`, (await note.count()) === 1)
        check(
          `${tag}: it counts the two waiting drafts, not the added, set-aside or running ones`,
          (await note.getAttribute('data-bc-heldback')) === '2',
        )
        const text = (await note.innerText()).replace(/\s+/g, ' ')
        check(
          `${tag}: it says so in words`,
          /2 drafts the team made are not here yet/.test(text),
          text,
        )
        const btn = note.getByRole('button', { name: 'Review them on Team' })
        if (label === 'phone')
          check(
            `${tag}: the button is a 44px touch target`,
            ((await btn.boundingBox())?.height ?? 0) >= 44,
          )
        check(
          `${tag}: no horizontal overflow`,
          (await page.evaluate('document.documentElement.scrollWidth <= innerWidth')) === true,
        )
        await btn.click()
        await page.waitForURL('**/p/plan/team', { timeout: 10_000 }).catch(() => null)
        check(
          `${tag}: the button opens the project's Team page`,
          new URL(page.url()).pathname === '/p/plan/team',
          page.url(),
        )
        await page
          .locator('[data-bc-addtoproject]')
          .first()
          .waitFor({ timeout: 10_000 })
          .catch(() => null)
        check(
          `${tag}: Team offers Add to project for exactly those two`,
          (await page.locator('[data-bc-addtoproject]').count()) === 2,
        )
      } else {
        check(`${tag}: no note`, (await note.count()) === 0)
      }
      check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '))
      await ctx.close()
    }
  }

  /* 2. The project's name in a phone's top bar: whole when it fits on two lines, clamped when it does not, the bar unchanged. */
  for (const [label, opts] of [
    ['390px', { ...devices['iPhone 14'] }],
    ['360px', { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true }],
  ] as const) {
    for (const [name, whole] of [
      ['2027 Financial Plan', true],
      ['A very long project name that will not fit in the top bar of a phone', false],
    ] as const) {
      const { ctx, page, errors } = await open(opts, name, false)
      await page.goto(url('/p/plan/home'), { waitUntil: 'domcontentloaded' })
      const el = page.locator('header.bctop .bchere-link .bcjumpname')
      await el.waitFor({ timeout: 15_000 })
      await page.waitForTimeout(500)
      // A string, not a function: tsx's transform would otherwise put a helper the page does not have into the closure.
      const m = (await page.evaluate(`(() => {
        const n = document.querySelector('header.bctop .bchere-link .bcjumpname')
        const cs = getComputedStyle(n)
        const lh = parseFloat(cs.lineHeight)
        const link = n.closest('.bchere-link').getBoundingClientRect()
        const bar = document.querySelector('header.bctop').getBoundingClientRect()
        return { h: n.getBoundingClientRect().height, sh: n.scrollHeight, sw: n.scrollWidth, w: n.clientWidth, lines: Math.round(n.getBoundingClientRect().height / lh), linkTop: link.top, linkBottom: link.bottom, barTop: bar.top, size: parseFloat(cs.fontSize) }
      })()`)) as {
        h: number
        sh: number
        sw: number
        w: number
        lines: number
        linkTop: number
        linkBottom: number
        size: number
      }
      const tag = `${label}, ${whole ? 'a usual name' : 'a very long name'}`
      check(`${tag}: at most two lines`, m.lines <= 2, JSON.stringify(m))
      check(`${tag}: the type is at least 12px`, m.size >= 12)
      if (whole)
        check(
          `${tag}: the whole name is shown (nothing clipped)`,
          m.sh <= m.h + 1 && m.sw <= m.w + 1,
          JSON.stringify(m),
        )
      check(
        `${tag}: the name stays inside its control`,
        m.linkBottom - m.linkTop <= 56,
        JSON.stringify(m),
      )
      check(
        `${tag}: no horizontal overflow`,
        (await page.evaluate('document.documentElement.scrollWidth <= innerWidth')) === true,
      )
      check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '))
      await ctx.close()
    }
  }
} finally {
  await browser.close()
  await server.close()
}
console.log(`\n${String(pass)} passed, ${String(fail)} failed`)
process.exit(fail === 0 ? 0 : 1)
