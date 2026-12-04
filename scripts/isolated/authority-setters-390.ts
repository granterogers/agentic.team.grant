// biome-ignore-all lint/suspicious/noExplicitAny: SQL results are untyped rows
/**
 * #390: every door that decides asks who decided, and fills nobody in (migrations 1135 and 1136).
 *
 *   npx tsx scripts/isolated/authority-setters-390.ts <replica-db>
 *
 * The database is a clone of the replica with 1135 and 1136 applied. Everything runs inside ONE transaction that is
 * rolled back at the end, so nothing the proof makes survives.
 *
 * For each converted function, called the way the worker and the gateway's public wrappers call it:
 *   - the office's own person succeeds (the positive control: a suite of refusals passes against a door that refuses
 *     everything);
 *   - nobody (null and blank), an unknown name, a PERSON OF ANOTHER OFFICE and a test principal on real data are each
 *     refused with a refusal sentence, and the row the call would have changed is unchanged;
 *   - a test principal keeps the reach it had: test traffic (a fixture project) only.
 * Then pg_proc is asked: no principal argument anywhere has a default, none of these functions fills a principal in,
 * the old signatures are gone, and the grants are what they were.
 * And the proof is shown able to fail: with the office check removed from one function (on this clone, inside a
 * savepoint), the other office's person is accepted and the check goes red; restored, it is green again.
 */
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'x390')
const run = Date.now().toString(36)
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const by = (v: string | null) => (v === null ? 'null' : lit(v))
const results: { what: string; ok: boolean }[] = []
const check = (what: string, ok: boolean, detail = '') => {
  results.push({ what, ok })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === '' ? '' : ` - ${detail}`}`)
}
const rows = async (sql: string) => (await db.execute(sql)).rows as Record<string, any>[]
const one = async (sql: string) => (await rows(sql))[0] as Record<string, any>
const asJson = (v: unknown): Record<string, any> =>
  (typeof v === 'string' ? JSON.parse(v) : (v ?? {})) as Record<string, any>

/** One call, isolated by a savepoint so an exception does not end the transaction. */
const call = async (sql: string): Promise<Record<string, any>> => {
  await db.execute('savepoint c390')
  try {
    const r = asJson((await one(`select (${sql})::jsonb as v`)).v)
    await db.execute('release savepoint c390')
    return r
  } catch (e) {
    await db.execute('rollback to savepoint c390')
    return { exception: String((e as Error).message ?? e) }
  }
}

const REFUSAL =
  /cannot tell who|does not know|test principal cannot|not the person this office belongs to|only its operator|sample office|only the person this office belongs to/i
const refused = (r: Record<string, any>) => typeof r.error === 'string' && REFUSAL.test(r.error)
const show = (r: Record<string, any>) => JSON.stringify(r).slice(0, 140)

await db.execute('begin')
try {
  // ---- the people and the offices -------------------------------------------------------------------------------------
  const G = String((await one('select app.operator_office()::text as o')).o)
  const T = String((await one('select app.test_office()::text as o')).o)
  const own = String((await one(`select app.office_actor(${lit(G)}::uuid) as a`)).a)
  const harness = String((await one(`select app.office_actor(${lit(T)}::uuid) as a`)).a)
  const otherKey = `person-b-390-${run}`
  const otherEmail = `person.b.${run}@example.invalid`
  await db.execute(
    `insert into auth.users (id, email) values (gen_random_uuid(), ${lit(otherEmail)})`,
  )
  const B = String(
    asJson(
      (
        await one(
          `select app.provision_person_office('Person B 390', ${lit(otherEmail)}, ${lit(otherKey)}) as v`,
        )
      ).v,
    ).office_id,
  )
  const kinds = await one(
    `select app.principal_kind(${lit(own)}) as own, app.principal_kind(${lit(otherKey)}) as other,
            app.principal_kind(${lit(harness)}) as harness, app.office_actor(${lit(B)}::uuid) as b_actor,
            public.deployment_operator(${lit(own)}) as own_operator`,
  )
  check(
    'the fixtures are what they claim: the operator office person, a person of ANOTHER office, the test principal',
    kinds.own === 'person' &&
      kinds.other === 'person' &&
      kinds.harness === 'harness' &&
      kinds.b_actor === otherKey &&
      kinds.own_operator === true &&
      B !== G,
    JSON.stringify(kinds),
  )

  // ---- what the doors act on: a real project in the operator's office, and a fixture project in the test office --------
  const project = async (office: string, name: string): Promise<{ id: string; slug: string }> => {
    const id = String(
      asJson(
        (
          await one(
            `select app.hq_create_project(${lit(office)}::uuid, ${lit(name)}, 'upload', ${lit(name.toLowerCase().replace(/[^a-z0-9]+/g, '-'))}, ${lit(name)}, true) as v`,
          )
        ).v,
      ).project_id,
    )
    const slug = String(
      (await one(`select slug from public.projects where project_id = ${lit(id)}::uuid`)).slug,
    )
    return { id, slug }
  }
  const P = await project(G, `Authority 390 real ${run}`)
  const F = await project(T, `fixture-authority-390-${run}`)
  const fx = await one(
    `select (select is_fixture from public.projects where project_id = ${lit(P.id)}::uuid) as p,
            (select is_fixture from public.projects where project_id = ${lit(F.id)}::uuid) as f`,
  )
  check(
    'the real project is real and the fixture is a fixture',
    fx.p === false && fx.f === true,
    JSON.stringify(fx),
  )

  const ins = async (sql: string) => String((await one(sql)).v)
  const job = await ins(
    `insert into public.jobs (office_id, correlation_id, project_id, idempotency_key, kind, requested_by, priority)
     values (${lit(G)}::uuid, gen_random_uuid(), ${lit(P.id)}::uuid, ${lit(`authority-390-${run}`)}, 'office.instruction', ${lit(own)}, 300)
     returning job_id::text as v`,
  )
  const output = await ins(
    `insert into public.outputs (job_id, staff_id, body, confidence, evidence, sources, deterministic, reviewer_status, model)
     values (${lit(job)}::uuid, (select staff_id from public.staff where slug = 'research-director'), 'An answer', 'medium',
             'inferred', '[]'::jsonb, false, 'pending', 'm/x') returning output_id::text as v`,
  )
  const proposal = await ins(
    `insert into public.proposals (office_id, staff_slug, kind, needed, title, remedy, argument)
     values (${lit(G)}::uuid, 'chief-of-staff', 'not_capable', ${lit(`need-390-${run}`)}, 'A title', 'A remedy', 'An argument')
     returning proposal_id::text as v`,
  )
  const suggestion = await ins(
    `insert into public.suggestions (office_id, project_id, kind, subject_ref, body, offer_kind, offer_args)
     values (${lit(G)}::uuid, ${lit(P.id)}::uuid, 'authority-390', ${lit(run)}, 'A suggestion worth noting', 'learn',
             jsonb_build_object('scope', 'global')) returning suggestion_id::text as v`,
  )
  const lesson = await ins(
    `insert into public.lessons (office_id, row_kind, scope, project_id, body, learned_by)
     values (${lit(G)}::uuid, 'lesson', 'project', ${lit(P.id)}::uuid, ${lit(`A lesson ${run}`)}, ${lit(own)})
     returning lesson_id::text as v`,
  )
  const undo = await ins(
    `insert into public.undoable_actions (action_id, correlation_id, job_id, kind, description, reversal, office_id, status, undo_deadline)
     values (gen_random_uuid(), gen_random_uuid(), ${lit(job)}::uuid, 'project.rename', 'renamed in the proof',
             jsonb_build_object('action', 'rename_project', 'args', jsonb_build_object('p_slug', ${lit(P.slug)}, 'p_name', ${lit(`Authority 390 real ${run}`)})),
             ${lit(G)}::uuid, 'available', app.now_utc() + interval '1 hour') returning action_id::text as v`,
  )
  const request = async (tool: string) =>
    ins(
      `insert into public.tool_requests (office_id, tool, asked_by, what_for)
       values (${lit(G)}::uuid, ${lit(tool)}, 'chief-of-staff', ${lit(`Reach for ${tool} in the proof`)}) returning request_id::text as v`,
    )
  const reqApprove = await request('calendar.read')
  const reqDecline = await request('calendar.write')
  const doc = await ins(
    `insert into public.documents (office_id, project_id, title) values (${lit(G)}::uuid, ${lit(P.id)}::uuid, 'Proof document')
     returning document_id::text as v`,
  )
  const jar = lit('{"cookies":[]}')
  // 1137: a standing yes to take away, and a question to answer, both in the operator's office.
  const standing = await ins(
    `insert into public.standing_authorizations (office_id, project_id, tool, reason, granted_by)
     values (${lit(G)}::uuid, ${lit(P.id)}::uuid, 'web.search', 'given in the proof', ${lit(own)})
     returning authorization_id::text as v`,
  )
  const blocker = await ins(
    `insert into public.blockers (office_id, job_id, project_id, requested_action, why_needed, consequences_of_delay,
                                  approval_options, originating_agent, work_can_continue)
     values (${lit(G)}::uuid, ${lit(job)}::uuid, ${lit(P.id)}::uuid, 'Send the summary?', 'it goes outside the office',
             'it waits', array['Send it', 'Not now'], 'chief-of-staff', true)
     returning blocker_id::text as v`,
  )

  // ---- the doors -----------------------------------------------------------------------------------------------------
  type Door = {
    name: string
    sql: (who: string | null) => string
    /** The row this door changes, read before and after a refused call: a refusal must leave it as it was. */
    state?: string
    deployment?: true
  }
  const doors: Door[] = [
    {
      name: 'app.approve_tool',
      sql: (w) => `app.approve_tool(${lit(G)}::uuid, ${lit(reqApprove)}::uuid, ${by(w)}, null)`,
      state: `select state from public.tool_requests where request_id = ${lit(reqApprove)}::uuid`,
    },
    {
      name: 'app.decline_tool',
      sql: (w) =>
        `app.decline_tool(${lit(G)}::uuid, ${lit(reqDecline)}::uuid, ${by(w)}, 'not one we need just now')`,
      state: `select state from public.tool_requests where request_id = ${lit(reqDecline)}::uuid`,
    },
    {
      name: 'app.hq_staff_tool_set',
      sql: (w) =>
        `app.hq_staff_tool_set(${lit(G)}::uuid, 'finance-director', 'web.search', true, ${by(w)})`,
      state: `select count(*) from public.staff_tools where office_id = ${lit(G)}::uuid and staff_slug = 'finance-director' and tool = 'web.search'`,
    },
    {
      name: 'app.revoke_tool',
      sql: (w) => `app.revoke_tool(${lit(G)}::uuid, 'finance-director', 'web.search', ${by(w)})`,
      state: `select count(*) from public.staff_tools where office_id = ${lit(G)}::uuid and staff_slug = 'finance-director' and tool = 'web.search'`,
    },
    {
      name: 'app.hq_autonomy_set',
      sql: (w) =>
        `app.hq_autonomy_set(${lit(G)}::uuid, 'suggest', ${lit(P.id)}::uuid, ${by(w)}, 'proof')`,
      state: `select count(*) from public.autonomy_settings where office_id = ${lit(G)}::uuid`,
    },
    {
      name: 'app.say_in_project',
      sql: (w) =>
        `app.say_in_project(${lit(G)}::uuid, ${lit(P.id)}::uuid, 'hello from the proof', p_by => ${by(w)})`,
      state: `select count(*) from public.inbound_commands where office_id = ${lit(G)}::uuid`,
    },
    {
      name: 'app.send_to_agent',
      sql: (w) =>
        `app.send_to_agent(${lit(G)}::uuid, 'document', ${lit(doc)}::uuid, 'summarise', p_by => ${by(w)})`,
      state: `select count(*) from public.inbound_commands where office_id = ${lit(G)}::uuid`,
    },
    {
      name: 'app.browser_session_establish',
      sql: (w) =>
        `app.browser_session_establish(${lit(G)}::uuid, ${lit(P.id)}::uuid, 'supplier.example.com', 'Read the trade price list every Monday.', ${jar}, ${by(w)})`,
      state: `select count(*) from public.browser_sessions where project_id = ${lit(P.id)}::uuid`,
    },
    {
      name: 'app.browser_session_open',
      sql: (w) =>
        `app.browser_session_open(${lit(G)}::uuid, ${lit(P.id)}::uuid, 'prices.example.com', 'Read the price list every Monday morning.', null, ${by(w)})`,
      state: `select count(*) from public.browser_sessions where project_id = ${lit(P.id)}::uuid`,
    },
    {
      name: 'app.decide_output',
      sql: (w) =>
        `app.decide_output(${lit(G)}::uuid, ${lit(output)}::uuid, 'rejected', 'not this one', ${by(w)})`,
      state: `select reviewer_status::text from public.outputs where output_id = ${lit(output)}::uuid`,
    },
    {
      name: 'app.decide_proposal',
      sql: (w) =>
        `app.decide_proposal(${lit(G)}::uuid, ${lit(proposal)}::uuid, 'declined', 'not now', ${by(w)})`,
      state: `select state from public.proposals where proposal_id = ${lit(proposal)}::uuid`,
    },
    {
      name: 'app.decide_suggestion',
      sql: (w) =>
        `app.decide_suggestion(${lit(G)}::uuid, ${lit(suggestion)}::uuid, false, ${by(w)})`,
      state: `select state from public.suggestions where suggestion_id = ${lit(suggestion)}::uuid`,
    },
    {
      name: 'app.retract_lesson',
      sql: (w) =>
        `app.retract_lesson(${lit(G)}::uuid, ${lit(lesson)}::uuid, 'no longer true', ${by(w)})`,
      state: `select count(*) from public.lessons where supersedes = ${lit(lesson)}::uuid`,
    },
    {
      name: 'app.hq_undo',
      sql: (w) => `app.hq_undo(${lit(G)}::uuid, ${lit(undo)}, ${by(w)})`,
      state: `select status::text from public.undoable_actions where action_id = ${lit(undo)}::uuid`,
    },
    {
      name: 'app.hq_set_google_secret',
      sql: (w) => `app.hq_set_google_secret('GOCSPX-proof390', ${by(w)})`,
      state: `select count(*) from vault.secrets where name = 'google.client_secret'`,
      deployment: true,
    },
    {
      name: 'app.hq_set_google_credentials',
      sql: (w) =>
        `app.hq_set_google_credentials('390.apps.googleusercontent.com', 'GOCSPX-proof390b', ${by(w)})`,
      state: `select value::text from public.system_config where key = 'google.client_id'`,
      deployment: true,
    },
    {
      name: 'app.hq_set_slack_credentials',
      sql: (w) =>
        `app.hq_set_slack_credentials(${lit(G)}::uuid, 'xoxb-1-2-3', repeat('a', 32), ${by(w)})`,
    },
    {
      name: 'app.hq_forget_google',
      sql: (w) => `app.hq_forget_google(${lit(G)}::uuid, ${by(w)})`,
      state: `select count(*) from public.system_config where key = 'google.granted_scopes'`,
    },
    {
      name: 'app.hq_disconnect',
      sql: (w) => `app.hq_disconnect(${lit(G)}::uuid, 'notion', ${by(w)})`,
    },
    {
      name: 'app.set_project_staff',
      sql: (w) =>
        `app.set_project_staff(${lit(G)}::uuid, ${lit(P.slug)}, 'finance-director', true, ${by(w)})`,
      state: `select count(*) from public.project_staff where project_id = ${lit(P.id)}::uuid`,
    },
    {
      name: 'app.set_project_instruction',
      sql: (w) =>
        `app.set_project_instruction(${lit(G)}::uuid, ${lit(P.slug)}, 'research-director', 'Prefer the transcripts to the summaries.', ${by(w)})`,
      state: `select count(*) from public.project_staff where project_id = ${lit(P.id)}::uuid and instruction <> ''`,
    },
    {
      name: 'app.create_automation',
      sql: (w) =>
        `app.create_automation(${lit(G)}::uuid, ${lit(P.slug)}, 'Every morning, summarise what changed overnight.', 1440, null, null, ${by(w)})`,
      state: `select count(*) from public.responsibilities where project_id = ${lit(P.id)}::uuid`,
    },
    // 1137: the three doors 1136 did not reach, called through the wrappers the gateway calls.
    {
      name: 'public.hq_grant_standing',
      sql: (w) =>
        `public.hq_grant_standing(${lit(G)}::uuid, 'web.read', 'in the proof', ${lit(P.id)}::uuid, null, ${by(w)})`,
      state: `select count(*) from public.standing_authorizations where office_id = ${lit(G)}::uuid and tool = 'web.read' and revoked_at is null`,
    },
    {
      name: 'public.hq_revoke_standing',
      sql: (w) =>
        `public.hq_revoke_standing(${lit(G)}::uuid, ${lit(standing)}::uuid, 'in the proof', ${by(w)})`,
      state: `select revoked_at from public.standing_authorizations where authorization_id = ${lit(standing)}::uuid`,
    },
    {
      name: 'app.hq_answer_blocker',
      sql: (w) =>
        `app.hq_answer_blocker(${lit(G)}::uuid, ${lit(blocker)}::uuid, 'Not now', ${by(w)})`,
      state: `select state, resolution from public.blockers where blocker_id = ${lit(blocker)}::uuid`,
    },
  ]

  const before = async (d: Door) =>
    d.state === undefined ? null : JSON.stringify(await rows(d.state))
  const strangers: { label: string; who: string | null; deploymentOnly?: true }[] = [
    { label: 'nobody (null)', who: null },
    { label: 'nobody (blank)', who: '  ' },
    { label: 'an unknown name', who: 'mallory' },
    { label: 'a person of another office', who: otherKey },
    { label: 'the test principal, on real data', who: harness },
  ]

  for (const d of doors) {
    for (const s of strangers) {
      const was = await before(d)
      const r = await call(`select ${d.sql(s.who)}`)
      const now = await before(d)
      check(
        `${d.name}: ${s.label} is refused and nothing changes`,
        refused(r) && was === now,
        show(r),
      )
    }
    const r = await call(`select ${d.sql(own)}`)
    check(
      `${d.name}: control - the office's own person (${own}) is not refused`,
      !refused(r) && r.exception === undefined,
      show(r),
    )
  }

  // ---- the automation the control made can be switched and removed, by that person only ------------------------------
  const auto = String(
    (
      await one(
        `select slug from public.responsibilities where project_id = ${lit(P.id)}::uuid order by created_at desc limit 1`,
      )
    ).slug,
  )
  for (const [name, sql, state] of [
    [
      'app.set_automation',
      (w: string | null) => `app.set_automation(${lit(G)}::uuid, ${lit(auto)}, false, ${by(w)})`,
      `select enabled from public.responsibilities where slug = ${lit(auto)} and office_id = ${lit(G)}::uuid`,
    ],
    [
      'app.remove_automation',
      (w: string | null) => `app.remove_automation(${lit(G)}::uuid, ${lit(auto)}, ${by(w)})`,
      `select count(*) from public.responsibilities where slug = ${lit(auto)} and office_id = ${lit(G)}::uuid`,
    ],
  ] as const) {
    for (const s of strangers) {
      const was = JSON.stringify(await rows(state))
      const r = await call(`select ${sql(s.who)}`)
      check(
        `${name}: ${s.label} is refused and nothing changes`,
        refused(r) && was === JSON.stringify(await rows(state)),
        show(r),
      )
    }
    const r = await call(`select ${sql(own)}`)
    check(`${name}: control - the office's own person is not refused`, r.ok === true, show(r))
  }

  // ---- the gateway's doors: a public wrapper called with no principal is refused, with one the person is not ----------
  const pub = await call(
    `select public.decide_proposal(${lit(G)}::uuid, ${lit(proposal)}::uuid, 'open')`,
  )
  check(
    'public.decide_proposal with no p_by (an old gateway) is refused by name',
    refused(pub),
    show(pub),
  )
  const pubUndo = await call(`select public.hq_undo(${lit(G)}::uuid, ${lit(undo)})`)
  check('public.hq_undo with no p_by is refused by name', refused(pubUndo), show(pubUndo))
  const pubOk = await call(
    `select public.decide_proposal(${lit(G)}::uuid, ${lit(proposal)}::uuid, 'open', null, ${lit(own)})`,
  )
  check(
    'control: public.decide_proposal with the person passes through',
    pubOk.ok === true,
    show(pubOk),
  )

  // ---- a test principal keeps exactly the reach it had: test traffic -------------------------------------------------
  const tStaff = await call(
    `select app.set_project_staff(${lit(T)}::uuid, ${lit(F.slug)}, 'finance-director', true, ${lit(harness)})`,
  )
  check("the test principal may change a FIXTURE project's team", tStaff.ok === true, show(tStaff))
  const tSay = await call(
    `select app.say_in_project(${lit(T)}::uuid, ${lit(F.id)}::uuid, 'a test question', p_by => ${lit(harness)})`,
  )
  check('the test principal may speak in a fixture project', tSay.ok === true, show(tSay))
  const testStaff = `verify-390-${run}`
  await db.execute(
    `insert into public.staff (slug, name, title, responsibilities, communication_style)
     values (${lit(testStaff)}, 'Probe', 'Probe', 'Probing the authority rules in a proof', 'plain')`,
  )
  const tTool = await call(
    `select app.hq_staff_tool_set(${lit(G)}::uuid, ${lit(testStaff)}, 'web.read', true, ${lit(harness)})`,
  )
  check(
    "the test principal may still change a TEST staff member's tools (0614, unchanged)",
    tTool.changed === true,
    show(tTool),
  )
  const tToolReal = await call(
    `select app.hq_staff_tool_set(${lit(G)}::uuid, 'research-director', 'web.read', false, ${lit(harness)})`,
  )
  check("but not a real staff member's", refused(tToolReal), show(tToolReal))
  const tReal = await call(
    `select app.set_project_staff(${lit(T)}::uuid, ${lit(F.slug)}, 'finance-director', true, ${lit(otherKey)})`,
  )
  check(
    'a person of another office cannot change the test office either',
    refused(tReal),
    show(tReal),
  )

  // ---- pg_proc: nothing fills a principal in, the old signatures are gone, the grants are as they were ----------------
  const defaulted = await rows(`
    select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as f
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('app', 'public') and p.prokind in ('f', 'p')
       and pg_get_function_arguments(p.oid) ~ '\\mp_(by|who|actor|answered_by|decided_by|requested_by)\\M[^,]*DEFAULT '''`)
  check(
    "no principal argument of any app or public function has a default value (none is 'grant')",
    defaulted.length === 0,
    defaulted.map((r) => r.f).join(', ') || 'none',
  )
  const grantDefault = await rows(`
    select n.nspname || '.' || p.proname as f, pg_get_function_arguments(p.oid) as a
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('app', 'public') and p.prokind in ('f', 'p')
       and pg_get_function_arguments(p.oid) ~ 'DEFAULT ''grant'''`)
  check(
    "the only argument anywhere still defaulting to 'grant' is add_project_alias's source label (not a principal)",
    grantDefault.every(
      (r) => r.f === 'app.add_project_alias' && /p_source text DEFAULT 'grant'/.test(r.a),
    ),
    grantDefault.map((r) => r.f).join(', ') || 'none',
  )
  const converted = doors.map((d) => d.name).concat(['app.set_automation', 'app.remove_automation'])
  const filled = await rows(`
    select n.nspname || '.' || p.proname as f
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where p.prokind = 'f' and n.nspname || '.' || p.proname = any (array[${converted.map(lit).join(', ')}])
       and (pg_get_functiondef(p.oid) ~* 'coalesce\\(\\s*nullif\\(\\s*b?trim\\([^;]*office_actor'
            or pg_get_functiondef(p.oid) ~* 'coalesce\\([^;]*p_by[^;]*''grant'''
            or pg_get_functiondef(p.oid) !~ '(office|deployment)_authority_refusal\\(')`)
  check(
    `none of the ${String(converted.length)} converted functions fills a principal in, and every one asks`,
    filled.length === 0,
    filled.map((r) => r.f).join(', ') || 'all ask',
  )
  const gone = await one(`
    select bool_and(to_regprocedure(s) is null) as gone from unnest(array[
      'app.decide_output(uuid,uuid,text,text)', 'app.hq_undo(uuid,text)', 'app.hq_set_google_secret(text)',
      'app.hq_set_google_credentials(text,text)', 'app.hq_set_slack_credentials(uuid,text,text)',
      'app.hq_forget_google(uuid)', 'app.hq_disconnect(uuid,text)', 'app.hq_disconnect_recording(uuid,text)',
      'app.set_automation(uuid,text,boolean)', 'app.remove_automation(uuid,text)',
      'public.decide_output(uuid,uuid,text,text)', 'public.hq_undo(uuid,text)', 'public.hq_set_google_secret(text)',
      'public.hq_set_google_credentials(text,text)', 'public.hq_set_slack_credentials(uuid,text,text)',
      'public.hq_forget_google(uuid)', 'public.hq_disconnect(uuid,text)', 'public.set_automation(uuid,text,boolean)',
      'public.remove_automation(uuid,text)']) s`)
  check('the signatures that did not ask are gone (no second door left behind)', gone.gone === true)
  const acl = await rows(`
    select n.nspname || '.' || p.proname as f,
           has_function_privilege('anon', p.oid, 'execute') as anon,
           has_function_privilege('authenticated', p.oid, 'execute') as authed,
           has_function_privilege('service_role', p.oid, 'execute') as service
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where (n.nspname = 'app' and p.proname = any (array[${converted.map((c) => lit(c.slice(4))).join(', ')}, 'office_authority_refusal', 'deployment_authority_refusal', 'hq_disconnect_recording']))
        or (n.nspname = 'public' and p.proname = any (array['decide_output', 'hq_undo', 'hq_set_google_secret', 'hq_set_google_credentials',
              'hq_set_slack_credentials', 'hq_forget_google', 'hq_disconnect', 'set_automation', 'remove_automation', 'decide_proposal',
              'decide_suggestion', 'retract_lesson', 'browser_session_establish', 'set_project_staff', 'set_project_instruction', 'create_automation']))`)
  const browser = acl.filter((r) => r.anon || r.authed)
  const appService = acl.filter((r) => String(r.f).startsWith('app.') && r.service)
  const pubNoService = acl.filter((r) => String(r.f).startsWith('public.') && !r.service)
  check(
    `the grants: no browser role reaches any of the ${String(acl.length)} functions, the app ones are the owner's, the public ones the gateway's`,
    acl.length >= 40 &&
      browser.length === 0 &&
      appService.length === 0 &&
      pubNoService.length === 0,
    JSON.stringify({
      browser: browser.map((r) => r.f),
      appService: appService.map((r) => r.f),
      pubNoService: pubNoService.map((r) => r.f),
    }),
  )

  // ---- sabotage: the proof can fail. The office check is taken out of one function, then put back --------------------
  await db.execute('savepoint sabotage')
  const def = String(
    (
      await one(
        `select pg_get_functiondef('app.set_project_instruction(uuid,text,text,text,text)'::regprocedure) as d`,
      )
    ).d,
  )
  const block = def.match(
    / {2}-- 1136 \(#390\): judged by the project[^\n]*\n {2}if app\.office_authority_refusal[\s\S]*?end if;\n/,
  )
  check('sabotage: the office check is found in app.set_project_instruction', block !== null)
  if (block !== null) {
    await db.execute(def.replace(block[0], ''))
    const sab = await call(
      `select app.set_project_instruction(${lit(G)}::uuid, ${lit(P.slug)}, 'strategy-director', 'Written by a stranger to this office.', ${lit(otherKey)})`,
    )
    check(
      "sabotage: with the check removed the other office's person is ACCEPTED, so the check above would go red",
      !refused(sab) && sab.ok === true,
      show(sab),
    )
    await db.execute('rollback to savepoint sabotage')
    const back = await call(
      `select app.set_project_instruction(${lit(G)}::uuid, ${lit(P.slug)}, 'strategy-director', 'Written by a stranger to this office.', ${lit(otherKey)})`,
    )
    check(
      "sabotage: restored, the other office's person is refused again",
      refused(back),
      show(back),
    )
  }

  // ---- sabotage for 1137: public.hq_grant_standing put back to the principal check only (the pre-1137 body) -----------
  await db.execute('savepoint sabotage1137')
  await db.execute(`
    create or replace function public.hq_grant_standing(p_office uuid, p_tool text, p_reason text,
      p_project uuid default null, p_until timestamptz default null, p_by text default null)
     returns jsonb language sql security definer set search_path to '' as $f$
      select case when app.authority_refusal(p_by, null, p_project) is not null
                  then jsonb_build_object('error', app.authority_refusal(p_by, null, p_project))
                  else app.grant_standing(p_office, p_tool, p_project, p_reason, btrim(p_by), p_until) end $f$`)
  const sab1137 = await call(
    `select public.hq_grant_standing(${lit(G)}::uuid, 'web.read', 'a stranger', ${lit(P.id)}::uuid, null, ${lit(otherKey)})`,
  )
  check(
    "sabotage 1137: without the office check the other office's person GIVES a standing yes, so the check above would go red",
    !refused(sab1137) && sab1137.exception === undefined && sab1137.error === undefined,
    show(sab1137),
  )
  await db.execute('rollback to savepoint sabotage1137')
  const back1137 = await call(
    `select public.hq_grant_standing(${lit(G)}::uuid, 'web.read', 'a stranger', ${lit(P.id)}::uuid, null, ${lit(otherKey)})`,
  )
  check(
    "sabotage 1137: restored, the other office's person is refused again",
    refused(back1137),
    show(back1137),
  )
} finally {
  await db.execute('rollback')
}

const failed = results.filter((r) => !r.ok).length
console.log(`\n${String(results.length - failed)}/${String(results.length)} passed`)
await db.end()
process.exitCode = failed === 0 ? 0 : 1
