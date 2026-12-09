/**
 * #513 (migration 1166): what one office reads is its own.
 *
 *   npx tsx scripts/isolated/office-filters-513.ts <replica-db>
 *
 * Found while converting the verify suites to office-scoped fixtures (#403): public.needs_me had no office filter, a
 * project's connector health was chosen by service only (so office A's project could show office B's dead credential),
 * and the duty dispatcher could only fire every office at once. Asserts canonical rows from the REAL readers
 * (app.project_connections, public.needs_me, app.needs_me_in, app.studio_waiting) and the REAL dispatcher, with office A
 * the operator office and office B the TEST office:
 *
 *   - A's project shows A's connector health, not B's; B's project shows B's (the filter selects, it does not hide).
 *   - public.needs_me holds the operator office's blockers and none of B's; B still reads its own through
 *     app.needs_me_in(B) and app.studio_waiting; the app role cannot read the global view.
 *   - app.dispatch_due_responsibilities_in(A) fires A's due duty and leaves B's untouched; the no-argument scheduler form
 *     still fires B's; the office form refuses a missing office.
 *
 * Red on a clone without 1166 (the pre-1166 definitions), green with it. Run on a disposable clone
 * (`create database x template gate_cand`).
 */
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'x513')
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
const run = Date.now().toString(36)

const A = String((await one('select app.operator_office() as o')).o)
const B = String((await one('select app.test_office() as o')).o)
check(
  'two distinct offices to compare',
  A !== 'null' && B !== 'null' && A !== B,
  `A ${A.slice(0, 8)}, B ${B.slice(0, 8)}`,
)

const project = async (office: string, tag: string): Promise<string> =>
  String(
    (
      await one(`insert into public.projects (office_id, slug, name, purpose, status)
                 values (${lit(office)}::uuid, ${lit(`p513-${tag}-${run}`)}, ${lit(`Proof 513 ${tag} ${run}`)}, 'proof', 'paused')
                 returning project_id`)
    ).project_id,
  )
const pA = await project(A, 'a')
const pB = await project(B, 'b')

// ---- 1. a project's connector health is its own office's -----------------------------------------------------------
const svc = String(
  (
    await one(
      `select health_service as s from public.knowledge_connectors where connector = 'notion'`,
    )
  ).s,
)
await db.execute(`delete from public.connection_health where service = ${lit(svc)}`)
await db.execute(`
  insert into public.connection_health (office_id, service, credential, state, detail, owner) values
    (${lit(A)}::uuid, ${lit(svc)}, 'proof-513', 'ok',   'answering', 'proof'),
    (${lit(B)}::uuid, ${lit(svc)}, 'proof-513', 'dead', 'token revoked', 'proof')`)
const role = String(
  (
    await one(
      `select coalesce((select role from public.project_attachments limit 1), 'primary') as r`,
    )
  ).r,
)
for (const p of [pA, pB]) {
  await db.execute(`insert into public.project_attachments (project_id, connector, external_ref, display_name, role)
                    values (${lit(p)}::uuid, 'notion', ${lit(`ref-${p.slice(0, 8)}`)}, 'Proof workspace', ${lit(role)})`)
}
const stateOf = async (p: string) =>
  String(
    (
      await one(
        `select state from app.project_connections(${lit(p)}::uuid) where connector = 'notion'`,
      )
    ).state,
  )
const sA = await stateOf(pA)
const sB = await stateOf(pB)
check(
  "A's project shows A's own connector health, not B's dead credential",
  sA === 'connected',
  `notion is ${sA}`,
)
check(
  "B's project shows B's own dead credential (the filter selects, it does not hide)",
  sB === 'broken',
  `notion is ${sB}`,
)

// ---- 2. needs_me is the operator office's own -----------------------------------------------------------------------
const blocker = async (office: string, p: string, words: string): Promise<string> =>
  String(
    (
      await one(`insert into public.blockers (office_id, project_id, requested_action, why_needed, consequences_of_delay,
                                              approval_options, originating_agent, work_can_continue)
                 values (${lit(office)}::uuid, ${lit(p)}::uuid, ${lit(words)}, 'proof', 'nothing', array['Yes','No'],
                         'operations-director', true)
                 returning blocker_id`)
    ).blocker_id,
  )
const bA = await blocker(A, pA, `Proof 513 A ${run}?`)
const bB = await blocker(B, pB, `Proof 513 B ${run}?`)
const inView = async (b: string) =>
  Number(
    (await one(`select count(*)::int as n from public.needs_me where blocker_id = ${lit(b)}::uuid`))
      .n,
  )
check(
  "public.needs_me holds the operator office's question",
  (await inView(bA)) === 1,
  `${String(await inView(bA))} row(s)`,
)
check(
  "public.needs_me holds none of another office's questions",
  (await inView(bB)) === 0,
  `${String(await inView(bB))} row(s)`,
)
const foreign = Number(
  (
    await one(`select count(*)::int as n from public.needs_me n join public.blockers b using (blocker_id)
                where b.office_id <> ${lit(A)}::uuid`)
  ).n,
)
check(
  'no row in public.needs_me belongs to any office but the operator',
  foreign === 0,
  `${String(foreign)} foreign row(s)`,
)
const ownB = Number(
  (
    await one(
      `select count(*)::int as n from app.needs_me_in(${lit(B)}::uuid) where blocker_id = ${lit(bB)}::uuid`,
    )
  ).n,
)
check(
  'B still reads its own question through app.needs_me_in(B)',
  ownB === 1,
  `${String(ownB)} row(s)`,
)
const waitingB = (await one(`select app.studio_waiting(${lit(pB)}::uuid) as w`)).w as {
  id: string
}[]
check(
  "app.studio_waiting shows B's project its own question",
  Array.isArray(waitingB) && waitingB.some((w) => w.id === bB),
  `${String(Array.isArray(waitingB) ? waitingB.length : 'no')} item(s)`,
)
const waitingA = (await one(`select app.studio_waiting(${lit(pA)}::uuid) as w`)).w as {
  id: string
}[]
check(
  "and A's project only A's",
  Array.isArray(waitingA) && waitingA.length >= 1 && waitingA.every((w) => w.id !== bB),
  `${String(Array.isArray(waitingA) ? waitingA.length : 'no')} item(s)`,
)
const appRole =
  (await one(`select exists (select 1 from pg_roles where rolname = 'ai_team_app') as e`)).e ===
  true
if (appRole) {
  const can = (
    await one(`select has_table_privilege('ai_team_app', 'public.needs_me', 'select') as c`)
  ).c
  check(
    'the app role cannot read the global view',
    can === false,
    `select privilege ${String(can)}`,
  )
}

// ---- 3. the dispatcher fires one office at a time when asked to -----------------------------------------------------
await db.execute(`delete from public.system_config where key = 'duties.paused'`)
await db.execute(`update public.responsibilities set enabled = false`)
const staff = String(
  (await one(`select staff_id from public.staff where active order by staff_id limit 1`)).staff_id,
)
const duty = async (office: string, tag: string) => {
  const slug = `p513-${tag}-${run}`
  await db.execute(`insert into public.responsibilities (office_id, slug, staff_id, description, job_kind, period_minutes, enabled)
                    values (${lit(office)}::uuid, ${lit(slug)}, ${lit(staff)}::uuid, 'a probe duty for #513', 'probe', 60, true)`)
  return slug
}
const dA = await duty(A, 'a')
const dB = await duty(B, 'b')
let firedA: Record<string, unknown>[] = []
let scoped = true
try {
  firedA = await rows(
    `select duty_slug, outcome from app.dispatch_due_responsibilities_in(${lit(A)}::uuid)`,
  )
} catch (e) {
  scoped = false
  firedA = []
  console.log(`     (the office form is missing: ${(e as Error).message.split('\n')[0] ?? ''})`)
}
check(
  "dispatching office A fires A's due duty",
  scoped && firedA.some((r) => r.duty_slug === dA && r.outcome === 'fired'),
  JSON.stringify(firedA),
)
check(
  "and leaves B's duty alone",
  scoped && !firedA.some((r) => r.duty_slug === dB),
  JSON.stringify(firedA),
)
const bUntouched = (
  await one(`select last_run_at is null as u from public.responsibilities where slug = ${lit(dB)}`)
).u
check(
  "B's duty is still unstamped",
  scoped && bUntouched === true,
  `untouched ${String(bUntouched)}`,
)
const firedAll = await rows(`select duty_slug, outcome from app.dispatch_due_responsibilities()`)
check(
  "the scheduler's form still fires every office (B's now)",
  firedAll.some((r) => r.duty_slug === dB && r.outcome === 'fired') &&
    !firedAll.some((r) => r.duty_slug === dA && r.outcome === 'fired'),
  JSON.stringify(firedAll),
)
let refused = ''
try {
  await rows(`select * from app.dispatch_due_responsibilities_in(null::uuid)`)
  refused = 'ran'
} catch (e) {
  refused = (e as Error).message.split('\n')[0] ?? ''
}
check('the office form refuses a missing office', /no_office/.test(refused), refused)

console.log(`\n${String(passed)}/${String(passed + failed)} passed`)
process.exit(failed === 0 ? 0 : 1)
