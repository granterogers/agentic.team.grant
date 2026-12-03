/**
 * #436: a task's record says what the task is NOW. Pressing Mark done turns the button into Reopen without a reload, and
 * Reopen turns it back; the list tick agrees; a double press writes once; a refused write leaves the record as it was and
 * says so. The real Team HQ page, the real hq-api code (edge emulator) and an isolated replica. No production, no network.
 *
 *   createdb -h /tmp/pgs -p 55432 -U postgres trd -T gate_cand
 *   npx tsx scripts/isolated/task-record-done.ts trd [--only=1440|390]
 *
 * Proving it can fail: `--sabotage-redraw` keeps the open record's old button after a refresh (the shape of #436 on the
 * deployed page of 6 October): the "says Reopen without a reload" checks go red.
 */
import { chromium, type Page } from 'playwright'
import { chromiumOptions } from '../verify/lib/chromium.ts'
import { serveStudio } from '../verify/serve-studio.ts'
import { startEdge } from './edge-emulator.ts'
import { isolated } from './guard.ts'

const dbName = process.argv[2] ?? 'trd'
const ONLY = process.argv.find((a) => a.startsWith('--only='))?.slice('--only='.length)
const SABOTAGE = process.argv.includes('--sabotage-redraw')
const db = await isolated(dbName)
const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string): Promise<Record<string, unknown>> =>
  (await db.execute(sql)).rows[0] as Record<string, unknown>
const json = (v: unknown): Record<string, unknown> =>
  (typeof v === 'string' ? JSON.parse(v) : v) as Record<string, unknown>
const run = Date.now().toString(36)

let failed = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : ` - ${detail}`}`)
}

// ---- the replica: one person office, one project, three to-dos ----------------------------------------------------------
const EMAIL = `trd-${run}@example.invalid`
const TOKEN = `aaa.bbb.${'t'.repeat(70)}`
const env = {
  HQ_API_TOKEN: 'isolated-hq-token',
  SUPABASE_SERVICE_ROLE_KEY: 'isolated-service-key',
  SUPABASE_ANON_KEY: 'isolated-anon',
  SIGNIN_ALLOWED_ORIGIN: 'http://127.0.0.1:4656',
}
await db.execute(`insert into auth.users (id, email) values (gen_random_uuid(), ${lit(EMAIL)})`)
const OFFICE = String(
  json(
    (
      await one(
        `select app.provision_person_office('Robin Person', ${lit(EMAIL)}, ${lit(`trd-${run}`)}) as r`,
      )
    ).r,
  ).office_id,
)
const made = json(
  (
    await one(
      `select app.hq_create_project(${lit(OFFICE)}::uuid, ${lit(`Record ${run}`)}, 'upload', ${lit(`trd-${run}`)}, ${lit(`Record ${run}`)}, true) as v`,
    )
  ).v,
)
const PROJECT = String(made.project_id)
const SLUG = String(
  (await one(`select slug from public.projects where project_id = ${lit(PROJECT)}::uuid`)).slug,
)
const titles = ['Draft the brief', 'Book the venue', 'Send the invoice'].map((t) => `${t} ${run}`)
for (const t of titles) {
  await db.execute(
    `select app.task_add(p_office => ${lit(OFFICE)}::uuid, p_project => ${lit(PROJECT)}::uuid, p_title => ${lit(t)},
       p_due_on => current_date + 2, p_added_by => 'harness')`,
  )
}
const stateOf = async (title: string): Promise<string> =>
  String(
    (
      await one(
        `select state::text as s from public.tasks where office_id = ${lit(OFFICE)}::uuid and title = ${lit(title)}`,
      )
    ).s,
  )

// ---- the real gateway code, answered from the replica -----------------------------------------------------------------
const authUsers = { [TOKEN]: EMAIL }
const gw = await startEdge({ db, edgeFile: 'supabase/functions/hq-api/index.ts', env, authUsers })
const signin = await startEdge({
  db,
  edgeFile: 'supabase/functions/signin/index.ts',
  env,
  authUsers,
})
const GW = 'https://gw.invalid/functions/v1'
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, apikey, x-client-info',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
}
const server = await serveStudio(4656)
const APP = 'http://127.0.0.1:4656'
const browser = await chromium.launch(chromiumOptions())

/** Task writes seen at the gateway, by want, and whether the next one is refused. */
const writes: { body: string; status: number }[] = []
let refuseNextTaskWrite = false

const VIEWPORTS = [
  { name: '1440', w: 1440, h: 900, touch: false },
  { name: '390', w: 390, h: 844, touch: true },
].filter((v) => ONLY === undefined || ONLY.split(',').includes(v.name))

const open = async (vp: (typeof VIEWPORTS)[number]) => {
  const ctx = await browser.newContext({
    viewport: { width: vp.w, height: vp.h },
    hasTouch: vp.touch,
    isMobile: vp.touch,
  })
  const pageErrors: string[] = []
  await ctx.route(`${GW}/**`, async (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
    const url = new URL(req.url())
    const fn = url.pathname.split('/').pop() ?? ''
    const edge = fn === 'signin' ? signin : fn === 'hq-api' ? gw : null
    if (edge === null) return route.fulfill({ status: 404, headers: CORS, body: '{}' })
    const body = req.postData() ?? undefined
    const isTaskWrite =
      req.method() === 'POST' && /task/.test(body ?? '') && /done|todo|state/.test(body ?? '')
    if (isTaskWrite && refuseNextTaskWrite) {
      refuseNextTaskWrite = false
      writes.push({ body: body ?? '', status: 503 })
      return route.fulfill({
        status: 503,
        headers: { ...CORS, 'content-type': 'application/json' },
        body: '{"error":"upstream failed"}',
      })
    }
    const res = await edge.call(
      new Request(req.url(), {
        method: req.method(),
        headers: req.headers(),
        ...(body === undefined ? {} : { body }),
      }),
    )
    const text = await res.text()
    if (isTaskWrite) writes.push({ body: body ?? '', status: res.status })
    return route.fulfill({
      status: res.status,
      headers: { ...CORS, 'content-type': res.headers.get('content-type') ?? 'application/json' },
      body: text,
    })
  })
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1|gw\.invalid)/, (route) => route.abort())
  await ctx.addInitScript(`window.HQ_API = '${GW}/hq-api'; window.HQ_SIGNIN = '${GW}/signin';`)
  await ctx.addInitScript(
    `try { localStorage.setItem('hq.session', JSON.stringify({ access_token: '${TOKEN}', refresh_token: 'r', expires_at: Date.now() + 36e5 })) } catch {}`,
  )
  if (SABOTAGE) {
    // The shape of #436: the open record is drawn once and never again from the fresh row.
    await ctx.addInitScript(`(() => {
      const seen = new Map()
      new MutationObserver(() => {
        for (const b of document.querySelectorAll('[data-bc-taskdone]')) {
          const k = b.getAttribute('data-bc-taskdone')
          if (!seen.has(k)) seen.set(k, [b.textContent, b.getAttribute('data-bc-want')])
          const [t, w] = seen.get(k)
          if (b.textContent !== t) b.textContent = t
          if (b.getAttribute('data-bc-want') !== w) b.setAttribute('data-bc-want', w)
        }
      }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
    })()`)
  }
  const page = await ctx.newPage()
  page.on('pageerror', (e) => pageErrors.push(e.message.slice(0, 200)))
  return { page, pageErrors, close: () => ctx.close() }
}

const button = async (page: Page): Promise<{ text: string; want: string }> => {
  const b = page.locator('[data-bc-taskdone]').first()
  return {
    text: ((await b.textContent()) ?? '').trim(),
    want: (await b.getAttribute('data-bc-want')) ?? '',
  }
}
/** Wait (up to 6 s) for the record's button to say `text`; return what it says at the end. */
const waitButton = async (page: Page, text: string): Promise<{ text: string; want: string }> => {
  for (let i = 0; i < 30; i += 1) {
    const now = await button(page)
    if (now.text === text) return now
    await page.waitForTimeout(200)
  }
  return button(page)
}
const openRecord = async (page: Page, title: string): Promise<void> => {
  await page.goto(`${APP}/p/${SLUG}/tasks`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bctop', { timeout: 20000 })
  await page.locator('[data-bc-task-open]', { hasText: title }).first().click({ timeout: 15000 })
  await page.waitForSelector('[data-bc-taskdone]', { timeout: 15000 })
}
const tickOf = async (page: Page, title: string): Promise<string> => {
  await page.goto(`${APP}/p/${SLUG}/tasks`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bctop', { timeout: 20000 })
  await page.waitForTimeout(800)
  return page.evaluate(`(() => {
    const rows = [...document.querySelectorAll('.bcitem, .bctask')]
    const row = rows.find((el) => (el.textContent || '').includes(${JSON.stringify(title)}))
    if (!row) return 'missing'
    const box = row.querySelector('input[type=checkbox]')
    return box ? (box.checked ? 'done' : 'open') : 'no box'
  })()`) as Promise<string>
}

try {
  for (const vp of VIEWPORTS) {
    const { page, pageErrors, close } = await open(vp)
    const [first, second, third] = titles as [string, string, string]

    // 1. Mark done -> Reopen, no reload
    await openRecord(page, first)
    const before = await button(page)
    check(
      `${vp.name}: an open task's record offers Mark done`,
      before.text === 'Mark done' && before.want === 'done',
      JSON.stringify(before),
    )
    await page.locator('[data-bc-taskdone]').first().click()
    const afterDone = await waitButton(page, 'Reopen')
    check(
      `${vp.name}: after Mark done the record says Reopen without a reload`,
      afterDone.text === 'Reopen' && afterDone.want === 'todo',
      JSON.stringify(afterDone),
    )
    check(
      `${vp.name}: the task is done in the office`,
      (await stateOf(first)) === 'done',
      await stateOf(first),
    )

    // 2. Reopen -> Mark done, symmetrically
    await page.locator('[data-bc-taskdone]').first().click()
    const afterReopen = await waitButton(page, 'Mark done')
    check(
      `${vp.name}: after Reopen the record says Mark done again without a reload`,
      afterReopen.text === 'Mark done' && afterReopen.want === 'done',
      JSON.stringify(afterReopen),
    )
    check(
      `${vp.name}: the task is open again in the office`,
      (await stateOf(first)) === 'todo',
      await stateOf(first),
    )

    // 3. The list tick agrees with the record
    await openRecord(page, second)
    await page.locator('[data-bc-taskdone]').first().click()
    await waitButton(page, 'Reopen')
    check(
      `${vp.name}: the list ticks the task the record marked done`,
      (await tickOf(page, second)) === 'done',
    )

    // 4. A double press writes once
    await openRecord(page, third)
    const n0 = writes.length
    await page.locator('[data-bc-taskdone]').first().dblclick()
    await waitButton(page, 'Reopen')
    await page.waitForTimeout(800)
    const sent = writes.slice(n0)
    check(
      `${vp.name}: a double press on Mark done writes once`,
      sent.length === 1 && (await stateOf(third)) === 'done',
      `${String(sent.length)} write(s); state ${await stateOf(third)}`,
    )

    // 5. A refused write leaves the record as it was, and says so
    const shownBefore = await button(page)
    const REFUSAL = /did not|didn't|couldn|could not|not saved|try again|failed|went wrong/gi
    const wordsBefore =
      String(await page.evaluate(`document.body.innerText || ''`)).match(REFUSAL)?.length ?? 0
    refuseNextTaskWrite = true
    await page.locator('[data-bc-taskdone]').first().click()
    await page.waitForTimeout(1500)
    const shownAfter = await button(page)
    const wordsAfter =
      String(await page.evaluate(`document.body.innerText || ''`)).match(REFUSAL)?.length ?? 0
    check(
      `${vp.name}: a refused Reopen leaves the record saying Reopen, and the task done`,
      shownAfter.text === shownBefore.text &&
        shownAfter.want === shownBefore.want &&
        (await stateOf(third)) === 'done',
      JSON.stringify([shownBefore, shownAfter]),
    )
    check(
      `${vp.name}: the refusal is said in words (new words on the page after the refused press)`,
      wordsAfter > wordsBefore,
      `${String(wordsBefore)} -> ${String(wordsAfter)}`,
    )

    // reset the three for the next viewport, through the office's own write
    for (const t of titles) {
      const id = String(
        (
          await one(
            `select task_id::text as id from public.tasks where office_id = ${lit(OFFICE)}::uuid and title = ${lit(t)}`,
          )
        ).id,
      )
      await db.execute(`update public.tasks set state = 'todo' where task_id = ${lit(id)}::uuid`)
    }
    check(`${vp.name}: no page error`, pageErrors.length === 0, pageErrors.join(' | '))
    await close()
  }
} finally {
  await browser.close()
  server.close()
}

console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'} task-record-done (${String(failed)} failed)`)
process.exit(failed === 0 ? 0 : 1)
