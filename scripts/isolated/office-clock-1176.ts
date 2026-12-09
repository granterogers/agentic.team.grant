/**
 * Migration 1176: the office clock follows the device it is used on, by default.
 *
 *   npx tsx scripts/isolated/office-clock-1176.ts <replica-db>
 *
 * Asserts, through the REAL door (public.hq_office_clock, which hq-api's `office_clock` action calls) and the REAL
 * reader (app.office_timezone):
 *
 *   - an office follows its device by default, and the zone its device names becomes the office's clock;
 *   - for the operator's office the deployment's zone (system_config grant.timezone) moves with it; another office's
 *     zone never touches it;
 *   - an unknown zone, free text and an empty zone are refused (22023) and change nothing;
 *   - an office that holds a zone of its own (timezone_follows_device false) is not changed by its device;
 *   - a missing office is refused (42501), and the app role cannot call the door.
 *
 * Red on a clone without 1176 (the door does not exist), green with it. Run on a disposable clone.
 */
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'x1176')
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const rows = async (sql: string) => (await db.execute(sql)).rows as Record<string, unknown>[]
const one = async (sql: string) => (await rows(sql))[0] ?? {}
let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail: string) => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} - ${detail}`)
}
const refused = async (sql: string): Promise<string> => {
  try {
    await db.execute(sql)
    return 'answered'
  } catch (e) {
    // The code where the driver carries one; otherwise the message, which names it ("not a time zone", "no_office").
    const code = (e as { code?: unknown }).code
    const said = (e as Error).message.split('\n')[0] ?? ''
    if (code === '22023' || /not a time zone/.test(said)) return '22023'
    if (code === '42501' || /no_office/.test(said)) return '42501'
    return typeof code === 'string' ? code : said
  }
}

const A = String((await one('select app.operator_office() as o')).o)
const B = String((await one('select app.test_office() as o')).o)
check(
  'two distinct offices',
  A !== 'null' && B !== 'null' && A !== B,
  `A ${A.slice(0, 8)}, B ${B.slice(0, 8)}`,
)

const zoneOf = async (o: string) =>
  String((await one(`select app.office_timezone(${lit(o)}::uuid) as z`)).z)
const deployZone = async () =>
  String(
    (await one(`select value #>> '{}' as z from public.system_config where key = 'grant.timezone'`))
      .z ?? '',
  )
const follow = (o: string, z: string) =>
  `select public.hq_office_clock(${lit(o)}::uuid, ${lit(z)}) as r`

const followsByDefault = await one(
  `select bool_and(timezone_follows_device) as all_follow from public.offices`,
)
check(
  'every office follows its device by default',
  followsByDefault.all_follow === true,
  String(followsByDefault.all_follow),
)

// ---- 1. the device's zone becomes the office's clock ---------------------------------------------------------------
const r1 = (await one(follow(B, 'America/New_York'))).r as {
  zone?: string
  changed?: boolean
  follows?: boolean
}
check(
  'B follows its device',
  r1.zone === 'America/New_York' && r1.follows === true,
  JSON.stringify(r1),
)
check(
  "B's clock reads the device's zone",
  (await zoneOf(B)) === 'America/New_York',
  await zoneOf(B),
)
const r1b = (await one(follow(B, 'America/New_York'))).r as { changed?: boolean }
check('the same zone again changes nothing', r1b.changed === false, JSON.stringify(r1b))

// ---- 2. the operator's office moves the deployment's zone; another office never does -------------------------------
const before = await deployZone()
await db.execute(follow(B, 'Asia/Tokyo'))
check(
  "another office's zone never moves the deployment's",
  (await deployZone()) === before,
  `${before} -> ${await deployZone()}`,
)
await db.execute(follow(A, 'Europe/London'))
check("A's clock reads the device's zone", (await zoneOf(A)) === 'Europe/London', await zoneOf(A))
check(
  "the operator's deployment zone moves with A",
  (await deployZone()) === 'Europe/London',
  await deployZone(),
)

// ---- 3. not a zone: refused, nothing changed ------------------------------------------------------------------------
for (const bad of ['Not/A_Zone_1176', "UTC'; drop table public.offices; --", '', 'x'.repeat(80)]) {
  const code = await refused(follow(A, bad))
  check(`refused: ${JSON.stringify(bad.slice(0, 24))}`, code === '22023', code)
}
check('a refused zone changed nothing', (await zoneOf(A)) === 'Europe/London', await zoneOf(A))

// ---- 4. an office that holds its own zone is not moved by its device -------------------------------------------------
await db.execute(
  `update public.offices set timezone_follows_device = false where office_id = ${lit(B)}::uuid`,
)
const r4 = (await one(follow(B, 'Australia/Sydney'))).r as { follows?: boolean; changed?: boolean }
check(
  'a held zone is not followed',
  r4.follows === false && r4.changed === false,
  JSON.stringify(r4),
)
check("B's held zone stands", (await zoneOf(B)) === 'Asia/Tokyo', await zoneOf(B))
await db.execute(
  `update public.offices set timezone_follows_device = true where office_id = ${lit(B)}::uuid`,
)

// ---- 5. the door's edges -------------------------------------------------------------------------------------------
check(
  'a missing office is refused',
  (await refused(follow('00000000-0000-0000-0000-000000000000', 'UTC'))) === '42501',
  'require_office',
)
const appRole = await one(
  `select has_function_privilege('ai_team_app', 'public.hq_office_clock(uuid, text)', 'execute') as may,
          has_function_privilege('anon', 'public.hq_office_clock(uuid, text)', 'execute') as anon_may`,
)
check(
  'only the service role calls the door',
  appRole.may === false && appRole.anon_may === false,
  JSON.stringify(appRole),
)

// Put the offices back as the replica had them.
await db.execute(follow(A, 'Europe/Athens'))
await db.execute(follow(B, 'UTC'))

console.log(`\n${String(passed)}/${String(passed + failed)} passed`)
process.exit(failed === 0 ? 0 : 1)
