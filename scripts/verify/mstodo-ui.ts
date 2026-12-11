/**
 * Microsoft To Do in Team HQ (ADR-0103), driven in a REAL browser: the Settings card in each stage, the lists shelf on My
 * Tasks, and a project's to-do page saying which list it is kept in step with.
 *
 *   unset SUPABASE_ACCESS_TOKEN SUPABASE_PROJECT_REF SUPABASE_SERVICE_ROLE_KEY SUPABASE_DB_URL
 *   npx tsx scripts/verify/mstodo-ui.ts
 *
 * The gateway is STUBBED and nothing leaves the machine (every request that is not to the local static server is aborted in
 * the context). The question here is what the page DRAWS for a reading; the readings themselves are proved against the
 * replica by scripts/isolated/mstodo-lists.ts. Screenshots: .out/mstodo-<surface>-<1440|390>[-dark].png. Open them.
 *
 * Asserted: each stage's words and controls, the secret box is a password field that is empty after a refused save, type
 * of at least 12px and targets of at least 44px on everything this change draws, inputs of at least 16px on the phone,
 * and nothing wider than a 390px phone. Both colour schemes are captured.
 */
import '../../src/safety/arm.ts'
import { readFileSync } from 'node:fs'
import { chromium, type Page } from 'playwright'
import { serveStudio } from './serve-studio.ts'

/*
  The scheme is asked for the way a person asks: the stored preference, at the page's own APPEARANCE_REVISION (the page's
  default is an explicit dark, so `colorScheme` alone would capture dark twice; scripts/verify/studio.ts records why).
*/
const REVISION = Number(
  /export const APPEARANCE_REVISION = (\d+)/.exec(
    readFileSync('web/studio/appearance.js', 'utf8'),
  )?.[1] ?? NaN,
)
if (Number.isNaN(REVISION))
  throw new Error('APPEARANCE_REVISION not found in web/studio/appearance.js')
// An office with no projects, so a capture shows the surface and not "the office did not answer".
const EMPTY_STUDIO = { projects: [], crew: [], appearance: null, avatar_base: '' }

const PORT = 47000 + Math.floor(Math.random() * 2000)
const server = await serveStudio(PORT)
const origin = `http://127.0.0.1:${String(PORT)}`
let pass = 0
let fail = 0
const check = (what: string, ok: boolean, detail = ''): void => {
  if (ok) pass += 1
  else fail += 1
  console.log(
    `${ok ? 'ok   ' : 'FAIL '} ${what}${ok || detail === '' ? '' : `\n        ${detail}`}`,
  )
}

const HOURS = (n: number): string => new Date(Date.now() - n * 3_600_000).toISOString()
const DAY = (n: number): string => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
const REDIRECT = 'https://baujwlzcziasnfhhkchg.supabase.co/functions/v1/microsoft-oauth/callback'
const notReady = {
  app_ready: false,
  may_register: true,
  redirect_uri: REDIRECT,
  connected: false,
  lists: 0,
  project_lists: 0,
  linked: 0,
}
const ready = { ...notReady, app_ready: true }
const connected = {
  ...ready,
  connected: true,
  account: 'grant@innergy.com',
  connected_at: HOURS(26),
  last_round_at: HOURS(0.2),
  last_ok_at: HOURS(0.2),
  lists: 9,
  project_lists: 4,
  linked: 37,
  health: { state: 'ok', kind: null, detail: null, checked_at: HOURS(0.2), last_ok_at: HOURS(0.2) },
}
const refused = {
  ...connected,
  last_ok_at: HOURS(30),
  health: {
    state: 'down',
    kind: 'refused',
    detail: 'sign-in http 400',
    checked_at: HOURS(0.2),
    last_ok_at: HOURS(30),
  },
}

const t = (title: string, extra: Record<string, unknown> = {}) => ({
  id: crypto.randomUUID(),
  title,
  state: 'open',
  due_on: null,
  priority: 50,
  ...extra,
})
const lists = (slug: string) => ({
  providers: ['microsoft'],
  lists: [
    {
      id: 'l1',
      provider: 'microsoft',
      name: 'Tasks',
      is_default: true,
      origin: 'imported',
      project: null,
      open: 3,
      done: 12,
      tasks: [
        t('Call the bank about the mortgage', { due_on: DAY(0) }),
        t('Renew the passport', { due_on: DAY(9) }),
        t('Book the car in for its service'),
      ],
    },
    {
      id: 'l2',
      provider: 'microsoft',
      name: 'Groceries',
      is_default: false,
      origin: 'imported',
      project: null,
      open: 8,
      done: 40,
      tasks: [
        t('Oat milk'),
        t('Sourdough'),
        t('Lemons'),
        t('Olive oil'),
        t('Coffee beans', { priority: 20 }),
        t('Parmesan'),
        t('Basil'),
        t('Eggs'),
      ],
    },
    {
      id: 'l3',
      provider: 'microsoft',
      name: 'Reading',
      is_default: false,
      origin: 'imported',
      project: null,
      open: 2,
      done: 5,
      tasks: [t('The Mythical Man-Month'), t('Thinking in Systems', { priority: 20 })],
    },
    {
      id: 'l4',
      provider: 'microsoft',
      name: 'Someday',
      is_default: false,
      origin: 'imported',
      project: null,
      open: 0,
      done: 3,
      tasks: [],
    },
    {
      id: 'l5',
      provider: 'microsoft',
      name: 'Kitchen refit',
      is_default: false,
      origin: 'made',
      project: { slug, name: 'Kitchen refit', status: 'active' },
      open: 4,
      done: 2,
      tasks: [
        t('Measure the worktop', { due_on: DAY(2), priority: 20 }),
        t('Choose the tiles', { due_on: DAY(6) }),
        t('Ask Ben about the extractor'),
        t('Order the sink'),
      ],
    },
    {
      id: 'l6',
      provider: 'microsoft',
      name: 'Garden and shed',
      is_default: false,
      origin: 'made',
      project: { slug: 'garden-and-shed', name: 'Garden and shed', status: 'active' },
      open: 1,
      done: 0,
      tasks: [t('Plant the bulbs', { due_on: DAY(-1) })],
    },
  ],
})

const browser = await chromium.launch({ args: ['--lang=en-GB'] })
const thrown: string[] = []
const SIZES = [
  { id: '1440', viewport: { width: 1440, height: 900 }, phone: false },
  { id: '390', viewport: { width: 390, height: 844 }, phone: true },
] as const

const open = async (
  size: (typeof SIZES)[number],
  scheme: 'light' | 'dark',
  sections: Record<string, unknown>,
  path: string,
  act: Record<string, unknown> = {},
): Promise<{ page: Page; close: () => Promise<void> }> => {
  const ctx = await browser.newContext({
    viewport: size.viewport,
    hasTouch: size.phone,
    isMobile: size.phone,
    deviceScaleFactor: size.phone ? 2 : 1,
    colorScheme: scheme,
    locale: 'en-GB',
  })
  await ctx.route('**/*', (route) =>
    route.request().url().startsWith(origin) ? route.continue() : route.abort(),
  )
  await ctx.addInitScript(`(() => {
    try {
      localStorage.setItem('hq.token', 'stub-token-not-a-secret')
      // A signed-in person (Settings' Services list is drawn only for one). Not a real session: nothing leaves the machine.
      localStorage.setItem('hq.session', JSON.stringify({ access_token: 'stub-session-not-a-secret', refresh_token: 'stub', expires_at: Date.now() + 3600000 }))
      localStorage.setItem('studio.appearance', ${JSON.stringify(JSON.stringify({ v: REVISION, scheme }))})
    } catch {}
    const sections = ${JSON.stringify({ studio: EMPTY_STUDIO, projects: [], ...sections })}
    const acts = ${JSON.stringify(act)}
    const real = window.fetch.bind(window)
    const answer = (v) => Promise.resolve(new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } }))
    window.fetch = (input, init) => {
      const url = String(typeof input === 'string' ? input : input.url)
      const m = /[?&]section=([a-z_]+)/.exec(url)
      if (m && Object.prototype.hasOwnProperty.call(sections, m[1])) return answer({ data: sections[m[1]] })
      if (init && init.method === 'POST' && typeof init.body === 'string' && init.body.includes('"action"')) {
        const a = JSON.parse(init.body).action
        if (Object.prototype.hasOwnProperty.call(acts, a)) return answer({ result: acts[a] })
      }
      if (!url.startsWith(location.origin)) return Promise.reject(new TypeError('Failed to fetch'))
      return real(input, init)
    }
  })()`)
  ctx.setDefaultTimeout(4000)
  const page = await ctx.newPage()
  page.on('pageerror', (e) => thrown.push(`${size.id}/${path}: ${e.message.slice(0, 160)}`))
  await page.goto(`${origin}${path}`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(800)
  return { page, close: () => ctx.close() }
}

/** Type and target floors over what this change draws (the selector), plus the phone's sideways scroll. */
const floors = async (page: Page, label: string, scope: string, phone: boolean) => {
  const r = (await page.evaluate(
    `(() => {
      const els = [...document.querySelectorAll(${JSON.stringify(scope)})].flatMap((s) => [s, ...s.querySelectorAll('*')])
      const small = [], tiny = [], inputs = []
      for (const el of els) {
        const cs = getComputedStyle(el)
        const box = el.getBoundingClientRect()
        if (box.width === 0 || box.height === 0 || cs.visibility === 'hidden') continue
        const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() !== '')
        if (hasText && parseFloat(cs.fontSize) < 12) small.push(el.className + ' ' + cs.fontSize)
        if (el.matches('button, a[href], summary, input:not([type=hidden]), [data-bc-go]') && box.height < 44) tiny.push((el.className || el.tagName) + ' ' + Math.round(box.height))
        if (el.matches('input, select, textarea') && parseFloat(cs.fontSize) < 16) inputs.push(el.className + ' ' + cs.fontSize)
      }
      const d = document.documentElement
      return { n: els.length, small, tiny, inputs, over: d.scrollWidth - d.clientWidth }
    })()`,
  )) as { n: number; small: string[]; tiny: string[]; inputs: string[]; over: number }
  check(`${label}: something was measured`, r.n > 0, scope)
  check(`${label}: no type under 12px`, r.small.length === 0, r.small.slice(0, 4).join(' | '))
  if (phone) {
    // The touch floor, on the phone with touch emulation on, as verify:ui holds it (desktop controls are pointer-sized).
    check(
      `${label}: every control is at least 44px tall`,
      r.tiny.length === 0,
      r.tiny.slice(0, 4).join(' | '),
    )
    check(
      `${label}: inputs are at least 16px (no zoom on focus)`,
      r.inputs.length === 0,
      r.inputs.slice(0, 4).join(' | '),
    )
    check(`${label}: nothing pushes the phone sideways`, r.over <= 1, `${String(r.over)}px`)
  }
}

// Settings is opened by its own address (/settings/connections), as a link from a message or the Help tab opens it.
const toCard = async (page: Page): Promise<boolean> => {
  for (let i = 0; i < 20; i += 1) {
    await page.waitForTimeout(250)
    if ((await page.locator('[data-tile="mstodo"]').count()) > 0) break
  }
  const tile = page.locator('[data-tile="mstodo"]').first()
  if ((await tile.count()) === 0) return false
  await tile.locator('[data-svc-open="mstodo"]').first().click({ force: true })
  for (let i = 0; i < 20; i += 1) {
    await page.waitForTimeout(250)
    if (
      (await page.locator('.st-sec', { hasText: 'Microsoft To Do' }).locator('.st-card').count()) >
      0
    )
      return true
  }
  return false
}
const settingsBase = {
  studio_settings: {
    behaviours: [],
    team: [],
    spare_bots: [],
    services: [],
    channels: [],
    viewer: { operator: true },
  },
  // The Services list waits for its own read (hydrateConnections); empty and honest.
  studio_connections: { connections: [], viewer: { operator: true } },
}

for (const size of SIZES) {
  for (const scheme of ['light', 'dark'] as const) {
    const sfx = `${size.id}${scheme === 'dark' ? '-dark' : ''}`
    // ---- Settings: not registered (the operator's steps and boxes) ------------------------------------------------
    {
      const { page, close } = await open(
        size,
        scheme,
        { ...settingsBase, microsoft_todo: notReady },
        '/settings/connections',
        {
          microsoft_app_set: {
            error:
              "that is the secret's ID, not its Value - copy the Value column under Certificates & secrets (it is shown once)",
          },
        },
      )
      const ok = await toCard(page)
      check(`${sfx} setup: the To Do card opens from its tile`, ok)
      if (ok) {
        const card = page.locator('.st-sec', { hasText: 'Microsoft To Do' }).first()
        const text = (await card.innerText()).replace(/\s+/g, ' ')
        check(
          `${sfx} setup: the tile says Not set up`,
          /Not set up/.test(await page.locator('[data-tile="mstodo"]').innerText()),
        )
        check(
          `${sfx} setup: the five steps name Entra, the app name, the account types, the redirect URI and the three permissions`,
          /entra\.microsoft\.com/.test(text) &&
            /Team HQ To Do/.test(text) &&
            /Accounts in any organizational directory and personal Microsoft accounts/.test(text) &&
            text.includes(REDIRECT) &&
            /Tasks\.ReadWrite.*User\.Read.*offline_access/.test(text),
          text.slice(0, 300),
        )
        check(
          `${sfx} setup: the secret box is a password field`,
          (await card.locator('[data-mstodo-secret]').getAttribute('type')) === 'password',
        )
        if (scheme === 'light') {
          await card.locator('[data-mstodo-client]').fill('0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0')
          await card.locator('[data-mstodo-secret]').fill('7c9e6679-7425-40de-944b-e07fc1f90ae7')
          await card.locator('[data-mstodo-app] button[type="submit"]').click()
          await page.waitForTimeout(500)
          const said = (
            await card
              .locator('[data-mstodo-app] [data-said]')
              .innerText()
              .catch(() => '')
          ).trim()
          check(
            `${sfx} setup: a refused save says which mistake it was`,
            /secret's ID/.test(said),
            said,
          )
          check(
            `${sfx} setup: and the secret box is emptied`,
            (await card.locator('[data-mstodo-secret]').inputValue()) === '',
          )
        }
        await card.scrollIntoViewIfNeeded()
        await floors(
          page,
          `${sfx} setup`,
          '[data-tile="mstodo"], .st-sec:has([data-mstodo-app])',
          size.phone,
        )
        await page.screenshot({ path: `.out/mstodo-settings-setup-${sfx}.png`, fullPage: false })
      }
      await close()
    }
    // ---- Settings: registered, then connected, then turned down ------------------------------------------------------
    for (const [stage, d, expect] of [
      ['connect', ready, /Connect your Microsoft To Do/],
      [
        'connected',
        connected,
        /Connected as grant@innergy\.com.*9 lists in step, 4 of them one per project.*Last in step/,
      ],
      ['refused', refused, /Turned down.*sign-in http 400.*Disconnect, then Connect again/],
    ] as const) {
      if (scheme === 'dark' && stage !== 'connected') continue
      const { page, close } = await open(
        size,
        scheme,
        { ...settingsBase, microsoft_todo: d },
        '/settings/connections',
      )
      const ok = await toCard(page)
      if (ok) {
        const card = page.locator('.st-sec', { hasText: 'Microsoft To Do' }).first()
        const text = (await card.innerText()).replace(/\s+/g, ' ')
        check(
          `${sfx} ${stage}: the card says what it should`,
          expect.test(text),
          text.slice(0, 260),
        )
        if (stage === 'connect')
          check(
            `${sfx} connect: one Connect button`,
            (await card.locator('[data-mstodo-connect]').count()) === 1,
          )
        if (stage !== 'connect')
          check(
            `${sfx} ${stage}: Sync now and Disconnect are offered`,
            (await card.locator('[data-mstodo-sync]').count()) === 1 &&
              (await card.locator('[data-mstodo-off]').count()) === 1,
          )
        await card.scrollIntoViewIfNeeded()
        await floors(
          page,
          `${sfx} ${stage}`,
          '[data-tile="mstodo"], .st-sec:has([data-mstodo-connect]), .st-sec:has([data-mstodo-off])',
          size.phone,
        )
        await page.screenshot({ path: `.out/mstodo-settings-${stage}-${sfx}.png`, fullPage: false })
      } else check(`${sfx} ${stage}: the To Do card opens from its tile`, false)
      await close()
    }
    // ---- My Tasks: every list, at a glance ---------------------------------------------------------------------------
    {
      const { page, close } = await open(
        size,
        scheme,
        { task_lists: lists('kitchen-refit'), my_tasks: [], my_task_counts: {} },
        '/tasks',
      )
      let shelf = 0
      for (let i = 0; i < 20 && shelf === 0; i += 1) {
        await page.waitForTimeout(250)
        shelf = await page.locator('[data-bc-listcol]').count()
      }
      check(`${sfx} my tasks: every list is drawn (6 of 6)`, shelf === 6, String(shelf))
      const text = (await page.locator('.bcmain').innerText()).replace(/\s+/g, ' ')
      check(
        `${sfx} my tasks: grouped, own lists then one per project, with what is open`,
        /Your lists in Microsoft To Do/.test(text) &&
          /One for each project/i.test(text) &&
          /8 open/.test(text) &&
          /and 2 more/.test(text) &&
          /Nothing open/.test(text),
        text.slice(0, 200),
      )
      // The shelf at the top of the screen, so the capture is of what this change drew.
      await page
        .locator('[data-bc-shelf]')
        .first()
        .evaluate((e) => e.scrollIntoView({ block: 'start' }))
      await page.waitForTimeout(200)
      await floors(
        page,
        `${sfx} my tasks`,
        '[data-bc-shelf] ~ .bclistshelf, .bclistshelf__label',
        size.phone,
      )
      await page.screenshot({ path: `.out/mstodo-mytasks-${sfx}.png`, fullPage: false })
      await close()
    }
  }
  // ---- A project's to-do page names its list (light only) -------------------------------------------------------------
  {
    // One project, as the office's `studio` payload carries it, with a few to-dos of its own.
    const slug = 'kitchen-refit'
    const studio = {
      projects: [
        {
          id: '5d0c3f7e-2a41-4c8e-9a10-6f3b2c1d0e9a',
          slug,
          name: 'Kitchen refit',
          brief: 'New worktops, tiles and a sink before the spring.',
          status: 'active',
          tasks: [
            { id: 'a1', title: 'Measure the worktop', state: 'open', due_on: DAY(2), priority: 20 },
            { id: 'a2', title: 'Choose the tiles', state: 'open', due_on: DAY(6), priority: 50 },
            { id: 'a3', title: 'Order the sink', state: 'open', due_on: null, priority: 50 },
          ],
          documents: [],
          contacts: [],
          collections: [],
          sources: [],
          automations: [],
          conversation: [],
          calendar: [],
          activity: [],
          references: [],
          outputs: [],
        },
      ],
      crew: [],
      appearance: null,
      avatar_base: '',
    }
    {
      const { page, close } = await open(
        size,
        'light',
        { studio, task_lists: lists(slug) },
        `/p/${slug}/tasks`,
      )
      let line = ''
      for (let i = 0; i < 20 && line === ''; i += 1) {
        await page.waitForTimeout(250)
        line = (
          await page
            .locator('[data-bc-linked-list]')
            .innerText()
            .catch(() => '')
        ).replace(/\s+/g, ' ')
      }
      check(
        `${size.id} project: the to-do page names its list in To Do`,
        /Kept in step with the list Kitchen refit in Microsoft To Do/.test(line),
        line,
      )
      await page
        .locator('[data-bc-linked-list]')
        .scrollIntoViewIfNeeded()
        .catch(() => undefined)
      await floors(page, `${size.id} project`, '[data-bc-linked-list]', size.phone)
      await page.screenshot({ path: `.out/mstodo-project-${size.id}.png`, fullPage: false })
      await close()
    }
  }
}
await browser.close()
server.close()
check('no page error was thrown', thrown.length === 0, thrown.join(' | '))
console.log(`\n${String(pass)} passed, ${String(fail)} failed`)
process.exitCode = fail === 0 ? 0 : 1
