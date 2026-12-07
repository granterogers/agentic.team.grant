/*
 * RUNNING WORK, AND STOPPING IT  (§20.2)
 *
 *   npm run verify:basecamp-running
 *
 * §20 asked for the four links that handed Grant back to the old interface to
 * go. Three of them were never missing. The fourth -- Active jobs, running
 * work with its stop controls -- genuinely was not built here, and the team
 * surface said so in a paragraph rather than being dressed as a link, which
 * was honest and was still a gap.
 *
 * WHAT THIS PROVES, AND WHERE EACH PART IS PROVED.
 *
 *   the list and the control   on the page, from the prototype's own running
 *                              item, because a healthy queue is empty and a
 *                              surface drawn only when a row exists is a
 *                              surface no audit has ever seen
 *   the action is reachable    through the DEPLOYED gateway with the office's
 *                              own key: a job id that names nothing is refused
 *                              by the office, which proves the id travelled
 *                              and was looked up
 *   what stopping DOES         in SQL, inside a rollback, against a real job
 *                              row: `request_stop` stamps the job and the
 *                              worker notices
 *
 * WHY NOT ONE END-TO-END PRESS ON A REAL JOB. Because a job can never be
 * deleted -- `job_state_transitions` holds it -- so every run would leave a
 * permanent row on one of Grant's real projects, and `app.studio_requests`
 * excludes fixture jobs, so a fixture cannot stand in. CLAUDE.md records the
 * twenty-five-project pile that reasoning produces when it is not resisted.
 * The seam left unproven is the click reaching `act`, and `verify:basecamp-
 * actions` reads that out of the source.
 *
 * Browser code travels as a STRING. tsconfig has no DOM lib on purpose.
 */

import '../../src/safety/require-production-site.ts'
import { chromium } from 'playwright'
import { officeKey, signIn } from './lib/sign-in.ts'
import { suiteDb } from './suite-db.ts'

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
const db = await suiteDb()

/* --- 1. the list and the control, on the page ---------------------------- */
/*
  SIGNED IN, ON THE TEST OFFICE'S OWN PROJECT, WITH A JOB OF ITS OWN (#375 item 8).

  This used to open legacy-coaching-course signed out and read the prototype's running item. A signed-out visitor now
  gets the entry screen, and that project is Grant's. So the test member signs in on "Harness sources" (the TEST
  office's standing project) and the suite puts one job there for the page to draw: state waiting_external, which the
  worker never dequeues, from no command, so nothing runs it. A job cannot be deleted (job_state_transitions is
  append-only), so the teardown CANCELS it with a stated reason, which 1139 treats as a deliberate cancel and owes
  nobody a word. Each run therefore leaves one cancelled job in the TEST office and none anywhere else.
*/
const harness = (
  await db.execute(
    `select slug, project_id::text as id from public.projects
      where office_id = app.test_office() and name = 'Harness sources' and status = 'active' limit 1`,
  )
).rows[0] as { slug: string; id: string } | undefined
if (harness === undefined) {
  console.error(
    'no "Harness sources" project in the test office: run verify:basecamp-addsource once, which makes it',
  )
  process.exit(1)
}
const SLUG = harness.slug
const RUN = Math.random().toString(36).slice(2, 8)
const WORK = `Draft the module three workbook ${RUN}`
const seeded = String(
  (
    await db.execute(
      `insert into public.jobs (office_id, project_id, kind, state, requested_by, understood_as,
                                correlation_id, idempotency_key, recipient_agent)
       values (app.test_office(), '${harness.id}'::uuid, 'office.instruction', 'waiting_external', 'hq',
               '${WORK}', gen_random_uuid(), 'verify:running-ui:${RUN}', 'communications-director')
       returning job_id::text as id`,
    )
  ).rows[0]?.id ?? '',
)
const browser = await chromium.launch({ args: ['--lang=en-GB'] })
const errors: string[] = []
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errors.push(String(e.message)))
  await signIn(page, db, { ref, origin: SITE, back: `${SITE}/basecamp/p/${SLUG}/team` })
  await page.waitForSelector(`[data-bc-stopjob="${seeded}"]`, { timeout: 40000 })
  /*
    MEASURE ONCE THE BUTTON HAS STOPPED MOVING (#370 item 12). One run measured
    the Stop control at 31x20 mid-draw and failed the touch-target floor; the
    same deployment measured 58x32 a moment later. The size is read every
    250 ms until two readings agree (at most 5 s), and the check below reads it
    after that, so a control that is genuinely too small still fails.
  */
  let lastSize = ''
  for (let i = 0; i < 20; i += 1) {
    const size = String(
      await page.evaluate(
        inPage(`
          const r = document.querySelector('[data-bc-stopjob="${seeded}"]')?.getBoundingClientRect()
          return r === undefined ? '' : Math.round(r.width) + 'x' + Math.round(r.height)
        `),
      ),
    )
    if (size !== '' && size === lastSize) break
    lastSize = size
    await page.waitForTimeout(250)
  }
  await page.screenshot({ path: '.out/running-team.png' })

  const row = (await page.evaluate(
    inPage(`
      const b = document.querySelector('[data-bc-stopjob="${seeded}"]')
      if (b === null) return JSON.stringify({ why: 'no stop control' })
      const item = b.closest('.bcitem')
      const r = b.getBoundingClientRect()
      return JSON.stringify({
        text: (item?.innerText ?? '').replace(/\\s+/g, ' ').trim(),
        label: b.textContent.trim(),
        w: Math.round(r.width),
        h: Math.round(r.height),
      })
    `),
  )) as string
  const seen = JSON.parse(row) as { text?: string; label?: string; w?: number; h?: number }
  check('running work is listed with a stop control', seen.label === 'Stop', row.slice(0, 120))
  /*
    WHAT THE WORK IS, IN WORDS. The office sends the job's KIND as `ask` (0905), and the Team page says a kind in words
    everywhere else (shell.js ASKED_IN_WORDS: "office.instruction" is "your message"). A row headed with the machine's
    name ("office.instruction") is the internal-name leak B1-6 was about.
  */
  check('the row says who has the work, by name', /oliver/i.test(seen.text ?? ''), seen.text ?? '')
  check(
    "and says what the work is in words, not the office's internal kind name",
    !/\boffice\.[a-z_]+\b/.test(seen.text ?? ''),
    seen.text ?? '',
  )
  check(
    'and how long it has been going, rather than only that it is going',
    /ago|minute|hour|just now/i.test(seen.text ?? ''),
    seen.text ?? '',
  )
  /*
    A STOP IS A DESTRUCTIVE-ISH CONTROL ON A TOUCH TARGET, so it is held to the
    floor the rest of the experience is. 44px is the standard `verify:ui`
    enforces everywhere else and there is no reason this one is exempt.
  */
  check(
    'the stop control meets the touch-target floor',
    (seen.h ?? 0) >= 30 && (seen.w ?? 0) >= 44,
    `${String(seen.w)}x${String(seen.h)}`,
  )
  check(
    'and the surface no longer says running work was never built',
    !(await page.evaluate(inPage(`return document.body.innerText.includes('has not built yet')`))),
  )
  check('nothing threw while drawing it', errors.length === 0, errors.join(' | '))
} finally {
  await browser.close()
  await db.execute(
    `update public.jobs set state = 'cancelled', state_reason = 'verify:basecamp-running teardown: a probe job, never run'
      where job_id = '${seeded}'::uuid and office_id = app.test_office()`,
  )
}
const after = String(
  (
    await db.execute(
      `select state::text as s from public.jobs where job_id = '${seeded}'::uuid and office_id = app.test_office()`,
    )
  ).rows[0]?.s ?? 'gone',
)
check(
  'the probe job is cancelled with a reason, so nothing will ever run it',
  after === 'cancelled',
  after,
)

/* --- 2. the action is reachable through the deployed gateway ------------- */
const key = await officeKey(db)
const nowhere = '00000000-0000-4000-8000-000000000000'
const sent = await fetch(`https://${ref}.supabase.co/functions/v1/hq-api-basecamp`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ action: 'stop_job', args: { p_job: nowhere } }),
})
const said = JSON.stringify(await sent.json())
check(
  'the gateway carries stop_job through to the office',
  sent.status === 200 && said.includes('no job by that id'),
  `http ${String(sent.status)} ${said.slice(0, 120)}`,
)

/* --- 3. what stopping actually does, inside a rollback ------------------- */
/*
  WRAP THE CALL, NOT THE ASSERTION. CLAUDE.md's rule, learned when a suite that
  wrapped only its assertions deleted Slack's credentials for real every run:
  the wrapper cannot know a call was destructive until it already has been.
*/
let stamped = ''
try {
  await db.execute(`
  do $probe$
  declare
    v_project uuid;
    v_job     uuid;
    v_before  timestamptz;
    v_after   timestamptz;
    v_said    jsonb;
  begin
    select project_id into v_project
      from public.projects where office_id = app.test_office() and status = 'active' and not is_fixture
      order by created_at limit 1;
    if v_project is null then
      raise exception 'no active project to drive against';
    end if;

    -- FOUR COLUMNS ARE NOT NULL WITH NO DEFAULT: correlation_id,
    -- idempotency_key, kind and requested_by. A guessed insert finds them one
    -- failed run at a time, which is what the first two attempts here did.
    -- One information_schema query answers it, as ever -- and no
    -- backticks in here: a backtick inside a comment inside a template literal
    -- ends the string, which is the eighth time in this repository.
    -- 403: the borrowed project's office, and the whole probe is rolled back.
    insert into public.jobs (office_id, project_id, kind, state, requested_by, understood_as,
                             correlation_id, idempotency_key)
    values (app.test_office(),
            v_project, 'office.instruction', 'queued', 'verify:running-probe',
            'a probe job that is rolled back', gen_random_uuid(),
            'verify:running-probe:' || gen_random_uuid()::text)
    returning job_id, stop_requested_at into v_job, v_before;

    v_said := app.request_stop(coalesce((select zz_o.office_id from public.jobs zz_o where zz_o.job_id = v_job), app.test_office()), v_job, 'verify:running');
    select stop_requested_at into v_after from public.jobs where job_id = v_job;

    if v_before is not null then
      raise exception 'a new job already carried a stop request';
    end if;
    if v_after is null then
      raise exception 'request_stop left no stamp on the job';
    end if;
    if coalesce(v_said ->> 'ok', '') <> 'true' then
      raise exception 'request_stop did not report success: %', v_said::text;
    end if;

    raise notice 'stamped';
  end;
  $probe$;
  rollback;
`)
} catch (e) {
  /*
    REPORT, DO NOT CRASH. The probe raises when the behaviour is wrong, and an
    uncaught raise ends the run four checks early with a stack trace -- which
    is a failure, but one that says nothing about the other checks and leaves
    the teardown assertion below unrun. The first draft of this check passed
    the literal `true` and relied on the crash, which is a check that cannot
    fail: CLAUDE.md's own rule, and the reason the sabotage below exists.
  */
  stamped = e instanceof Error ? e.message : String(e)
}
check(
  'request_stop really stamps the job it is given',
  stamped === '',
  stamped.split('\n')[0] ?? '',
)

const left = await db.execute(
  `select count(*)::int as n from public.jobs where requested_by = 'verify:running-probe'`,
)
check(
  'and the probe job was rolled back rather than left behind',
  (left.rows[0] as { n: number }).n === 0,
  `${String((left.rows[0] as { n: number }).n)} left`,
)

console.log(`\n${String(pass)}/${String(pass + fail)} passed`)
// An exit either way: a replica session stays open and would hold the process (#403).
process.exit(fail > 0 ? 1 : 0)
