/**
 * F31 (QA handoff, 7 December 2026; Grant's "Do now: search indexing"), in a real browser against a stubbed office. No
 * production contact.
 *
 * "Launch Brief.md" held the word "zephyrlatte" and Search said "Nothing matches that". The office found it (checked live);
 * the page dropped the hit as already covered, because the page's own search holds documents' titles, never their text.
 * Proven here on desktop and phone: the document is found by a word inside it and opens its project's Documents; it is
 * still there under the Documents filter; chat hits gather under one Chats heading (three shown, the rest on request); no
 * result type is a machine word; and an empty search offers "Ask the team", which fills the chat box and sends nothing.
 *
 * Control: a document the page already finds by title is listed once, not twice.
 */
import '../../src/safety/arm.ts'
import { chromium, type Page } from 'playwright'
import { serveStudio } from './serve-studio.ts'

const PORT = 4704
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

const project = (slug: string, name: string, id: string, documents: unknown[]) => ({
  slug,
  id,
  name,
  purpose: 'A made-up project.',
  tasks: [],
  documents,
  contacts: [],
  sources: [],
  activity: [],
  modules: [],
  requests: [],
  waiting: [],
  layout_board: null,
})
const studio = () => ({
  generated_at: new Date().toISOString(),
  crew: [{ slug: 'chief-of-staff', name: 'Claire', role: 'Chief of Staff', state: 'idle' }],
  projects: [
    project('cafe-proof', 'Cafe proof', '0b1e2c3d-0000-4000-8000-0000000000f1', [
      {
        id: 'dd000000-0000-4000-8000-0000000000d1',
        title: 'Launch Brief.md',
        kind: 'md',
        origin: 'yours',
        state: 'approved',
      },
      {
        id: 'dd000000-0000-4000-8000-0000000000d2',
        title: 'Zephyrlatte menu.md',
        kind: 'md',
        origin: 'yours',
        state: 'approved',
      },
    ]),
    project('bid-proof', 'Bid proof', '0b1e2c3d-0000-4000-8000-0000000000f2', []),
  ],
})
const at = '2026-12-07T20:10:00Z'
const officeRows = (q: string) =>
  /zephyrlatte/i.test(q)
    ? [
        {
          kind: 'document',
          id: 'dd000000-0000-4000-8000-0000000000d1',
          title: 'Launch Brief.md',
          snippet: 'Our house blend is the <b>zephyrlatte</b>.',
          project_slug: 'cafe-proof',
          url_hint: '/p/cafe-proof/documents?focus=dd000000-0000-4000-8000-0000000000d1',
          at,
        },
        {
          kind: 'document',
          id: 'dd000000-0000-4000-8000-0000000000d2',
          title: 'Zephyrlatte menu.md',
          snippet: 'menu',
          project_slug: 'cafe-proof',
          url_hint: '/p/cafe-proof/documents?focus=dd000000-0000-4000-8000-0000000000d2',
          at,
        },
        ...[1, 2, 3, 4, 5].map((n) => ({
          kind: n % 2 ? 'message' : 'answer',
          id: `m${String(n)}`,
          title: n % 2 ? 'office.instruction' : 'Claire',
          snippet: `Chat ${String(n)} about the zephyrlatte`,
          project_slug: 'cafe-proof',
          url_hint: '/p/cafe-proof/chat',
          at,
        })),
      ]
    : []

const browser = await chromium.launch({ args: ['--lang=en-GB'] })

const open = async (
  width: number,
): Promise<{ page: Page; thrown: string[]; posts: string[]; close: () => Promise<void> }> => {
  const ctx = await browser.newContext({
    viewport: { width, height: 900 },
    ...(width < 600 ? { isMobile: true, hasTouch: true } : {}),
  })
  await ctx.addInitScript(
    `try { localStorage.setItem('hq.token', 'not-a-credential-local-test-only') } catch {}`,
  )
  const posts: string[] = []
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
      posts.push(String((JSON.parse(req.postData() ?? '{}') as { action?: string }).action ?? ''))
      return void (await reply({ data: { ok: true } }))
    }
    const u = new URL(req.url())
    const section = u.searchParams.get('section') ?? ''
    if (section === 'studio') return void (await reply({ data: studio() }))
    if (section === 'projects') return void (await reply({ data: studio().projects }))
    if (section === 'layout')
      return void (await reply({ data: { panels: null, rev: 0, now: Date.now() } }))
    if (section === 'conversation') return void (await reply({ data: [] }))
    if (section === 'project_search')
      return void (await reply({ data: officeRows(u.searchParams.get('q') ?? '') }))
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
  return { page, thrown, posts, close: () => ctx.close() }
}

const search = async (page: Page, q: string): Promise<void> => {
  await page.locator('#bc-search-q').fill(q)
  await page.waitForTimeout(900)
}

for (const [label, width] of [
  ['desktop', 1440],
  ['phone', 390],
] as const) {
  const { page, thrown, posts, close } = await open(width)
  await page.goto(url('/search'), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('#bc-search-q', { timeout: 15000 })
  await page.waitForTimeout(600)
  await search(page, 'zephyrlatte')
  const rows = page.locator('.bcresult')
  const texts = (await rows.allInnerTexts()).map((t) => t.replace(/\s+/g, ' '))
  const brief = texts.filter((t) => /Launch Brief\.md/.test(t))
  check(
    `F31 ${label}: a document is found by a word inside it`,
    brief.length === 1,
    texts.join(' | '),
  )
  check(
    `F31 ${label}: its type is "Document"`,
    brief.length === 1 && /^\s*Document\b/.test(brief[0] ?? ''),
    brief.join(''),
  )
  const menu = texts.filter((t) => /Zephyrlatte menu\.md/.test(t))
  check(
    `F31 ${label} control: a document found by its title is listed once`,
    menu.length === 1,
    String(menu.length),
  )
  // textContent, not innerText: the chats behind "Show more" are closed, and their labels count too.
  const kinds = await page.locator('.bcresult > .bcstatus').allTextContents()
  check(
    `F31 ${label}: no result type is a machine word`,
    kinds.every((k) =>
      /^(Document|Web page|Chat|Task|Project|Source|Note|Event|Team work|Research|Contact|Specialist)$/.test(
        k.trim(),
      ),
    ),
    kinds.join(','),
  )
  const group = page.locator('[data-bc-chatgroup]')
  const groupText = (await group.innerText().catch(() => '')).replace(/\s+/g, ' ')
  check(
    `F31 ${label}: chats sit under one Chats heading`,
    (await group.count()) === 1 && /^Chats 5/i.test(groupText.trim()),
    groupText.slice(0, 80),
  )
  check(
    `F31 ${label}: three chats show, the rest wait behind "Show 2 more chats"`,
    (await group.locator('.bcresult:visible').count()) === 3 && /Show 2 more chats/.test(groupText),
  )
  const firstChat = await group.boundingBox()
  const briefBox = await rows.filter({ hasText: 'Launch Brief.md' }).first().boundingBox()
  check(
    `F31 ${label}: the document comes before the chats`,
    firstChat !== null && briefBox !== null && briefBox.y < firstChat.y,
  )
  await group.locator('summary').click()
  check(
    `F31 ${label}: the rest open on request`,
    (await group.locator('.bcresult:visible').count()) === 5,
  )
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  )
  check(`F31 ${label}: nothing is wider than the screen`, overflow <= 0, String(overflow))
  await page.screenshot({ path: `.out/qa-1207-f31-${label}.png`, fullPage: false })

  await page.locator('[data-bc-kind="Documents"]').click()
  await page.waitForTimeout(300)
  const docTexts = (await page.locator('.bcresult').allInnerTexts()).join(' | ')
  check(
    `F31 ${label}: still found under the Documents filter`,
    /Launch Brief\.md/.test(docTexts) && !/Chat 1/.test(docTexts),
    docTexts.slice(0, 160),
  )
  await page.locator('[data-bc-kind="Everything"]').click()

  await page.locator('.bcresult', { hasText: 'Launch Brief.md' }).first().click()
  await page.waitForTimeout(700)
  check(
    `F31 ${label}: the result opens the project's Documents`,
    /\/p\/cafe-proof\/documents/.test(page.url()),
    page.url(),
  )

  await page.goto(url('/search'), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('#bc-search-q', { timeout: 15000 })
  await page.waitForTimeout(500)
  await page.locator('[data-bc-only="bid-proof"]').click()
  await search(page, 'qqnomatch')
  const ask = page.locator('[data-bc-asksearch]')
  check(
    `F31 ${label}: the empty state offers "Ask the team"`,
    (await ask.count()) === 1 &&
      /Nothing matches that/.test(await page.locator('.bcempty').innerText()),
  )
  await page.screenshot({ path: `.out/qa-1207-f31-empty-${label}.png`, fullPage: false })
  const before = posts.length
  await ask.click()
  await page.waitForSelector('[data-docksay]', { timeout: 8000 }).catch(() => {})
  await page.waitForTimeout(500)
  const said = await page
    .locator('[data-docksay]')
    .first()
    .inputValue()
    .catch(() => '')
  check(
    `F31 ${label}: Ask the team opens that project's chat with the words written in`,
    said === 'Find “qqnomatch” for me.' && /\/p\/bid-proof/.test(page.url()),
    `${said} @ ${page.url()}`,
  )
  check(
    `F31 ${label}: nothing is sent until the person presses Send`,
    posts.slice(before).every((a) => a !== 'turn' && a !== 'say' && a !== 'chat_send'),
    posts.slice(before).join(','),
  )
  await page.screenshot({ path: `.out/qa-1207-f31-ask-${label}.png`, fullPage: false })
  check(`F31 ${label}: no script error`, thrown.length === 0, thrown.join(' | '))
  await close()
}

await browser.close()
server.close()
console.log(`\n${String(pass)} passed, ${String(fail)} failed`)
process.exit(fail === 0 ? 0 : 1)
