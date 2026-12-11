/**
 * Migration 1192 (ADR-0105): the TEST office has full abilities while the owner's switch is on; no other office ever does.
 *
 *   npx tsx scripts/isolated/test-office-full-abilities-1192.ts <replica-db>
 *
 * On a disposable clone, synthetic turns (inserted outside a production door, so stamped synthetic by 0541, as the live
 * script's are) are made in a non-fixture TEST-office project, a fixture TEST-office project, Grant's office and a new
 * person's office, and each is put to the REAL doors, in SQL and through the worker's own code
 * (src/jobs/containment.ts, src/jobs/full-abilities.ts):
 *
 *   SWITCH ON (as 1192 inserts it)
 *     - the TEST office's synthetic work passes: an outward NotebookLM child job and a Slack kind are not contained; the
 *       web-search doors' decision says yes; the NotebookLM and Google (mail) credentials are served to its job; a
 *       delivery to a chat no office holds is claimed;
 *     - but never to a destination another office holds (Grant's Telegram chat is refused to it);
 *     - a fixture TEST-office project stays contained;
 *     - Grant's office and another person's office stay contained at every door;
 *     - the harness member may decide in the non-fixture TEST project (never in Grant's), and the turn shows in that
 *       project's chat (Grant's office's synthetic turn does not show in his);
 *   SWITCH OFF: all of the TEST office's reach is contained again, the harness member is refused, the chat hides it;
 *   a missing switch, or a value that is not JSON true, is off;
 *   SABOTAGE: a full-abilities predicate without its office check lets Grant's synthetic work act outside in SQL (red),
 *   and the worker's code still refuses it (its own office check), then the predicate is restored.
 *
 * Red on a clone without 1192 (the TEST office's synthetic work is contained, the functions do not exist).
 */
import { containmentRefusal } from '../../src/jobs/containment.ts'
import { hasFullAbilities } from '../../src/jobs/full-abilities.ts'
import { isolated } from './guard.ts'
import { CHAT, registerBot } from './real-telegram.ts'

const db = await isolated(process.argv[2] ?? 'x1192')
let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail = '') => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === '' ? '' : ` - ${detail}`}`)
}
const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string) =>
  ((await db.execute(sql)).rows[0] ?? {}) as Record<string, unknown>
const run = Date.now().toString(36)

try {
  await registerBot(db)
  const TEST = String((await one('select app.test_office()::text o')).o)
  const OP = String((await one('select app.operator_office()::text o')).o)
  check(
    'the replica has a TEST office and an operator office',
    /^[0-9a-f-]{36}$/.test(TEST) && /^[0-9a-f-]{36}$/.test(OP) && TEST !== OP,
  )

  // Another person's office, made the way the other proofs make one.
  const auth = String((await one('select gen_random_uuid()::text a')).a)
  await db.execute(
    `insert into auth.users (id, email) values (${lit(auth)}, ${lit(`other.${run}@example.invalid`)})`,
  )
  await db.execute(
    `insert into public.offices (auth_user_id, kind, name) values (${lit(auth)}, 'person', ${lit(`Other ${run}`)})`,
  )
  const OTHER = String(
    (await one(`select office_id::text o from public.offices where auth_user_id = ${lit(auth)}`)).o,
  )

  const project = async (office: string, slug: string, fixture: boolean): Promise<string> =>
    String(
      // is_fixture is generated from the slug ('fixture-%' is a fixture). Active, with an upload attachment in the same
      // statement (ADR-0014's deferred rule), as Team HQ's own creation makes one.
      (
        await one(`with p as (
            insert into public.projects (office_id, name, slug, purpose, status)
            values (${lit(office)}::uuid, ${lit(`p1192 ${slug}`)}, ${lit(`${fixture ? 'fixture-' : ''}p1192-${slug}-${run}`)}, 'proof 1192', 'active')
            returning project_id),
          a as (insert into public.project_attachments (project_id, connector, external_ref, display_name, role)
                select project_id, 'upload', ${lit(`p1192-${slug}-${run}`)}, 'Uploads', 'source' from p)
          select project_id::text as id from p`)
      ).id,
    )
  const testLive = await project(TEST, 'live', false)
  const testFixture = await project(TEST, 'fixture', true)
  const opProject = await project(OP, 'grant', false)
  const otherProject = await project(OTHER, 'other', false)

  /** A synthetic turn: inserted outside a production door, so 0541 stamps it, as the live script's are. */
  let n = 0
  const turn = async (
    office: string,
    projectId: string,
  ): Promise<{ job: string; command: string }> => {
    n++
    const cmd = String(
      (
        await one(`insert into public.inbound_commands
            (office_id, project_id, origin_channel, origin_ref, actor, instruction, dedupe_key, received_at, context)
          values (${lit(office)}::uuid, ${lit(projectId)}::uuid, 'teamhq', ${lit(`p1192-${run}:${String(n)}`)}, 'live-agent-p1192',
                  'proof 1192: a turn', ${lit(`teamhq:message:p1192${run}${String(n)}`)}, app.now_utc(),
                  jsonb_build_object('project_id', ${lit(projectId)}::uuid))
          returning command_id::text as id`)
      ).id,
    )
    const enq = await one(`select app.enqueue_inbound(${lit(cmd)}::uuid) as v`)
    const v = (typeof enq.v === 'string' ? JSON.parse(enq.v) : enq.v) as { job_id?: string }
    if (typeof v?.job_id !== 'string')
      throw new Error(`no job for a turn in ${office}: ${JSON.stringify(enq.v)}`)
    return { job: v.job_id, command: cmd }
  }
  const child = async (parent: string, kind: string): Promise<string> => {
    const r = String(
      (
        await one(
          `select app.enqueue_child(p_office => app.job_office(${lit(parent)}::uuid), p_parent => ${lit(parent)}::uuid, p_kind => ${lit(kind)}, p_payload => '{}'::jsonb)::text as v`,
        )
      ).v,
    )
    return r.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)?.[0] ?? ''
  }
  let d = 0
  const claim = async (jobId: string, channel: string, target: string): Promise<string> => {
    d++
    return String(
      (
        await one(`select outcome from app.claim_delivery(app.job_office(${lit(jobId)}::uuid),
          ${lit(channel)}, ${lit(`p1192:${run}:${String(d)}`)}, 'acct', ${lit(target)},
          'result', null, null, null, ${lit(jobId)}::uuid, interval '1 minute')`)
      ).outcome,
    )
  }
  const credential = async (office: string, name: string, jobId: string): Promise<string> => {
    try {
      await db.execute(
        `select app.deployment_credential(${lit(office)}::uuid, ${lit(name)}, null, ${lit(jobId)}::uuid, false) as v`,
      )
      return 'served'
    } catch (e) {
      return /42501|refused/.test(String((e as Error).message))
        ? 'refused'
        : `error: ${String((e as Error).message).slice(0, 80)}`
    }
  }
  const facts = async (jobId: string, projectId: string) =>
    (await one(`select app.harness_job(${lit(jobId)}::uuid) as harness,
                       app.harness_browsing(${lit(jobId)}::uuid, ${lit(projectId)}::uuid) as browsing,
                       app.job_has_full_abilities(${lit(jobId)}::uuid) as full,
                       app.may_act_outside(${lit(jobId)}::uuid) as outside`)) as {
      harness?: boolean
      browsing?: boolean
      full?: boolean
      outside?: boolean
    }
  const said = async (office: string, projectId: string, command: string): Promise<boolean> => {
    const h = await one(
      `select app.conversation_history(${lit(office)}::uuid, ${lit(projectId)}::uuid, 50) as h`,
    )
    return JSON.stringify(h.h ?? []).includes(command)
  }
  const authority = async (projectId: string): Promise<string | null> => {
    const r = await one(
      `select app.authority_refusal('verify-operator', null, ${lit(projectId)}::uuid) as r`,
    )
    return r.r === null || r.r === undefined ? null : String(r.r)
  }
  const setSwitch = async (value: string | null) => {
    if (value === null) {
      await db.execute(`delete from public.system_config where key = 'test.office_full_abilities'`)
    } else {
      await db.execute(`insert into public.system_config (key, value, description, self_adjustable)
        values ('test.office_full_abilities', ${value}::jsonb, '1192 (ADR-0105): proof', false)
        on conflict (key) do update set value = excluded.value`)
    }
  }

  const sw = await one(
    `select value, self_adjustable from public.system_config where key = 'test.office_full_abilities'`,
  )
  check(
    '1192 inserted the switch ON, and not self-adjustable',
    sw.value === true && sw.self_adjustable === false,
    JSON.stringify(sw),
  )

  const t = await turn(TEST, testLive)
  const tf = await turn(TEST, testFixture)
  const g = await turn(OP, opProject)
  const o = await turn(OTHER, otherProject)
  const tNotebook = await child(t.job, 'notebook.push_document')
  const gNotebook = await child(g.job, 'notebook.push_document')
  const oNotebook = await child(o.job, 'notebook.push_document')
  const tfNotebook = await child(tf.job, 'notebook.push_document')
  check(
    'every turn made a job and a NotebookLM child',
    [tNotebook, gNotebook, oNotebook, tfNotebook].every((x) => x !== ''),
  )
  const FREE_CHAT = `9${String(Date.now()).slice(-9)}`

  // ---- SWITCH ON ---------------------------------------------------------------------------------------------------
  {
    const f = await facts(t.job, testLive)
    check(
      'ON: the TEST office turn is still harness work by fact (job_origin and harness_browsing unchanged)',
      f.harness === true && f.browsing === true,
      JSON.stringify(f),
    )
    check(
      'ON: the TEST office turn has full abilities and may act outside (deliveries)',
      f.full === true && f.outside === true,
      JSON.stringify(f),
    )
    check(
      "ON: web search — the doors' code decision says yes for the TEST office job",
      await hasFullAbilities(db, t.job),
    )
    check(
      "ON: NotebookLM — a TEST-office push_document child passes the worker's containment",
      (await containmentRefusal(db, { jobId: tNotebook, kind: 'notebook.push_document' })) === null,
    )
    check(
      "ON: Slack — a TEST-office provision_channels kind passes the worker's containment",
      (await containmentRefusal(db, { jobId: t.job, kind: 'office.provision_channels' })) === null,
    )
    check(
      'ON: Drive and calendar kinds pass too',
      (await containmentRefusal(db, { jobId: t.job, kind: 'office.offsite_backup' })) === null &&
        (await containmentRefusal(db, { jobId: t.job, kind: 'google.write_calendar_tasks' })) ===
          null,
    )
    check(
      'ON: the NotebookLM credential is served to the TEST office job',
      (await credential(TEST, 'notebook.master_token_json', tNotebook)) === 'served',
    )
    check(
      "ON: mail — the TEST office's own Google credential is served to its job",
      (await credential(TEST, 'google.refresh_token', t.job)) === 'served',
    )
    const free = await claim(t.job, 'telegram', FREE_CHAT)
    check(
      'ON: a delivery to a chat no office holds is claimed for the TEST office job',
      free === 'claimed',
      free,
    )
    const grantsChat = await claim(t.job, 'telegram', CHAT)
    check(
      "ON: but never to Grant's Telegram chat (another office's destination)",
      grantsChat === 'suppressed',
      grantsChat,
    )
  }
  {
    const f = await facts(tf.job, testFixture)
    check(
      'ON: a FIXTURE TEST project stays contained',
      f.full === false && f.outside === false,
      JSON.stringify(f),
    )
    check(
      'ON: and its NotebookLM child is cancelled by containment',
      /^contained: harness work may not write to NotebookLM$/.test(
        String(await containmentRefusal(db, { jobId: tfNotebook, kind: 'notebook.push_document' })),
      ),
    )
    check('ON: and the web doors say no', !(await hasFullAbilities(db, tf.job)))
  }
  for (const [who, x, nb, office, proj] of [
    ["Grant's office", g, gNotebook, OP, opProject],
    ["another person's office", o, oNotebook, OTHER, otherProject],
  ] as const) {
    const f = await facts(x.job, proj)
    check(
      `ON: ${who}'s synthetic work has no full abilities and may not act outside`,
      f.harness === true && f.full === false && f.outside === false,
      JSON.stringify(f),
    )
    check(`ON: ${who}: the web doors say no`, !(await hasFullAbilities(db, x.job)))
    check(
      `ON: ${who}: NotebookLM child contained`,
      /^contained: harness work may not write to NotebookLM$/.test(
        String(await containmentRefusal(db, { jobId: nb, kind: 'notebook.push_document' })),
      ),
    )
    check(
      `ON: ${who}: Slack kind contained`,
      /^contained:/.test(
        String(await containmentRefusal(db, { jobId: x.job, kind: 'office.provision_channels' })),
      ),
    )
    const out = await claim(x.job, 'telegram', FREE_CHAT)
    check(`ON: ${who}: a delivery is suppressed`, out === 'suppressed', out)
    check(
      `ON: ${who}: the NotebookLM credential is refused`,
      (await credential(office, 'notebook.master_token_json', nb)) === 'refused',
    )
    check(
      `ON: ${who}: the Google (mail) credential is refused`,
      (await credential(office, 'google.refresh_token', x.job)) === 'refused',
    )
  }
  check(
    'ON: the harness member may decide in the non-fixture TEST project',
    (await authority(testLive)) === null,
  )
  check("ON: but never in Grant's project", (await authority(opProject)) !== null)
  check(
    'ON: the fixture rule is unchanged (a TEST fixture project)',
    (await authority(testFixture)) === null,
  )
  check(
    "ON: the TEST office's synthetic turn shows in that project's chat",
    await said(TEST, testLive, t.command),
  )
  check(
    "ON: Grant's synthetic turn still does not show in his project's chat",
    !(await said(OP, opProject, g.command)),
  )

  // ---- SWITCH OFF --------------------------------------------------------------------------------------------------
  for (const [label, value] of [
    ['OFF', "'false'"],
    ['a missing switch', null],
    ['a switch that is the STRING "true"', `'"true"'`],
  ] as const) {
    await setSwitch(value)
    const f = await facts(t.job, testLive)
    check(
      `${label}: the TEST office turn has no full abilities and may not act outside`,
      f.full === false && f.outside === false,
      JSON.stringify(f),
    )
    check(`${label}: the web doors say no`, !(await hasFullAbilities(db, t.job)))
    check(
      `${label}: NotebookLM child contained again`,
      /^contained: harness work may not write to NotebookLM$/.test(
        String(await containmentRefusal(db, { jobId: tNotebook, kind: 'notebook.push_document' })),
      ),
    )
    if (label === 'OFF') {
      const out = await claim(t.job, 'telegram', FREE_CHAT)
      check('OFF: a delivery is suppressed again', out === 'suppressed', out)
      check(
        'OFF: the NotebookLM credential is refused again',
        (await credential(TEST, 'notebook.master_token_json', tNotebook)) === 'refused',
      )
      check(
        'OFF: the Google (mail) credential is refused again',
        (await credential(TEST, 'google.refresh_token', t.job)) === 'refused',
      )
      check(
        'OFF: the harness member is refused in the non-fixture TEST project',
        (await authority(testLive)) !== null,
      )
      check(
        "OFF: the TEST office's synthetic turn is hidden from the chat again",
        !(await said(TEST, testLive, t.command)),
      )
      check(
        "OFF: Grant's office is contained as before",
        !(await one(`select app.may_act_outside(${lit(g.job)}::uuid) as v`)).v,
      )
    }
  }
  await setSwitch("'true'")
  check(
    'ON again: the TEST office turn has full abilities again',
    (await facts(t.job, testLive)).full === true,
  )

  // ---- SABOTAGE: the office check removed from the SQL predicate ----------------------------------------------------
  {
    const original = String(
      (
        await one(
          `select pg_get_functiondef('app.test_office_full_abilities(uuid)'::regprocedure) as d`,
        )
      ).d,
    )
    await db.execute(`create or replace function app.test_office_full_abilities(p_office uuid) returns boolean
      language sql stable security definer set search_path to '' as $f$
        select exists (select 1 from public.system_config c where c.key = 'test.office_full_abilities' and c.value = 'true'::jsonb)
      $f$`)
    const leaked = await one(`select app.may_act_outside(${lit(g.job)}::uuid) as v`)
    check(
      "SABOTAGE (detector): without the office check, Grant's synthetic work may act outside in SQL",
      leaked.v === true,
      JSON.stringify(leaked),
    )
    check(
      "SABOTAGE: the worker's own office check still refuses Grant's job",
      !(await hasFullAbilities(db, g.job)),
    )
    check(
      "SABOTAGE: so Grant's NotebookLM child is still contained by the worker",
      /^contained:/.test(
        String(await containmentRefusal(db, { jobId: gNotebook, kind: 'notebook.push_document' })),
      ),
    )
    await db.execute(original)
    check(
      "restored: Grant's synthetic work is contained in SQL again",
      (await one(`select app.may_act_outside(${lit(g.job)}::uuid) as v`)).v === false,
    )
  }
} catch (e) {
  check('the proof ran to the end', false, String((e as Error).message).slice(0, 300))
} finally {
  await db.end()
}
console.log(`\n${String(passed)} passed, ${String(failed)} failed`)
process.exit(failed === 0 ? 0 : 1)
