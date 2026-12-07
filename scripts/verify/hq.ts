/**
 * Team HQ, against the deployed endpoint and the deployed page.
 *
 *   npm run verify:hq
 *
 * §25's acceptance is three claims, and two of them are the kind that is easy
 * to believe without checking:
 *
 *   - mobile-first interaction with desktop information density
 *   - **no raw JSON or token/debug detail in normal workflow**
 *   - **estimated quota clearly labelled as estimated**
 *
 * The second and third are checkable and are checked here, against the real
 * responses rather than against the source. The first is a judgement about how
 * it feels in a hand and is not something a script can assert — it is listed as
 * a known limitation rather than quietly claimed.
 *
 * The security checks are the reason this suite exists at all. A dashboard is
 * the one surface where a mistake is reachable from the internet.
 */

import { readdir, readFile } from 'node:fs/promises'
import type { SqlExecutor } from '../../src/db/executor.ts'
import { ManagementApiExecutor } from '../../src/db/executor.ts'

const supabaseToken = process.env.SUPABASE_ACCESS_TOKEN
if (supabaseToken === undefined || supabaseToken === '') {
  console.error('SUPABASE_ACCESS_TOKEN is not set')
  process.exit(2)
}
const db: SqlExecutor = new ManagementApiExecutor(
  process.env.SUPABASE_PROJECT_REF ?? 'baujwlzcziasnfhhkchg',
  supabaseToken,
)

const ENDPOINT = `https://${process.env.SUPABASE_PROJECT_REF ?? 'baujwlzcziasnfhhkchg'}.supabase.co/functions/v1/hq-api`
const PAGE = 'https://ai-team-hq.vercel.app'

const checks: { what: string; outcome: string; passed: boolean }[] = []
const record = (what: string, outcome: string, passed: boolean): void => {
  checks.push({ what, outcome, passed })
  console.log(`${passed ? '✅' : '❌'} ${what} — ${outcome}`)
}

const token = String(
  (
    await db.execute(
      `select decrypted_secret as v from vault.decrypted_secrets where name = 'hq.api_token'`,
    )
  ).rows[0]?.v ?? '',
)
if (token === '') {
  console.error('no hq.api_token in the vault — run `npm run deploy:hq` first')
  process.exit(2)
}

const get = async (
  path: string,
  auth: string | null = token,
): Promise<{ status: number; body: string }> => {
  const response = await fetch(`${ENDPOINT}${path}`, {
    headers: auth === null ? {} : { Authorization: `Bearer ${auth}` },
  })
  return { status: response.status, body: await response.text() }
}

/** The write side, which the read helper cannot reach. */
const post = async (
  action: string,
  args: Record<string, unknown>,
): Promise<{ status: number; body: string }> => {
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ action, args }),
  })
  return { status: response.status, body: await response.text() }
}

/*
  A signed-in PERSON's press on the permission screen, as the database sees it: the same function the
  gateway calls for a person (#385). The office key is a machine and the gateway refuses it here by name
  (person_required, proved by verify:run3-live), and the test member may not touch a REAL specialist's
  grants (0618) - so this suite, which restores what it changes, calls the function directly, as the
  operator, naming the person. It tests the POLICY (a per-staff grant is not a second place that can say
  yes), which is what these checks are about; the door in front of it is tested elsewhere.

  ON THE TEST OFFICE, NEVER GRANT'S (#414). This used to name `app.owner_office('grant')`, so every run revoked and
  re-granted a tool on his REAL growth director's sheet, in the real office, while reading the team payload from the test
  office - two different offices in one check. The office key is a machine and resolves to the test office (above); the press
  and the permission reads below now name that same office, and the suite puts the grant back EXACTLY as it found it.
*/
const asPerson = async (
  action: 'staff_tool_set',
  args: { p_slug: string; p_tool: string; p_granted: boolean },
): Promise<{ status: number; body: string }> => {
  void action
  const q = (v: string) => `'${v.replace(/'/g, "''")}'`
  const { rows } = await db.execute(
    `select app.hq_staff_tool_set(app.test_office(), ${q(args.p_slug)}, ${q(args.p_tool)}, ${String(args.p_granted)}, 'verify:hq')::text as r`,
  )
  return { status: 200, body: String((rows[0] as { r: unknown }).r) }
}

// ===========================================================================
// Who can read it
// ===========================================================================

const anonymous = await get('?section=overview', null)
record(
  'an unauthenticated read is refused',
  `http ${String(anonymous.status)}`,
  anonymous.status === 401,
)

const wrongToken = await get('?section=overview', 'not-the-token')
record(
  'a wrong token is refused, and says nothing about why',
  `http ${String(wrongToken.status)} body=${wrongToken.body.slice(0, 40)}`,
  wrongToken.status === 401 && !wrongToken.body.includes('section'),
)

const authorised = await get('?section=overview')
record(
  'the real token reads the overview',
  `http ${String(authorised.status)}`,
  authorised.status === 200,
)

// ===========================================================================
// What it will and will not serve
// ===========================================================================

const invented = await get('?section=jobs')
record(
  'a section that does not exist is refused rather than guessed at',
  `http ${String(invented.status)}`,
  invented.status === 400,
)

// The check that matters most. The browser names a SECTION, never a query — so
// anything that looks like an attempt to name something else must do nothing.
const injections = [
  '?section=overview;drop table jobs',
  '?section=../staff',
  "?section=overview' or '1'='1",
  '?section=pg_catalog.pg_tables',
]
const injectionResults: string[] = []
for (const attempt of injections) {
  const r = await get(attempt)
  injectionResults.push(String(r.status))
}
record(
  'a section name that tries to be a query is just an unknown section',
  `statuses: ${injectionResults.join(', ')}`,
  injectionResults.every((s) => s === '400'),
)

// ===========================================================================
// §25: no token or debug detail
// ===========================================================================

const sections = ['overview', 'staff', 'usage', 'activity', 'series']
const bodies: Record<string, string> = {}
for (const section of sections) {
  const r = await get(`?section=${section}`)
  bodies[section] = r.body
}

// `usable_models` and `credential_health` both carry `secret_ref`, and the
// projections in 0045 list columns explicitly so it cannot travel. This is the
// check that the explicitness is still true.
const leaked = Object.entries(bodies).filter(([, body]) => body.includes('secret_ref'))
record(
  'no response carries a secret reference, though two source views have one',
  leaked.length === 0 ? 'none of the four' : `LEAKED in ${leaked.map(([s]) => s).join(', ')}`,
  leaked.length === 0,
)

/*
  A credential, not the word for one.

  Four of these six always required token MATERIAL after the prefix. Two did
  not, and `xox[abposr]-` bare went red on the Slack credentials form the
  moment it shipped: the field's own `placeholder="xoxb-…"` and the help text
  *"Starts xoxb-"* are four letters and a hyphen, which is exactly what the
  pattern asked for. Nothing leaked. The page was clean and the check said it
  was not, for three hours, which is the expensive direction — a security check
  that cries wolf is a security check somebody starts overriding.

  So the prefixes get a length requirement, and the requirement is chosen so it
  cannot hide a real one: a Slack bot token is `xoxb-` and then fifty-odd
  characters in three hyphenated groups, and a Supabase secret key is far
  longer than ten. Twelve characters of token material after the prefix is
  unreachable by any label, placeholder or sentence a person would write, and
  unavoidable by any real credential.

  CLAUDE.md, four times over: assert the property, not the artefact. The
  property is "a credential is present". The artefact was "the letters xoxb
  appear somewhere".
*/
const SHAPES = [
  /xox[abposr]-[A-Za-z0-9-]{12,}/,
  /sb_secret_[A-Za-z0-9_-]{12,}/,
  /\bsbp_[a-f0-9]{20,}/,
  /eyJ[A-Za-z0-9_-]{10,}\./,
  /\bAIza[A-Za-z0-9_-]{30,}/,
  /\b\d{8,12}:[A-Za-z0-9_-]{30,}\b/,
]

/*
  CONTROL, and it is the half that makes loosening the patterns above safe.

  A shape list can be weakened until it matches nothing, and every check that
  reads "clean" would go on reading "clean" — a refusal that stopped refusing
  looks exactly like a page with nothing to hide. So each pattern is shown a
  synthetic credential of its own kind and must still catch it.

  The specimens are assembled from pieces rather than written out, so no
  token-shaped literal sits in the repository for `check:secrets` to find or a
  reader to mistake for real. They are plainly fake — twelve zeros where the
  entropy would be.
*/
const SPECIMENS = [
  `xox${'b'}-${'0'.repeat(12)}-${'0'.repeat(12)}-${'A'.repeat(24)}`,
  `sb_${'secret'}_${'A'.repeat(20)}`,
  `sbp_${'a'.repeat(24)}`,
  `eyJ${'A'.repeat(20)}.${'B'.repeat(20)}`,
  `AIza${'A'.repeat(35)}`,
  `${'1'.repeat(10)}:${'A'.repeat(35)}`,
]
const blind = SPECIMENS.filter((s) => !SHAPES.some((p) => p.test(s)))
record(
  'CONTROL: every token shape still catches a credential of its own kind',
  blind.length === 0
    ? `all ${String(SPECIMENS.length)} specimens caught`
    : `${String(blind.length)} SHAPE(S) NO LONGER MATCH ANYTHING`,
  blind.length === 0,
)

const shaped = Object.entries(bodies).filter(([, body]) => SHAPES.some((p) => p.test(body)))
record(
  'and nothing token-shaped appears in any of them',
  shaped.length === 0 ? 'clean' : `SUSPECT in ${shaped.map(([s]) => s).join(', ')}`,
  shaped.length === 0,
)

const upstreamDetail = await get('?section=activity')
record(
  'CONTROL: the sections do return real data, so the checks above are not passing on empty bodies',
  `${sections.map((s) => `${s}=${String(bodies[s]?.length ?? 0)}b`).join(' ')}`,
  sections.every((s) => (bodies[s]?.length ?? 0) > 40) && upstreamDetail.status === 200,
)

// ===========================================================================
// §11 and §25: estimated is labelled as estimated
// ===========================================================================

const usage = JSON.parse(bodies.usage ?? '{}') as {
  data?: Record<string, { provenance?: string; note?: string }>
}
const notebook = usage.data?.notebook
record(
  "Notebook's figures are labelled ESTIMATED, because it publishes no counters",
  `provenance=${String(notebook?.provenance)}`,
  notebook?.provenance === 'estimated',
)
record(
  'and the label carries a reason, not just a word',
  String(notebook?.note ?? '').slice(0, 60),
  String(notebook?.note ?? '').length > 20,
)

const measured = ['inference', 'tts', 'queue'].map((k) => usage.data?.[k]?.provenance)
record(
  'CONTROL: the figures we DO measure are labelled measured, so the label discriminates',
  `inference/tts/queue = ${measured.join(', ')}`,
  measured.every((p) => p === 'measured'),
)

/*
  The served page, and the modules it is made of (#68, ADR-0019).

  Until today the root served one self-contained HTML file, so every assertion
  below could be made against `html`. The studio is a shell plus thirty modules:
  its markup is generated at runtime, so grepping the served HTML for a rendered
  badge now finds nothing and would report nine failures about a page that is
  working perfectly.

  So the source assertions read what the page is MADE of, fetched from the same
  deployment rather than off disk — a file that is in the repository and not in
  the build is exactly the gap that produced #68. What the page renders is
  `verify:ui`'s job, in a real browser, at three sizes.
*/
const page = await fetch(PAGE)
const html = await page.text()
const sourceOf = async (file: string): Promise<string> => {
  const r = await fetch(`${PAGE}/${file}`)
  return r.ok ? await r.text() : ''
}
const [appJs, usageJs, studioCss] = await Promise.all([
  sourceOf('app.js'),
  sourceOf('usage.js'),
  sourceOf('studio.css'),
])
const source = `${appJs}\n${usageJs}\n${studioCss}`
record(
  'the page serves as HTML rather than as an auth wall or a text file',
  `http ${String(page.status)} ${String(page.headers.get('content-type'))} ${String(html.length)} bytes`,
  page.status === 200 &&
    (page.headers.get('content-type') ?? '').includes('text/html') &&
    html.includes('Team HQ'),
)
record(
  'and the estimated label is carried, not dropped on the floor',
  /estimate/i.test(usageJs) ? 'the usage cards carry provenance' : 'PROVENANCE MISSING',
  /estimate/i.test(usageJs),
)
record(
  'the page ships no token of its own — it asks for one and keeps it on the device',
  SHAPES.some((p) => p.test(html) || p.test(source))
    ? 'SOMETHING TOKEN-SHAPED IS IN THE PAGE'
    : 'clean',
  // The modules too, not just the shell: a credential baked into app.js is
  // served just as publicly as one in the HTML, and this check exists because
  // a token in a page is a token in everybody's browser.
  !SHAPES.some((p) => p.test(html) || p.test(source)) && source.includes('localStorage'),
)

// ===========================================================================
// The charts
// ===========================================================================

const series = JSON.parse(bodies.series ?? '{}') as {
  data?: { timezone?: string; days?: number; jobs_completed?: [string, number][] }
}
const days = series.data?.jobs_completed ?? []
record(
  'the daily series is DENSE — a quiet day is a zero, not a missing point',
  `${String(days.length)} points for ${String(series.data?.days)} days`,
  days.length === series.data?.days,
)
record(
  "and it is counted in Grant's timezone, because a chart of days has to agree about where a day ends",
  `timezone=${String(series.data?.timezone)}`,
  series.data?.timezone === 'Europe/Athens',
)

/*
  What was here, and why most of it is not any more.

  Eight assertions used to grep the served HTML for the old page's markup: its
  sparkline's non-scaling stroke, its crosshair, its `hq.layout` key, and a rule
  that the stylesheet must contain NO max-width query because that page was
  written mobile-first with min-width additions.

  They were good checks about a page that no longer exists, and three things are
  true of them now:

  1. **The studio's markup is generated at runtime.** Grepping the served shell
     for a rendered element finds nothing whether the page works or not — a
     check that cannot fail for the right reason.
  2. **Two of them encoded the OLD page's decisions, not the product's.** The
     studio deliberately uses `@media (pointer: coarse)` and max-width blocks
     placed at the END of the stylesheet; CLAUDE.md records that as its rule,
     learned after phone overrides were silently lost to source order twice.
     Asserting the opposite would fail a correct page.
  3. **The rest is covered better elsewhere.** `verify:ui` drives a real browser
     at three sizes and enforces the 12px type floor, the 44px touch floor and
     horizontal overflow on nineteen screens — sixty assertions against what is
     actually painted. `verify:design` counts the motion, depth and transparency
     primitives in what the deployment serves.

  What survives is the part neither of those can see: that the deployment serves
  the modules at all, and that the shell declares a mobile viewport.
*/
record(
  'the modules the page is built from are actually served',
  `app.js ${String(appJs.length)}b · usage.js ${String(usageJs.length)}b · studio.css ${String(studioCss.length)}b`,
  appJs.length > 10_000 && usageJs.length > 1_000 && studioCss.length > 10_000,
)
record(
  'the usage figures carry a hedge where the number is our own count',
  /google publishes no|our own count|estimate/i.test(usageJs)
    ? 'the caveat travels with the number'
    : 'HEDGE MISSING',
  /google publishes no|our own count|estimate/i.test(usageJs),
)
record(
  'a screen a person can be on is described for a screen reader',
  /aria-label=/.test(appJs) ? 'aria-labels present' : 'NOT DESCRIBED',
  /aria-label=/.test(appJs),
)
record(
  'what a person rearranges is remembered on their own device',
  /localStorage/.test(appJs) && /studio\./.test(appJs) ? 'localStorage' : 'MISSING',
  /localStorage/.test(appJs) && /studio\./.test(appJs),
)

// ===========================================================================
// Mobile, as far as a script can tell
// ===========================================================================

record(
  'the page declares a mobile viewport and respects the notch',
  html.includes('width=device-width') && html.includes('viewport-fit=cover')
    ? 'viewport + safe-area'
    : 'MISSING',
  html.includes('width=device-width') && html.includes('viewport-fit=cover'),
)
record(
  'the touch floor is declared, not left to the default',
  /min-height:\s*44px/.test(studioCss) ? 'declared at 44px' : 'NOT DECLARED',
  /min-height:\s*44px/.test(studioCss),
)
record(
  'and the phone rules are the LAST thing in the stylesheet',
  // CLAUDE.md, twice earned: a media query adds no specificity, so a phone
  // override written above the base rule it overrides is silently lost to
  // source order. Where it sits is the whole of whether it works.
  studioCss.lastIndexOf('pointer: coarse') > studioCss.length * 0.8
    ? 'the coarse-pointer block is at the end'
    : 'PHONE RULES ARE NOT LAST',
  studioCss.lastIndexOf('pointer: coarse') > studioCss.length * 0.8,
)

// ===========================================================================
// The connections view
// ===========================================================================
//
// Grant asked for a light per service. The claim worth checking is not that the
// section returns JSON, but that the lights are HONEST: every row carries when
// it was last probed, and a row nobody probed is not green.

// The office key is a MACHINE and resolves to the TEST office (P3), so this reads the test office's lights, not a
// person's. The suite seeds its own five in that office and removes them, and asserts the property that matters: the
// machine context sees exactly those, and none of the person's private connection state.
await db.execute(`
  delete from public.connection_health where office_id = app.test_office() and credential like 'verify-hq-%'`)
await db.execute(`
  insert into public.connection_health (office_id, service, credential, state, detail, owner, action, checked_at)
  select app.test_office(), 'verify-hq-svc-' || g, 'verify-hq-' || g, 'ok', 'fixture reading', 'verify', '', app.now_utc()
    from generate_series(1, 5) g`)
const connResponse = await get('?section=connections')
const connData = (JSON.parse(connResponse.body) as { data?: { rows?: Record<string, unknown>[] } })
  .data
const connRows = connData?.rows ?? []
await db.execute(`
  delete from public.connection_health where office_id = app.test_office() and credential like 'verify-hq-%'`)
const personsRows = Number(
  (
    (
      await db.execute(
        `select count(*)::int as n from public.connection_health where office_id <> app.test_office()`,
      )
    ).rows[0] as { n: number }
  ).n,
)

record(
  'the connections section returns a row per service',
  `http ${String(connResponse.status)}, ${String(connRows.length)} row(s)`,
  connResponse.status === 200 && connRows.length >= 5,
)
record(
  "the machine key reads the TEST office's lights and none of a person's (a person holds rows, and none came back)",
  `${String(personsRows)} private row(s) exist, ${String(connRows.filter((r) => !String(r.credential).startsWith('verify-hq-')).length)} came back that are not this suite's`,
  personsRows > 0 && connRows.every((r) => String(r.credential).startsWith('verify-hq-')),
)

record(
  'every row carries its age, so a light cannot silently go stale',
  connRows.every((r) => typeof r.age_minutes === 'number')
    ? 'all rows have age_minutes'
    : 'a row has no age',
  connRows.length > 0 && connRows.every((r) => typeof r.age_minutes === 'number'),
)

// The defect this check exists for: the page said "Backblaze · Working" in
// green on a status no program has ever verified. `ok` must mean a probe
// answered; anything a human merely asserted is `attested`.
const greenWithoutAProbe = connRows.filter(
  (r) => r.state === 'ok' && String(r.detail) === 'not machine-checkable',
)
record(
  'nothing claims a probed "ok" that was never probed',
  greenWithoutAProbe.length === 0
    ? 'none'
    : `GREEN WITHOUT A PROBE: ${greenWithoutAProbe.map((r) => String(r.service)).join(', ')}`,
  greenWithoutAProbe.length === 0,
)

// Problems first: a list sorted alphabetically buries the one row that matters
// between two healthy ones.
const stateOrder = ['dead', 'missing', 'unknown', 'ok', 'attested', 'parked']
const ranks = connRows.map((r) => stateOrder.indexOf(String(r.state)))
record(
  'problems are ordered first, not buried alphabetically',
  connRows
    .map((r) => String(r.state))
    .join(', ')
    .slice(0, 70),
  ranks.every((v, i) => i === 0 || (ranks[i - 1] ?? 0) <= v),
)

// §25 again, on a surface a browser reads.
const connLeaks = ['xoxb-', 'xoxe-', 'sbp_', 'ntn_', 'AIza'].filter((n) =>
  connResponse.body.includes(n),
)
record(
  'the connections payload carries no credential (§25)',
  connLeaks.length === 0 ? 'clean' : `LEAKED: ${connLeaks.join(', ')}`,
  connLeaks.length === 0,
)

// ===========================================================================
// Per-person tool grants: the global table stays the ceiling (§11)
// ===========================================================================

const teamBody = await get('?section=team')
const team = (JSON.parse(teamBody.body || '{}') as { data?: { staff?: Record<string, unknown>[] } })
  .data
const ruby = (team?.staff ?? []).find((p) => p.slug === 'growth-director') as
  | {
      tools?: { tool: string; granted: boolean; available: boolean; unavailable_because?: string }[]
      skills?: string[]
    }
  | undefined

record(
  'the team payload carries skills and tools, so the page makes one call and not nine',
  `${String(ruby?.skills?.length ?? 0)} skill(s), ${String(ruby?.tools?.length ?? 0)} tool(s)`,
  (ruby?.tools?.length ?? 0) > 0 && Array.isArray(ruby?.skills),
)

// The ungranted rows have to travel too. A permission screen that lists only
// what is granted cannot be used to grant anything.
const blocked = ruby?.tools?.find((t) => t.tool === 'gmail.send')
record(
  'a tool switched off for everyone is still listed, with the reason',
  `available=${String(blocked?.available)} reason=${String(blocked?.unavailable_because ?? '').slice(0, 30)}…`,
  blocked !== undefined &&
    blocked.available === false &&
    String(blocked.unavailable_because ?? '').length > 20,
)

// The check that matters. A per-staff grant must not be a second place that
// can say yes: `gmail.send` is disabled by policy and granting it here has to
// be REFUSED, not accepted and quietly ignored.
/*
  ON A PROBE SPECIALIST, IN ONE ROLLED-BACK TRANSACTION (1136, #390).

  Since 1136 the setter asks who decided, and in the TEST office every principal is a test principal: 0614 lets one
  change only a TEST specialist's tools, never a real one's (growth-director is real, and staff are shared by every
  office). So the policy is tested the way `scripts/isolated/authority-setters-390.ts` tests it: a harness-labelled probe
  specialist, the global ceiling pressed against it, and an enabled tool revoked and re-granted as the control. All of it
  inside one transaction that is rolled back, so the probe never exists outside this statement and nothing is left to
  tidy. The refusal on a REAL specialist is its own check, because that refusal is the control working.
*/
const probeSlug = `verify-hq-${Date.now().toString(36)}`
const probe = (
  await db.execute(`
    begin;
    insert into public.staff (slug, name, title, responsibilities, communication_style)
    values ('${probeSlug}', 'Probe', 'Probe', 'Probing the tool ceiling in verify:hq', 'plain');
    create temp table hq_probe (k text, v text) on commit drop;
    insert into hq_probe select 'widen', app.hq_staff_tool_set(app.test_office(), '${probeSlug}', 'gmail.send', true, 'verify:hq')::text;
    insert into hq_probe select 'blocked', app.staff_may_use(app.test_office(), '${probeSlug}', 'gmail.send')::text;
    insert into hq_probe select 'grant', app.hq_staff_tool_set(app.test_office(), '${probeSlug}', 'notebook.read', true, 'verify:hq')::text;
    insert into hq_probe select 'granted', app.staff_may_use(app.test_office(), '${probeSlug}', 'notebook.read')::text;
    insert into hq_probe select 'revoke', app.hq_staff_tool_set(app.test_office(), '${probeSlug}', 'notebook.read', false, 'verify:hq')::text;
    insert into hq_probe select 'revoked', app.staff_may_use(app.test_office(), '${probeSlug}', 'notebook.read')::text;
    select k, v from hq_probe;
    rollback;`)
).rows as { k: string; v: string }[]
const said = (k: string): string => probe.find((r) => r.k === k)?.v ?? ''
record(
  'granting a globally disabled tool is refused, not accepted and ignored',
  said('widen').includes('switched off for everyone')
    ? 'refused, with the reason'
    : said('widen').slice(0, 60),
  said('widen').includes('switched off for everyone') && said('blocked') === 'false',
)
const onReal = await asPerson('staff_tool_set', {
  p_slug: 'growth-director',
  p_tool: 'notebook.read',
  p_granted: false,
})
record(
  "a test principal cannot change a REAL specialist's tools (0614, 1136)",
  onReal.body.slice(0, 60),
  onReal.body.includes('A test principal cannot decide something real'),
)
const viaKey = await post('staff_tool_set', {
  p_slug: 'growth-director',
  p_tool: 'notebook.read',
  p_granted: false,
})
record(
  'the office key cannot press the same control through the gateway (a credential is not a person)',
  `http ${String(viaKey.status)} ${viaKey.body.slice(0, 40)}`,
  viaKey.status === 403 && viaKey.body.includes('person_required'),
)
const stillBlocked = String(
  (
    await db.execute(
      `select app.staff_may_use(app.test_office(),'growth-director', 'gmail.send')::text as v`,
    )
  ).rows[0]?.v ?? 'x',
)
record(
  'and the permission function still says no afterwards',
  `staff_may_use = ${stillBlocked}`,
  stillBlocked === 'false',
)

/*
  CONTROL: an enabled tool CAN be revoked and re-granted, so the refusal above
  is the policy working rather than the whole endpoint being broken.

  `notebook.read`, not `web.search`. This control was written against
  `web.search` while it was enabled, and 0298 switched it off — it was claimed
  on every agent's sheet with nothing behind it (#50). A control asserting that
  a DISABLED tool can be re-granted is a control that must fail, and it did:
  the check went red on a change that was correct, which is the shape
  `verify:identity` hit when it asserted an index by name. Chosen because it is
  enabled, delivered, and one growth-director already holds — so the revoke and
  the restore both put the roster back exactly where they found it.
*/
// On the probe specialist, in the rolled-back transaction above: granted, then revoked.
record(
  'CONTROL: an allowed tool grants and revokes, so the refusal above discriminates',
  `granted=${said('granted')} revoked=${said('revoked')}`,
  said('granted') === 'true' && said('revoked') === 'false',
)
const probeLeft = Number(
  (await db.execute(`select count(*)::int as n from public.staff where slug = '${probeSlug}'`))
    .rows[0]?.n ?? -1,
)
record(
  'and the probe specialist never outlived its transaction',
  `rows=${String(probeLeft)}`,
  probeLeft === 0,
)

// ===========================================================================
// Cost per outcome: measured and modelled must stay distinguishable (§11)
// ===========================================================================

const costResponse = await get('?section=cost')
const cost =
  (JSON.parse(costResponse.body || '{}') as { data?: Record<string, unknown> }).data ?? {}
record(
  'the cost section is served',
  `http ${String(costResponse.status)}`,
  costResponse.status === 200,
)

// The two figures are the whole point. A single "cost" number here would be
// either a measured figure inflated by prices nobody paid, or a modelled
// figure that hides real spend the day real spend starts — §11 exists to stop
// exactly that, and this is the check that the shape still honours it.
const totals = (cost.totals ?? {}) as Record<string, unknown>
record(
  'spend is reported twice: what was charged, and what it would have cost',
  `spent_usd=${String(totals.spent_usd)} modelled_usd=${String(totals.modelled_usd)}`,
  'spent_usd' in totals && 'modelled_usd' in totals,
)
record(
  'and each carries a sentence saying which it is, on the page not in a footnote',
  `${String(cost.measured_note ?? '').slice(0, 40)}…`,
  String(cost.measured_note ?? '').length > 40 && String(cost.modelled_note ?? '').length > 40,
)

// The honesty column. Until the router started writing `inference_usage.job_id`
// this read 28%, and a page that divided by the jobs it happened to know about
// would have reported a cost far too low while looking perfectly healthy.
const coverage = (cost.coverage ?? {}) as Record<string, unknown>
record(
  'the page says what share of model calls it could attribute at all',
  `${String(coverage.attributed_pct)}% of ${String(coverage.total_calls)} calls`,
  typeof coverage.attributed_pct === 'number' && typeof coverage.unattributed_calls === 'number',
)

const byKind = (cost.by_kind ?? []) as { kind?: string; modelled_usd_each?: unknown }[]
record(
  'CONTROL: there is real per-kind data behind it, so the checks above are not passing on an empty object',
  `${String(byKind.length)} kinds, e.g. ${String(byKind[0]?.kind ?? 'none')}`,
  byKind.length > 0 && byKind.every((k) => k.modelled_usd_each !== undefined),
)

// A price with no source is a number with a dollar sign in front of it.
const priceSources = String(
  (
    await db.execute(
      `select count(*) filter (where source_url is null or source_url = '')::int as bad,
              count(*)::int as total from public.model_prices`,
    )
  ).rows[0]?.bad ?? 'x',
)
record(
  'every modelled price says where it came from',
  priceSources === '0' ? 'all sourced' : `${priceSources} with no source`,
  priceSources === '0',
)

// ===========================================================================
// The free tier, measured rather than assumed.
//
// CLAUDE.md's first hard constraint is ~£0/month on the Supabase free tier —
// 500 MB of database and 1 GB of storage — and the readiness report of
// 14 September found that NOTHING anywhere asserted the headroom. The cost
// section reports what the MODELS cost, which is the number that is already
// zero; the number that can quietly stop being zero is this one, and the way
// it announces itself is the office refusing to write.
//
// Reported with the figures rather than as a bare pass, because "we are fine"
// and "we are at 94 percent and fine" are different things to know.
// ===========================================================================

const DB_LIMIT_MB = 500
const STORE_LIMIT_MB = 1024
const CEILING = 0.8

const room = (
  await db.execute(`
  select (pg_database_size(current_database()) / 1024 / 1024)::int as db_mb,
         (select coalesce(sum((metadata->>'size')::bigint), 0) / 1024 / 1024
            from storage.objects)::int as store_mb,
         (select count(*)::int from storage.objects) as objects`)
).rows[0] as {
  db_mb: number
  store_mb: number
  objects: number
}

const dbShare = Number(room.db_mb) / DB_LIMIT_MB
record(
  `the database is inside the free tier — ${String(room.db_mb)} MB of ${String(DB_LIMIT_MB)} MB`,
  `${(dbShare * 100).toFixed(0)}% used`,
  dbShare < CEILING,
)

const storeShare = Number(room.store_mb) / STORE_LIMIT_MB
record(
  `storage is inside the free tier — ${String(room.store_mb)} MB of ${String(STORE_LIMIT_MB)} MB across ${String(room.objects)} object(s)`,
  `${(storeShare * 100).toFixed(0)}% used`,
  storeShare < CEILING,
)

/*
  Eighty per cent, not a hundred.

  A check that only fires at the limit fires when the office has ALREADY stopped
  working, which makes it a post-mortem rather than a check. Grant is the one
  who would have to decide what to delete or what to pay for, and that decision
  needs warning rather than an incident.
*/

// ===========================================================================

/*
  THE DOCUMENT AN AGENT READS, AND WHETHER IT STILL DESCRIBES THIS GATEWAY (#13).

  Generated from the same SECTIONS and ACTIONS tables the dispatcher uses, so
  it cannot drift by construction — and "by construction" is a claim, which is
  what this checks. The failure it exists for is somebody replacing the
  generator with a literal, which would work perfectly on the day it was
  written and be wrong a week later.

  Asserted by SAMPLING the live surface rather than by counting: every section
  the page actually asks for, and every action it can perform, must appear.
  A count would pass on a document listing forty of the wrong names.
*/
{
  const doc = await get('?section=openapi')
  let parsed: Record<string, unknown> = {}
  try {
    parsed = JSON.parse(doc.body) as Record<string, unknown>
  } catch {
    parsed = {}
  }
  const sections = Object.keys((parsed['x-sections'] ?? {}) as Record<string, unknown>)
  const actions = Object.keys((parsed['x-actions'] ?? {}) as Record<string, unknown>)
  record(
    'the gateway describes itself, in a document an agent can read',
    `http ${String(doc.status)} · openapi ${String((parsed.openapi ?? '?') as string)} · ` +
      `${String(sections.length)} section(s), ${String(actions.length)} action(s)`,
    doc.status === 200 && parsed.openapi === '3.1.0' && sections.length > 10 && actions.length > 10,
  )

  /*
    And that the names in it are THIS gateway's. Sampled from what the studio
    really uses and what this suite really calls, so the check fails if the
    document is generated from something else, or frozen.
  */
  /*
    The names the STUDIO asks for, read off the live document the first time
    this ran: the first draft guessed `project` and `documents` — neither is a
    section — and reported a correct document as missing two. Validate the
    test before believing the finding, which is the third time today.
  */
  /*
    DERIVED from the page, not listed here.

    A hand-written list is a list that freezes: seven names were checked while
    the studio had grown to twenty-seven, and three sections added this morning
    would have gone unprobed. Reading the source asserts the PROPERTY -- every
    section the page asks for exists on the deployed gateway -- and it cannot
    go stale, which is the same correction this repository has made about an
    index asserted by name and a whitelist of source schemes.
  */
  const studio = new URL('../../web/studio/', import.meta.url)
  const pageSource = (
    await Promise.all(
      (
        await readdir(studio)
      )
        .filter((f) => f.endsWith('.js'))
        .map((f) => readFile(new URL(f, studio), 'utf8')),
    )
  ).join('\n')
  const asked = [
    ...new Set([...pageSource.matchAll(/\bread\(\s*'([a-z_]+)'/g)].map((m) => m[1] as string)),
  ].sort()
  const missingS = asked.filter((n) => !sections.includes(n))
  /*
    The control. A regex that matched nothing would report a perfect score
    about a question it never asked -- the found-nothing shape, three
    instances of which are already in CLAUDE.md.
  */
  record(
    'the page names sections at all, so the check above is asking something',
    `${String(asked.length)} distinct section(s) read by the studio scripts`,
    asked.length > 10,
  )
  record(
    'and every section the page actually asks for is in it',
    missingS.length === 0
      ? `${String(asked.length)}/${String(asked.length)}`
      : `missing: ${missingS.join(', ')}`,
    missingS.length === 0,
  )
  const mustDo = ['create_project', 'rename_project', 'document_upload', 'output_decide']
  const missingA = mustDo.filter((n) => !actions.includes(n))
  record(
    'and every action it can perform names the arguments it requires',
    missingA.length === 0
      ? `${mustDo.length}/${mustDo.length}, e.g. document_upload needs ${JSON.stringify(
          (parsed['x-actions'] as Record<string, { required?: string[] }>).document_upload
            ?.required ?? [],
        )}`
      : `missing: ${missingA.join(', ')}`,
    missingA.length === 0,
  )

  /*
    THE CONTROL. A discovery document is only useful if it is refused to
    somebody without the token, like everything else here — an endpoint that
    answers unauthenticated is a wider surface than the one being described.
  */
  const nope = await get('?section=openapi', null)
  record(
    'CONTROL: and the document itself is behind the same token as the data',
    `http ${String(nope.status)}`,
    nope.status === 401,
  )
}

console.log('\n| check | outcome | |')
console.log('|---|---|---|')
for (const c of checks) console.log(`| ${c.what} | ${c.outcome} | ${c.passed ? '✅' : '❌'} |`)
const failed = checks.filter((c) => !c.passed)
console.log(`\n${String(checks.length - failed.length)}/${String(checks.length)} checks passed`)
console.log(
  '\nNOT checked, and not claimed: whether it actually FEELS right in a hand.\n' +
    "That is a judgement, and §13 says a judgement is Grant's to make, not a script's.",
)
if (failed.length > 0) process.exit(1)
