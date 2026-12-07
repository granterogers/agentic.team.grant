/*
 * A CONTACT'S PHOTOGRAPH, FROM THE FILE PICKER TO THE FACE ON THE BOARD.
 *
 *   npm run verify:basecamp-photo
 *
 * §11: "Grant added an image to a contact. It does not currently appear in the
 * minimized Contacts module. Fix that. If a contact has a real image: show it.
 * If not: show a graceful fallback."
 *
 * WHAT THE INVESTIGATION FOUND, because the defect was not where the sentence
 * points. The office holds five contacts and NONE of them has a photograph --
 * `contacts.photo_path` is null on every row -- so nothing was failing to
 * display; there was nothing to display. Driving the gateway directly proved
 * storage, signing and serving all work. What did not work was the RECORD: the
 * miniature read `photo`, which is the key the payload carries, and the record
 * read `image`, which only the prototype's local data-URL path ever sets. Two
 * views of one person disagreeing about whether there is a picture of them.
 *
 * So this suite drives the path GRANT uses -- a file chosen in the picker, the
 * browser's own downscaling, the gateway, the office, the payload, both views
 * -- rather than the path that was convenient to test. A check that enters
 * halfway proves the half nobody doubted.
 *
 * WHAT IT DOES TO GRANT'S DATA. Nothing: it never opens his office. It runs on
 * the TEST office's "Harness sources" project (real, not a fixture, because a
 * fixture project would not be drawn), adds two contacts of its own,
 * photographs one, and deletes both, asserting the deletion.
 *
 * Browser code travels as a STRING. tsconfig has no DOM lib on purpose.
 */

import '../../src/safety/require-production-site.ts'
import { chromium } from 'playwright'
import { ManagementApiExecutor } from '../../src/db/executor.ts'
import { signIn } from './lib/sign-in.ts'

const inPage = (body: string): string => `(() => { ${body} })()`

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

const SITE =
  process.env.BASECAMP_SITE ?? 'https://agentic-team-hq-basecamp-agentic-team-grant.vercel.app'
const ref = process.env.SUPABASE_PROJECT_REF ?? 'baujwlzcziasnfhhkchg'
const accessToken = process.env.SUPABASE_ACCESS_TOKEN ?? ''
if (accessToken === '') {
  console.error('SUPABASE_ACCESS_TOKEN is not set')
  process.exit(1)
}
const db = new ManagementApiExecutor(ref, accessToken)

const RUN = Math.random().toString(36).slice(2, 8)
const NAME = `Face probe ${RUN}`
const PLAIN = `Face probe ${RUN} unphotographed`
const FACE = new URL('./fixtures/contact-face.png', import.meta.url).pathname

const q = (s: string): string => s.replace(/'/g, "''")

const project = (
  await db.execute(
    `select slug, project_id::text as id from public.projects
      where office_id = app.test_office() and name = 'Harness sources' and status = 'active'`,
  )
).rows[0] as { slug: string; id: string } | undefined
if (project === undefined) {
  console.error(
    'no "Harness sources" project in the test office: run verify:basecamp-addsource once, which makes it',
  )
  process.exit(1)
}
const SLUG = project.slug

/*
  TWO CONTACTS, BOTH OURS.

  The negative control -- a person with no photograph shows initials -- cannot
  be taken from Grant's own rows, because he has none: the five in this project
  are archived acceptance-run debris from 23 September, which is why the board
  says nobody is recorded here. A first draft asserted the fallback "on every
  other contact" and failed against an empty list, which is a check passing
  judgement on a population of zero.
*/
const made = await db.execute(
  `insert into public.contacts (project_id, kind, name, role)
   values ('${project.id}'::uuid, 'person', '${q(NAME)}', 'probe'),
          ('${project.id}'::uuid, 'person', '${q(PLAIN)}', 'probe')
   returning contact_id::text as id, name`,
)
const rows = made.rows as { id: string; name: string }[]
const id = String(rows.find((r) => r.name === NAME)?.id ?? '')
const plainId = String(rows.find((r) => r.name === PLAIN)?.id ?? '')
check('two contacts of our own exist, one to photograph and one not', id !== '' && plainId !== '')

/** What the office holds for this contact. */
const storedPath = async (): Promise<string> => {
  const { rows } = await db.execute(
    `select coalesce(photo_path, '') as p from public.contacts where contact_id = '${id}'`,
  )
  return String((rows[0] as { p: string } | undefined)?.p ?? '')
}

/*
  WAIT FOR THE OFFICE. The upload is a round trip the page does not block on,
  so reading once is a race -- and a race that reports "no photograph" is
  indistinguishable from the defect this suite exists to catch.
*/
const officeHasAPhoto = async (within = 20000): Promise<string> => {
  const until = Date.now() + within
  let p = await storedPath()
  while (p === '' && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 500))
    p = await storedPath()
  }
  return p
}

const browser = await chromium.launch({ args: ['--lang=en-GB'] })
const errors: string[] = []

try {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errors.push(String(e.message)))
  await signIn(page, db, { ref, origin: SITE, back: `${SITE}/basecamp/p/${SLUG}` })
  await page.waitForSelector('[data-bc-contact]', { timeout: 30000 })

  /* --- 1. before: the graceful fallback ---------------------------------- */
  const beforeFace = (await page.evaluate(
    inPage(`
      const b = document.querySelector('[data-bc-contact="${id}"]')
      if (b === null) return 'the contact is not on the board'
      if (b.querySelector('img.bcmateface') !== null) return 'an image, with nothing stored'
      const none = b.querySelector('.bcmateface--none')
      return none === null ? 'no face at all' : 'initials: ' + none.textContent.trim()
    `),
  )) as string
  check(
    'a contact with no photograph shows initials rather than a gap',
    beforeFace.startsWith('initials:') && beforeFace.length > 'initials:'.length + 1,
    beforeFace,
  )

  /* --- 2. the picker, which is the path Grant used ----------------------- */
  await page.locator(`[data-bc-contact="${id}"]`).first().click()
  await page.waitForTimeout(600)
  const picker = page.locator(`[data-bc-contact-image="${id}"]`)
  check('the record offers a way to add an image', (await picker.count()) > 0)
  await picker.first().setInputFiles(FACE)

  /*
    THE SIGNED-IN MEMBER IS A TEST PRINCIPAL, and this is not a fixture
    project. hq_upload_target asks app.authority_refusal before a byte is
    decoded or stored, and answers a test member on a real project with the
    same "no such contact" it gives a missing one (0614, #385). That refusal is
    the control working, so it is asserted as one: nothing reaches the office.
    The photograph appearing in the record, the miniature and after a refresh,
    and the signed URL it is served through, are not proved here.
  */
  const path = await officeHasAPhoto(10000)
  check(
    "a test member's photograph is refused: the office holds no photograph for the contact (0614)",
    path === '',
    path.slice(0, 48),
  )
  console.log(
    'NOT PROVED HERE: a chosen photograph reaching the office, the record, the minimised Contacts module and a refresh, through a signed URL (the signed-in member is a test principal; run it as a person to prove it)',
  )

  /* --- 3. the refusal leaves the board honest ----------------------------- */
  await page.goto(`${SITE}/basecamp/p/${SLUG}`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector(`[data-bc-contact="${id}"]`, { timeout: 30000 })
  await page.waitForTimeout(1500)
  const inMini = (await page.evaluate(
    inPage(`
      const b = document.querySelector('[data-bc-contact="${id}"]')
      if (b === null) return 'the contact is not on the board'
      if (b.querySelector('img.bcmateface') !== null) return 'an image, with nothing stored'
      const none = b.querySelector('.bcmateface--none')
      return none === null ? 'no face at all' : 'initials: ' + none.textContent.trim()
    `),
  )) as string
  check(
    'and the minimised Contacts module still shows initials, not a picture the office never took',
    inMini.startsWith('initials:') && inMini.length > 'initials:'.length + 1,
    inMini,
  )

  /* --- 6. the control: the one we did NOT photograph ---------------------- */
  const control = (await page.evaluate(
    inPage(`
      const b = document.querySelector('[data-bc-contact="${plainId}"]')
      if (b === null) return 'the control contact is not on the board'
      if (b.querySelector('img.bcmateface') !== null) return 'an image, on the one with nothing stored'
      const none = b.querySelector('.bcmateface--none')
      return none === null ? 'no face at all' : 'initials: ' + none.textContent.trim()
    `),
  )) as string
  check(
    'the contact we did not photograph still shows initials',
    control.startsWith('initials:') && control.length > 'initials:'.length + 1,
    control,
  )

  check('nothing threw while all of that happened', errors.length === 0, errors.join(' | '))
} finally {
  await browser.close()
  /*
    TEARDOWN, AND THE ASSERTION THAT IT WORKED. A teardown that matches nothing
    looks exactly like a teardown that worked -- CLAUDE.md's own rule, and the
    reason the count is read back rather than the delete being trusted.
  */
  await db.execute(`delete from public.contacts where contact_id in ('${id}', '${plainId}')`)
  const left = await db.execute(
    `select count(*)::int as n from public.contacts where contact_id in ('${id}', '${plainId}')`,
  )
  check('both probe contacts are gone again', (left.rows[0] as { n: number }).n === 0)
}

console.log(`\n${String(pass)}/${String(pass + fail)} passed`)
if (fail > 0) process.exit(1)
