// biome-ignore-all lint/suspicious/noExplicitAny: SQL results are untyped rows
/**
 * #507: the old policy (app.may_act, app.autonomy_for) asks the office the call can prove (migration 1138).
 *
 *   npx tsx scripts/isolated/old-policy-office-507.ts <replica-db>
 *
 * Everything runs inside ONE transaction that is rolled back at the end, so nothing the proof makes survives.
 *
 * Two offices: the operator's (G) and a provisioned person's (B). G alone gets a global dial of `act` and a standing yes
 * for a level-2 tool. Then:
 *   - B's project reads B's dial, not G's, and B's request is not waved through by G's standing yes;
 *   - G's project still reads G's dial and still spends G's standing yes (the positive control);
 *   - a job of B's with no project answers in B; null answers in the operator office, which is what "global" meant;
 *   - for every project and tool tried, the old entry point answers exactly what the office-aware one does;
 *   - signatures and grants are what they were.
 * And the proof is shown able to fail: with the old any-office body of app.autonomy_for restored (in a savepoint on
 * this clone), B's project reads G's dial and the check goes red; rolled back, it is green again.
 */
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'x507')
const run = Date.now().toString(36)
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const results: { what: string; ok: boolean }[] = []
const check = (what: string, ok: boolean, detail = '') => {
  results.push({ what, ok })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === '' ? '' : ` - ${detail}`}`)
}
const rows = async (sql: string) => (await db.execute(sql)).rows as Record<string, any>[]
const one = async (sql: string) => (await rows(sql))[0] as Record<string, any>
const asJson = (v: unknown): Record<string, any> =>
  (typeof v === 'string' ? JSON.parse(v) : (v ?? {})) as Record<string, any>
/** Level 2 and not authorised per destination: a standing yes for it has no scope_ref, the only kind may_act reads. */
const TOOL = 'notebook.write'

await db.execute('begin')
try {
  const G = String((await one('select app.operator_office()::text as o')).o)
  const email = `person.b.${run}@example.invalid`
  await db.execute(`insert into auth.users (id, email) values (gen_random_uuid(), ${lit(email)})`)
  const B = String(
    asJson(
      (
        await one(
          `select app.provision_person_office('Person B 507', ${lit(email)}, ${lit(`person-b-507-${run}`)}) as v`,
        )
      ).v,
    ).office_id,
  )
  check('two different offices', B !== '' && B !== G, `G ${G.slice(0, 8)} B ${B.slice(0, 8)}`)
  const PG = String((await one(`select app.unnamed_project(${lit(G)}::uuid)::text as p`)).p)
  const PB = String((await one(`select app.unnamed_project(${lit(B)}::uuid)::text as p`)).p)

  // The tool is level 2: `suggest` asks, `act` proceeds, and a standing yes turns an ask into proceed.
  const level = Number(
    (await one(`select level from public.tool_permissions where tool = ${lit(TOOL)}`)).level,
  )
  check(`${TOOL} is a level-2 tool`, level === 2, String(level))

  // B has a dial of its own (suggest), so G's newer `act` row is not simply the only one there is.
  await db.execute(
    `insert into public.autonomy_settings (office_id, project_id, level, set_by, reason, set_at)
     values (${lit(B)}::uuid, null, 'suggest', 'proof-507', 'B asks', app.now_utc() - interval '1 hour'),
            (${lit(G)}::uuid, null, 'act', 'proof-507', 'G lets it act', app.now_utc())`,
  )
  await db.execute(
    `insert into public.standing_authorizations (office_id, project_id, tool, reason, granted_by)
     values (${lit(G)}::uuid, null, ${lit(TOOL)}, 'G said do not ask again', 'proof-507')`,
  )

  const dial = async (p: string) =>
    String((await one(`select app.autonomy_for(${p})::text as l`)).l)
  check(
    "B's project reads B's dial, not G's newer one",
    (await dial(`${lit(PB)}::uuid`)) === 'suggest',
  )
  check("G's project reads G's dial (control)", (await dial(`${lit(PG)}::uuid`)) === 'act')
  check('null reads the operator office', (await dial('null')) === 'act')

  // With G's dial at `act`, G's request proceeds on the dial alone. Lower G's project to `suggest`, so the only way
  // G proceeds is its standing yes - and B, also at `suggest`, must not be waved through by it.
  await db.execute(
    `insert into public.autonomy_settings (office_id, project_id, level, set_by, reason)
     values (${lit(G)}::uuid, ${lit(PG)}::uuid, 'suggest', 'proof-507', 'G project asks')`,
  )
  const may = async (p: string, j = 'null') =>
    asJson((await one(`select app.may_act(${p}, ${lit(TOOL)}, ${j})::jsonb as v`)).v)
  const b = await may(`${lit(PB)}::uuid`)
  check(
    "B's request is not waved through by G's standing yes",
    b.verdict === 'ask' && b.standing === null,
    JSON.stringify(b).slice(0, 120),
  )
  const g = await may(`${lit(PG)}::uuid`)
  check(
    "G's request spends G's standing yes (control)",
    g.verdict === 'proceed' && g.standing !== null,
    JSON.stringify(g).slice(0, 120),
  )

  // A job of B's with no project answers in B.
  const jobB = String(
    (
      await one(
        `insert into public.jobs (office_id, kind, requested_by, idempotency_key, correlation_id)
         values (${lit(B)}::uuid, 'chat_reply', 'duty:proof-507', ${lit(`proof-507-${run}`)}, gen_random_uuid())
         returning job_id::text as j`,
      )
    ).j,
  )
  const viaJob = await may('null', `${lit(jobB)}::uuid`)
  check(
    "a job of B's with no project answers in B (B's dial, no standing yes)",
    viaJob.autonomy === 'suggest' && viaJob.standing === null,
    JSON.stringify(viaJob).slice(0, 120),
  )

  // The old entry point answers exactly what the office-aware one does.
  const tools = (await rows(`select tool from public.tool_permissions order by tool limit 12`)).map(
    (r) => String(r.tool),
  )
  let same = 0
  let tried = 0
  for (const [office, project] of [
    [G, PG],
    [B, PB],
  ] as const) {
    for (const t of [...tools, TOOL, 'nope.nope']) {
      tried += 1
      const r = await one(
        `select app.may_act(${lit(project)}::uuid, ${lit(t)})::text as a,
                app.may_act_in(${lit(office)}::uuid, ${lit(project)}::uuid, ${lit(t)})::text as b`,
      )
      if (r.a === r.b) same += 1
    }
  }
  check(
    'app.may_act answers exactly what app.may_act_in answers in the proven office',
    same === tried,
    `${same}/${tried}`,
  )

  // Signatures and grants.
  const sig = await one(
    `select (select count(*)::int from pg_proc where proname = 'may_act') as may_act,
            (select count(*)::int from pg_proc where proname = 'autonomy_for') as autonomy_for,
            (select string_agg(grantee || ':' || privilege_type, ',' order by grantee) from information_schema.routine_privileges
              where routine_schema = 'public' and routine_name = 'may_act') as public_grants,
            (select string_agg(grantee || ':' || privilege_type, ',' order by grantee) from information_schema.routine_privileges
              where routine_schema = 'app' and routine_name = 'may_act') as app_grants`,
  )
  check(
    'one app.may_act, one public.may_act, one app.autonomy_for',
    sig.may_act === 2 && sig.autonomy_for === 1,
    JSON.stringify(sig),
  )
  check(
    'public.may_act is still for service_role',
    /service_role:EXECUTE/.test(String(sig.public_grants)),
    String(sig.public_grants),
  )
  check(
    'app.may_act is not granted to anon or authenticated',
    !/anon|authenticated/.test(String(sig.app_grants)),
    String(sig.app_grants),
  )

  // ---- sabotage: the old any-office dial ------------------------------------------------------------------------------
  await db.execute('savepoint sabotage')
  await db.execute(`create or replace function app.autonomy_for(p_project_id uuid default null)
    returns public.autonomy_level language sql stable security definer set search_path to '' as $f$
    select coalesce(
      (select level from public.autonomy_settings where project_id is not distinct from p_project_id order by set_at desc, setting_id desc limit 1),
      (select level from public.autonomy_settings where project_id is null order by set_at desc, setting_id desc limit 1),
      'suggest'::public.autonomy_level) $f$`)
  const sabotaged = await dial(`${lit(PB)}::uuid`)
  check(
    "sabotage: with the old body, B's project reads G's dial (the check can fail)",
    sabotaged === 'act',
    sabotaged,
  )
  await db.execute('rollback to savepoint sabotage')
  check(
    "restored: B's project reads B's dial again",
    (await dial(`${lit(PB)}::uuid`)) === 'suggest',
  )
} finally {
  await db.execute('rollback').catch(() => {})
}

const failed = results.filter((r) => !r.ok).length
console.log(`\n${String(results.length - failed)}/${String(results.length)} passed`)
await db.end()
process.exitCode = failed === 0 ? 0 : 1
