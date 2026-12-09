/**
 * Run 2: an effect is authorised once, an ask is bound to the exact action, and a No is remembered.
 *
 *   npx tsx scripts/isolated/authority.ts <replica-db>
 *
 * The REAL `mayAct` (-> `app.authorize_effect`), `governOutward`, `compile`, the blocker functions and the
 * to-do trigger, against an isolated replica carrying migration 0611. Each property has its NEGATIVE
 * control (a grant that exists, an action that differs, a window that has passed, a principal that is known)
 * so a boundary that refuses everything cannot pass. Effects are read from canonical state.
 */

import { readFileSync } from 'node:fs'
import { governOutward, mayAct } from '../../src/agents/approval.ts'
import { to } from '../../src/agents/destination.ts'
import { compile } from '../../src/agents/perform.ts'
import { raiseBlocker } from '../../src/inference/record.ts'
import { fingerprint, pauseJob } from '../../src/jobs/checkpoint.ts'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'authority')
const run = Date.now().toString(36)
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string) => (await db.execute(sql)).rows[0] as Record<string, unknown>
const results: { ok: boolean }[] = []
const check = (what: string, ok: boolean, detail: string) => {
  results.push({ ok })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} - ${detail}`)
}
const json = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v) as Record<string, unknown>
const project = async (label: string, dial = 'suggest'): Promise<string> => {
  const id = String(
    json(
      (
        await one(`select app.hq_create_project(app.operator_office(), ${lit(`Authority ${label} ${run}`)}, 'upload', ${lit(`authority-${label}-${run}`)},
          ${lit(`Authority ${label} ${run}`)}, true) as v`)
      ).v,
    ).project_id,
  )
  await db.execute(
    `insert into public.autonomy_settings (office_id, project_id, level, set_by, reason) values (app.operator_office(), ${lit(id)}::uuid, ${lit(dial)}, 'grant', 'authority proof')`,
  )
  return id
}
const job = async (p: string, by: string, kind = 'office.instruction'): Promise<string> =>
  String(
    (
      await one(`insert into public.jobs (office_id, kind, requested_by, project_id, idempotency_key, correlation_id)
        values (app.operator_office(), ${lit(kind)}, ${lit(by)}, ${lit(p)}::uuid, 'au-' || gen_random_uuid(), gen_random_uuid())
        returning job_id::text as id`)
    ).id,
  )
const OPTS = ['Yes, do it', 'No, leave it']
/** A question about one exact action, as a plan step raises it. */
const ask = async (p: string, j: string, fp: string, tool = 'notebook.write') =>
  String(
    (
      await one(`insert into public.blockers (office_id, project_id, job_id, requested_action, why_needed, consequences_of_delay,
          approval_options, originating_agent, work_can_continue, action_fingerprint, decline_option)
        values (app.operator_office(), ${lit(p)}::uuid, ${lit(j)}::uuid, ${lit(`Do the thing for ${tool}`)}, 'authority proof',
          'Nothing happens until somebody answers this question.', array[${OPTS.map(lit).join(',')}],
          'chief-of-staff', true, ${lit(fp)}, 'No, leave it') returning blocker_id::text as id`)
    ).id,
  )
const answer = async (b: string, a: string, by = 'grant') =>
  json(
    (
      await one(
        `select app.hq_answer_blocker(coalesce((select zz_o.office_id from public.blockers zz_o where zz_o.blocker_id = ${lit(b)}::uuid), app.operator_office()), ${lit(b)}::uuid, ${lit(a)}, ${lit(by)})::text as r`,
      )
    ).r,
  )

/*
  WHERE A DELIVERY GOES (#514, ADR-0093). For slack.post, notebook.write, gmail.* and the other delivering capabilities the
  boundary is given the larger of the declared audience and the one the destination proves, and a delivery that names no
  destination is outside. The controls below that expect a delivery FOR THE OFFICE to proceed therefore name a destination
  the office's own records prove is inside: its own Slack channel with only its own members, a notebook attached to the
  project, or its own address. The verdicts they expect are unchanged; `outside-floor-from-destination` proves the rest.
*/
const SLACK_TEAM = `TAU${run.toUpperCase()}`.slice(0, 20)
const SLACK_BOT = `BAU${run.toUpperCase()}`
const SLACK_ME = `UAU${run.toUpperCase()}`
const SLACK_CHANNEL = `CAU${run.toUpperCase()}`
await db.execute(`insert into public.slack_workspaces (team_id, team_name, bot_user_id, office_id)
  values (${lit(SLACK_TEAM)}, 'authority proof', ${lit(SLACK_BOT)}, app.operator_office())`)
await db.execute(`insert into public.slack_channel_map (channel_id, team_id, channel_name, purpose)
  values (${lit(SLACK_CHANNEL)}, ${lit(SLACK_TEAM)}, 'authority-proof', 'general')`)
await db.execute(`insert into public.subject_identities (office_id, subject, origin_channel, actor, kind, note)
  values (app.operator_office(), coalesce((select subject from public.subject_identities
            where office_id = app.operator_office() and kind = 'person' limit 1), 'grant'),
          'slack', ${lit(SLACK_ME)}, 'person', 'authority proof')`)
const OUR_CHANNEL = to.slack(SLACK_CHANNEL, [SLACK_ME, SLACK_BOT])
const OUR_ADDRESS = to.email([
  String(
    (
      await one(`select u.email as e from public.offices o join auth.users u on u.id = o.auth_user_id
                  where o.office_id = app.operator_office()`)
    ).e,
  ),
])
/** A notebook attached to the project, so writing into it is writing into the office's own. */
const ourNotebook = async (p: string) => {
  const ref = `nb-authority-${p.slice(0, 8)}-${run}`
  await db.execute(`insert into public.project_attachments (project_id, connector, external_ref, display_name, role)
    values (${lit(p)}::uuid, 'notebooklm', ${lit(ref)}, 'Authority proof notebook', 'source')`)
  return to.notebook(ref)
}

// ---- 1. a specialist's grant is a runtime input ----------------------------
{
  const p = await project('staff', 'act')
  const [holder, bare] = (
    await db.execute(`select slug from public.staff order by slug limit 2`)
  ).rows.map((r) => String((r as { slug: string }).slug))
  await db.execute(
    `insert into public.staff_tools (office_id, staff_slug, tool) values (app.operator_office(),${lit(String(holder))}, 'task.create') on conflict do nothing`,
  )
  await db.execute(
    `delete from public.staff_tools where staff_slug = ${lit(String(bare))} and tool = 'task.create'`,
  )
  const yes = await mayAct(db as never, { projectId: p, tool: 'task.create', staff: holder })
  const no = await mayAct(db as never, { projectId: p, tool: 'task.create', staff: bare })
  const nobody = await mayAct(db as never, { projectId: p, tool: 'task.create' })
  check('a specialist who holds the tool may (control)', yes.verdict === 'proceed', yes.verdict)
  check(
    'a specialist who does NOT hold it is refused, and the sentence names them',
    no.verdict === 'refuse' &&
      no.reason === 'specialist_not_granted' &&
      no.because.includes(String(bare)),
    `${no.verdict} - ${no.because.slice(0, 70)}`,
  )
  check(
    'no specialist named is the office acting as itself, unchanged',
    nobody.verdict === 'proceed',
    nobody.verdict,
  )
  const off = await mayAct(db as never, { projectId: p, tool: 'gmail.send', staff: holder })
  check(
    'a grant cannot lift a tool the registry has switched off',
    off.verdict === 'refuse',
    off.verdict,
  )
}

// ---- 2. an outside audience never proceeds on its own ----------------------
{
  const p = await project('outside', 'act')
  const person = await job(p, 'telegram:grant-out')
  await db.execute(
    `select app.grant_standing(app.operator_office(), 'slack.post', ${lit(p)}::uuid, 'authority proof', 'grant', null)`,
  )
  const inside = await mayAct(db as never, {
    projectId: p,
    tool: 'slack.post',
    audience: 'office',
    destination: OUR_CHANNEL,
  })
  const out = await mayAct(db as never, {
    projectId: p,
    tool: 'slack.post',
    audience: 'outside',
    jobAskedFor: person,
    destination: OUR_CHANNEL,
  })
  check(
    'control: the same tool for the office at act proceeds',
    inside.verdict === 'proceed',
    inside.verdict,
  )
  check(
    'an outside audience asks even at act, with a standing row and a person having asked',
    out.verdict === 'ask' && out.reason === 'outside_audience',
    `${out.verdict}/${String(out.reason)}`,
  )
  const j = await job(p, 'telegram:grant-out2')
  const fp = await fingerprint({ tool: 'slack.post', to: 'the supplier', text: run })
  const b = await ask(p, j, fp, 'slack.post')
  await answer(b, 'Yes, do it')
  const said = await mayAct(db as never, {
    projectId: p,
    tool: 'slack.post',
    audience: 'outside',
    fingerprint: fp,
    job: j,
  })
  check(
    'and his yes to exactly that message proceeds',
    said.verdict === 'proceed' && said.approved,
    said.verdict,
  )
}

// ---- 3. an approval binds the exact action ---------------------------------
{
  const p = await project('exact')
  const j = await job(p, 'telegram:grant-exact')
  const fp1 = await fingerprint({ step: 's1', why: `file ${run}` })
  const fp2 = await fingerprint({ step: 's1', why: `file something else ${run}` })
  const b = await ask(p, j, fp1)
  const before = await mayAct(db as never, {
    projectId: p,
    tool: 'notebook.write',
    fingerprint: fp1,
    job: j,
  })
  check('unanswered: asks', before.verdict === 'ask', before.verdict)
  await answer(b, 'Yes, do it')
  const same = await mayAct(db as never, {
    projectId: p,
    tool: 'notebook.write',
    fingerprint: fp1,
    job: j,
  })
  const changed = await mayAct(db as never, {
    projectId: p,
    tool: 'notebook.write',
    fingerprint: fp2,
    job: j,
  })
  const other = await mayAct(db as never, {
    projectId: p,
    tool: 'notebook.write',
    fingerprint: fp1,
    job: await job(p, 'telegram:grant-exact2'),
  })
  check('yes to THIS action proceeds', same.verdict === 'proceed' && same.approved, same.verdict)
  check('the same yes does not cover a changed action', changed.verdict === 'ask', changed.verdict)
  check("and is not another job's yes", other.verdict === 'ask', other.verdict)
}

// ---- 4. a No is durable, specific, and expires ------------------------------
{
  const p = await project('declined')
  const j = await job(p, 'telegram:grant-no')
  const fp = await fingerprint({ step: 's2', why: `send ${run}` })
  const fpOther = await fingerprint({ step: 's2', why: `send a different thing ${run}` })
  const b = await ask(p, j, fp)
  const r = await answer(b, 'No, leave it')
  const same = await mayAct(db as never, {
    projectId: p,
    tool: 'notebook.write',
    fingerprint: fp,
    job: j,
  })
  check(
    'the No is recorded as a column and by whom',
    String(
      (
        await one(
          `select answered_option || ' / ' || answered_by as v from public.blockers where blocker_id = ${lit(b)}::uuid`,
        )
      ).v,
    ) === 'No, leave it / grant',
    JSON.stringify(r).slice(0, 60),
  )
  check(
    'this job: the declined action is refused, not asked',
    same.verdict === 'refuse' && same.declined,
    same.verdict,
  )
  const later = await mayAct(db as never, {
    projectId: p,
    tool: 'notebook.write',
    fingerprint: fp,
    job: await job(p, 'telegram:grant-no2'),
  })
  check(
    'a later job proposing the SAME action is refused and told why, not asked',
    later.verdict === 'refuse' && later.remembered,
    `${later.verdict} - ${later.because.slice(0, 60)}`,
  )
  const diff = await mayAct(db as never, {
    projectId: p,
    tool: 'notebook.write',
    fingerprint: fpOther,
    job: await job(p, 'telegram:grant-no3'),
  })
  check(
    'a different action is asked afresh (the No is specific)',
    diff.verdict === 'ask',
    diff.verdict,
  )
  await db.execute(
    `update public.blockers set resolved_at = resolved_at - interval '31 days' where blocker_id = ${lit(b)}::uuid`,
  )
  const expired = await mayAct(db as never, {
    projectId: p,
    tool: 'notebook.write',
    fingerprint: fp,
    job: await job(p, 'telegram:grant-no4'),
  })
  check('past the window it may be asked again', expired.verdict === 'ask', expired.verdict)
  // cancelling the job is NOT a refusal of the action
  const j2 = await job(p, 'telegram:grant-cancel')
  const fp3 = await fingerprint({ step: 's3', why: `cancel ${run}` })
  await ask(p, j2, fp3)
  await db.execute(`update public.jobs set state = 'cancelled' where job_id = ${lit(j2)}::uuid`)
  const cancelled = await mayAct(db as never, {
    projectId: p,
    tool: 'notebook.write',
    fingerprint: fp3,
    job: await job(p, 'telegram:grant-cancel2'),
  })
  check(
    'cancelling the objective is not a refusal of the action',
    cancelled.verdict === 'ask',
    cancelled.verdict,
  )
}

// ---- 5. a duty does not ask again after a No --------------------------------
{
  const p = await project('duty')
  const notebook = await ourNotebook(p)
  const ask2 = async () => {
    const j = await job(p, 'duty:authority-proof', 'google.write_calendar_tasks')
    return {
      j,
      g: await governOutward(db as never, {
        jobId: j,
        projectId: p,
        tool: 'notebook.write',
        summary: 'The copy is behind',
        detail: '1. A',
        empty: false,
        agent: 'operations-director',
        destination: notebook,
      }),
    }
  }
  const first = await ask2()
  await answer(String(first.g.blocker), 'No, leave it')
  const blockersBefore = Number(
    (await one(`select count(*)::int as n from public.blockers where project_id = ${lit(p)}::uuid`))
      .n,
  )
  const second = await ask2()
  const blockersAfter = Number(
    (await one(`select count(*)::int as n from public.blockers where project_id = ${lit(p)}::uuid`))
      .n,
  )
  const impediments = Number(
    (
      await one(
        `select count(*)::int as n from public.job_impediments where job_id = ${lit(second.j)}::uuid`,
      )
    ).n,
  )
  check(
    'after "No, leave it" the next run raises nothing, announces nothing and records no fault, with a body the outputs table accepts',
    !second.g.go &&
      second.g.blocker === null &&
      second.g.said !== '' &&
      second.g.quiet &&
      blockersAfter === blockersBefore &&
      impediments === 0,
    `blockers ${String(blockersBefore)}->${String(blockersAfter)}, impediments ${String(impediments)}`,
  )
  await db.execute(
    `select app.grant_standing(app.operator_office(), 'notebook.write', ${lit(p)}::uuid, 'he changed his mind', 'grant', null)`,
  )
  const third = await ask2()
  check(
    'and a standing yes he gives later reopens it (control)',
    third.g.go,
    `go=${String(third.g.go)}`,
  )
}

// ---- 6. the to-do tick is an answer through the one door --------------------
{
  const p = await project('tick')
  const makeAsk = async (label: string) => {
    const j = await job(p, `telegram:grant-tick-${label}`)
    const b = String(
      (
        await one(`insert into public.blockers (office_id, project_id, job_id, requested_action, why_needed, consequences_of_delay,
            approval_options, originating_agent, work_can_continue, standing_tool, standing_option, decline_option)
          values (app.operator_office(), ${lit(p)}::uuid, ${lit(j)}::uuid, ${lit(`Keep it in step ${label}`)}, 'authority proof',
            'Nothing happens until somebody answers this question.',
            array['Yes, keep doing it without asking me', 'No, leave it'], 'chief-of-staff', false,
            'notebook.write', 'Yes, keep doing it without asking me', 'No, leave it') returning blocker_id::text as id`)
      ).id,
    )
    const t = String(
      (
        await one(
          `select task_id::text as id from public.tasks where satisfies_blocker = ${lit(b)}::uuid`,
        )
      ).id,
    )
    return { b, t }
  }
  const nobody = await makeAsk('nobody')
  await db.execute(
    `update public.tasks set state = 'done', done_at = now() where task_id = ${lit(nobody.t)}::uuid`,
  )
  const stillOpen = await one(
    `select b.state::text as bs, t.state::text as ts from public.blockers b, public.tasks t where b.blocker_id = ${lit(nobody.b)}::uuid and t.task_id = ${lit(nobody.t)}::uuid`,
  )
  check(
    'a tick from nobody the office can name reopens the to-do and leaves the question open',
    stillOpen.bs === 'open' && stillOpen.ts === 'todo',
    `${String(stillOpen.bs)}/${String(stillOpen.ts)}`,
  )
  const stranger = await makeAsk('stranger')
  await db.execute(
    `select app.hq_task_state(app.operator_office(), ${lit(stranger.t)},'done', null, 'somebody-unknown')`,
  )
  const s2 = await one(
    `select b.state::text as bs, t.state::text as ts from public.blockers b, public.tasks t where b.blocker_id = ${lit(stranger.b)}::uuid and t.task_id = ${lit(stranger.t)}::uuid`,
  )
  check(
    'and so does an unknown principal',
    s2.bs === 'open' && s2.ts === 'todo',
    `${String(s2.bs)}/${String(s2.ts)}`,
  )
  const known = await makeAsk('grant')
  await db.execute(
    `select app.hq_task_state(app.operator_office(), ${lit(known.t)},'done', null, 'grant')`,
  )
  const k = await one(
    `select b.state::text as bs, b.answered_by as by, b.answered_option as opt, (select count(*)::int from public.standing_authorizations where tool = 'notebook.write' and project_id = ${lit(p)}::uuid and revoked_at is null) as standing from public.blockers b where b.blocker_id = ${lit(known.b)}::uuid`,
  )
  check(
    'a tick by a known principal answers through hq_answer_blocker: who, which option, and what it promised',
    k.bs === 'resolved' &&
      k.by === 'grant' &&
      k.opt === 'Yes, keep doing it without asking me' &&
      Number(k.standing) === 1,
    JSON.stringify(k),
  )
}

// ---- 7. duplicate answers ---------------------------------------------------
{
  const p = await project('dup')
  const j = await job(p, 'telegram:grant-dup')
  const b = await ask(p, j, await fingerprint({ dup: run }))
  const first = await answer(b, 'Yes, do it')
  const second = await answer(b, 'No, leave it')
  check(
    'a second answer does not overwrite the first',
    first.ok === true &&
      second.already === true &&
      String(
        (
          await one(
            `select answered_option as o from public.blockers where blocker_id = ${lit(b)}::uuid`,
          )
        ).o,
      ) === 'Yes, do it',
    JSON.stringify(second).slice(0, 80),
  )
}

// ---- 8. the plan executor asks the same boundary, per step -------------------
{
  const p = await project('steps', 'act')
  const [holder, bare] = (
    await db.execute(`select slug from public.staff order by slug limit 2`)
  ).rows.map((r) => String((r as { slug: string }).slug))
  await db.execute(
    `insert into public.staff_tools (office_id, staff_slug, tool) values (app.operator_office(),${lit(String(holder))}, 'task.create') on conflict do nothing`,
  )
  await db.execute(
    `delete from public.staff_tools where staff_slug = ${lit(String(bare))} and tool = 'task.create'`,
  )
  const step = (id: string, specialist: string | null, audience: 'office' | 'outside') => ({
    goal: 'authority proof',
    steps: [
      { id, capability: 'task.create', why: `AUTH ${id} ${run}`, needs: [], specialist, audience },
    ],
    unreachable: [],
    refused: [],
    how: 'fallback',
  })
  const perform = async (id: string, specialist: string | null, audience: 'office' | 'outside') => {
    const j = await job(p, 'telegram:grant-steps', 'office.pursue')
    const [s] = compile(
      step(id, specialist, audience) as never,
      db as never,
      j,
      p,
      'authority proof',
    )
    return { j, done: await s?.run({}) }
  }
  const tasks = async (id: string) =>
    Number(
      (
        await one(
          `select count(*)::int as n from public.tasks where title like ${lit(`%AUTH ${id} ${run}%`)} and satisfies_blocker is null`,
        )
      ).n,
    )
  const ok = await perform('held', holder ?? null, 'office')
  check(
    'a step naming a specialist who holds the tool performs it',
    ok.done?.outcome !== undefined && (await tasks('held')) === 1,
    `tasks ${String(await tasks('held'))}`,
  )
  const denied = await perform('bare', bare ?? null, 'office')
  check(
    'a step naming a specialist who does NOT hold it performs nothing and says why',
    (await tasks('bare')) === 0 &&
      String(
        (denied.done?.outcome as { impediment?: string } | undefined)?.impediment ?? '',
      ).includes('not been given'),
    String((denied.done?.outcome as { impediment?: string } | undefined)?.impediment ?? '').slice(
      0,
      80,
    ),
  )
  const outside = await perform('outside', null, 'outside')
  check(
    'a step reaching outside the office pauses for approval even at act, and performs nothing',
    outside.done?.pause?.reason === 'awaiting_approval' && (await tasks('outside')) === 0,
    String(outside.done?.pause?.reason),
  )
  const q = await one(
    `select blocker_id::text as id, action_fingerprint as fp, decline_option as d from public.blockers where job_id = ${lit(outside.j)}::uuid`,
  )
  check(
    'the question it raised names the exact action and which option is the No',
    typeof q.fp === 'string' && q.d === 'No, leave it',
    `${String(q.fp).slice(0, 10)}... / ${String(q.d)}`,
  )
  await answer(String(q.id), 'No, leave it')
  const again = await perform('outside', null, 'outside')
  check(
    'after that No a fresh run of the same step is declined without asking',
    (again.done?.outcome as { declined?: boolean } | undefined)?.declined === true &&
      (await tasks('outside')) === 0,
    JSON.stringify(again.done?.outcome ?? {}).slice(0, 80),
  )
}

// ---- 8b. what is approved includes who acts and who it reaches --------------------------------
{
  const p = await project('binds', 'act')
  const [a, b] = (await db.execute(`select slug from public.staff order by slug limit 2`)).rows.map(
    (r) => String((r as { slug: string }).slug),
  )
  for (const who of [a, b]) {
    await db.execute(
      `insert into public.staff_tools (office_id, staff_slug, tool) values (app.operator_office(),${lit(String(who))}, 'task.create') on conflict do nothing`,
    )
  }
  const j = await job(p, 'telegram:grant-binds', 'office.pursue')
  const plan = (specialist: string | null, audience: 'office' | 'outside') => ({
    goal: 'binds proof',
    steps: [
      { id: 'k1', capability: 'task.create', why: `BINDS ${run}`, needs: [], specialist, audience },
    ],
    unreachable: [],
    refused: [],
    how: 'fallback',
  })
  const runStep = async (specialist: string | null, audience: 'office' | 'outside') => {
    const [st] = compile(plan(specialist, audience) as never, db as never, j, p, 'binds proof')
    return st?.run({})
  }
  const first = await runStep(a ?? null, 'outside')
  check(
    'an outside step asks (control)',
    first?.pause?.reason === 'awaiting_approval',
    String(first?.pause?.reason),
  )
  const qs = await one(
    `select blocker_id::text as id from public.blockers where job_id = ${lit(j)}::uuid order by created_at desc limit 1`,
  )
  await answer(String(qs.id), 'Yes, do it')
  const same = await runStep(a ?? null, 'outside')
  check(
    'the same step after his yes performs (control)',
    same?.outcome !== undefined && same.pause === undefined,
    JSON.stringify(same?.pause ?? same?.outcome).slice(0, 60),
  )
  const otherWho = await runStep(b ?? null, 'outside')
  check(
    'the same step by a DIFFERENT specialist is a different action: it asks again, it does not borrow the yes',
    otherWho?.pause?.reason === 'awaiting_approval',
    JSON.stringify(otherWho?.pause ?? otherWho?.outcome).slice(0, 60),
  )
}

// ---- 9. a question already open when 0611 lands still finds its answer -------
{
  const p = await project('backfill')
  const j = await job(p, 'telegram:grant-backfill', 'office.pursue')
  await db
    .execute(
      `update public.jobs set state = 'running', started_at = now(), leased_until = now() + interval '5 minutes', lease_owner = 'authority' where job_id = ${lit(j)}::uuid`,
    )
    .catch(() => undefined)
  const binds = { step: 's1:task.create', why: `backfill ${run}` }
  await pauseJob(db as never, j, {
    reason: 'awaiting_approval',
    detail: 'authority proof',
    resumeWhen: 'an answer',
    resumable: false,
    binds,
  })
  const b = String(
    (
      await one(`insert into public.blockers (office_id, project_id, job_id, requested_action, why_needed, consequences_of_delay, approval_options, originating_agent, work_can_continue)
      values (app.operator_office(), ${lit(p)}::uuid, ${lit(j)}::uuid, 'Backfill proof', 'authority proof', 'Nothing happens until somebody answers this question.', array['Yes, do it','No, leave it'], 'chief-of-staff', false) returning blocker_id::text as id`)
    ).id,
  )
  const sql = readFileSync(
    'migrations/0611_authorization_is_asked_once_and_a_no_is_remembered.sql',
    'utf8',
  )
  const block = /-- BACKFILL-BEGIN([\s\S]*?)-- BACKFILL-END/.exec(sql)?.[1] ?? ''
  check(
    'the backfill statement was found in the migration',
    block.includes('update public.blockers'),
    `${String(block.length)} chars`,
  )
  await db.execute(block)
  const fp = await fingerprint(binds)
  const row = await one(
    `select action_fingerprint as fp, decline_option as d from public.blockers where blocker_id = ${lit(b)}::uuid`,
  )
  check(
    'an open question gets the fingerprint of the pause it waits on, and its No',
    row.fp === fp && row.d === 'No, leave it',
    `${String(row.fp).slice(0, 10)}... / ${String(row.d)}`,
  )
  await answer(b, 'Yes, do it')
  const seen = await mayAct(db as never, {
    projectId: p,
    tool: 'notebook.write',
    fingerprint: fp,
    job: j,
  })
  check(
    'so his answer after the deploy is found by the resumed step',
    seen.verdict === 'proceed' && seen.approved,
    seen.verdict,
  )
}

// ---- 11. internal office work proceeds at suggest; outward effects still ask (0612) --------
{
  const p = await project('internal', 'suggest')
  const INTERNAL = ['task.create', 'task.extract', 'draft.create', 'document.create']
  for (const tool of INTERNAL) {
    const d = await mayAct(db as never, { projectId: p, tool })
    check(`internal ${tool} proceeds at suggest, unasked`, d.verdict === 'proceed', d.verdict)
  }
  for (const tool of INTERNAL) {
    const d = await mayAct(db as never, { projectId: p, tool, audience: 'outside' })
    check(
      `the SAME ${tool} asks when its audience is outside (the floor holds at level 1)`,
      d.verdict === 'ask' && d.reason === 'outside_audience',
      `${d.verdict}/${String(d.reason)}`,
    )
  }
  // calendar.write is not listed: migration 0424 seeds a standing authorization for the diary duty, so it proceeds by that row.
  for (const tool of ['slack.post', 'notebook.write']) {
    const d = await mayAct(db as never, { projectId: p, tool })
    check(`outward ${tool} (level 2) still asks at suggest`, d.verdict === 'ask', d.verdict)
  }
  const ingest = await mayAct(db as never, { projectId: p, tool: 'drive.ingest' })
  check(
    "drive.ingest (material from somebody else's system) still asks at suggest: it is not internal work",
    ingest.verdict === 'ask' && ingest.actionLevel === 2,
    `${ingest.verdict} level ${String(ingest.actionLevel)}`,
  )
  for (const tool of ['note.create', 'gmail.send']) {
    const d = await mayAct(db as never, { projectId: p, tool })
    check(
      `${tool} stays refused (switched off), whatever the dial says`,
      d.verdict === 'refuse',
      d.verdict,
    )
  }
  /*
    gmail.draft is on since 1161 (ADR-0087). Like any internal write the dial alone lets it proceed at suggest, so what
    holds it is the step's own rule: it always waits for his yes to the exact words. Both halves in one check, so it
    proves that rule is what makes the difference rather than a policy that asks for everything.
  */
  {
    // To the office's own address, so the outside floor (#514) is not what makes the difference here.
    const plain = await mayAct(db as never, {
      projectId: p,
      tool: 'gmail.draft',
      destination: OUR_ADDRESS,
    })
    const step = await mayAct(db as never, {
      projectId: p,
      tool: 'gmail.draft',
      destination: OUR_ADDRESS,
      alwaysAsk: 'A draft always waits for your yes to exactly these words.',
    })
    check(
      'gmail.draft (on since 1161) still waits for his yes to the exact words, whatever the dial says',
      plain.verdict === 'proceed' && step.verdict === 'ask' && step.reason === 'always_asks',
      `policy ${plain.verdict}, the step ${step.verdict}/${String(step.reason)}`,
    )
  }
  const watch = await project('observe', 'observe')
  const obs = await mayAct(db as never, { projectId: watch, tool: 'task.create' })
  check('observe still refuses even an internal write', obs.verdict === 'refuse', obs.verdict)
  // a specialist without the grant is still refused an internal write
  const bare = String((await one(`select slug from public.staff order by slug limit 1`)).slug)
  await db.execute(
    `delete from public.staff_tools where staff_slug = ${lit(bare)} and tool = 'task.create'`,
  )
  const refused = await mayAct(db as never, { projectId: p, tool: 'task.create', staff: bare })
  check(
    'an internal write by a specialist who lacks the grant is still refused',
    refused.verdict === 'refuse' && refused.reason === 'specialist_not_granted',
    refused.verdict,
  )
  // the change is DATA: the boundary carries no special case for a tool or a dial setting
  const body = String(
    (
      await one(
        `select pg_get_functiondef('app.authorize_effect(uuid, uuid, text, uuid, text, text, text, uuid, text, text)'::regprocedure) as d`,
      )
    ).d,
  )
  check(
    'the boundary names no tool and no dial setting (the rule is a row, not a branch)',
    !/task\.create|draft\.create|suggest|observe/.test(body),
    'authorize_effect body scanned',
  )
  const may = String(
    (await one(`select pg_get_functiondef('app.may_act(uuid, text, uuid)'::regprocedure) as d`)).d,
  )
  check(
    'and neither does may_act',
    !/task\.create|draft\.create|'suggest'/.test(may),
    'may_act body scanned',
  )
  const cell = await one(
    `select verdict::text as v, (select level from public.tool_permissions where tool = 'drive.ingest') as di from public.autonomy_policy where autonomy = 'suggest' and action_level = 1`,
  )
  check(
    'what changed is exactly one matrix cell and one tool level',
    cell.v === 'proceed' && Number(cell.di) === 2,
    JSON.stringify(cell),
  )
}

// ---- 12. what the second review found, each with the state it would have corrupted ---------
{
  const p = await project('second-review', 'suggest')
  // (a) a recorded No on THIS step beats a later change of dial, a matrix cell, or a standing row
  const j = await job(p, 'telegram:grant-rv2')
  const fp = await fingerprint({ rv2: 'internal no', run })
  const b = await ask(p, j, fp)
  await answer(b, 'No, leave it')
  const internal = await mayAct(db as never, {
    projectId: p,
    tool: 'task.create',
    fingerprint: fp,
    job: j,
  })
  check(
    'a No recorded for this step beats 0612: an internal write that now proceeds is still refused',
    internal.verdict === 'refuse' && internal.declined === true,
    internal.verdict,
  )
  await db.execute(
    `select app.grant_standing(app.operator_office(), 'notebook.write', ${lit(p)}::uuid, 'review proof', 'grant', null)`,
  )
  const reviewNotebook = await ourNotebook(p)
  const withStanding = await mayAct(db as never, {
    projectId: p,
    tool: 'notebook.write',
    fingerprint: fp,
    job: j,
    destination: reviewNotebook,
  })
  check(
    "and a standing row granted later does not turn this job's recorded No into a proceed",
    withStanding.verdict === 'refuse',
    withStanding.verdict,
  )
  const elsewhere = await mayAct(db as never, {
    projectId: p,
    tool: 'notebook.write',
    fingerprint: fp,
    job: await job(p, 'telegram:grant-rv2b'),
    destination: reviewNotebook,
  })
  check(
    'control: another job, same action, under the standing row, proceeds (an explicit later yes is how a No is reversed)',
    elsewhere.verdict === 'proceed',
    elsewhere.verdict,
  )

  // (b) a real No and a harness No do not bind each other
  const pH = await project('two-sided', 'suggest')
  const fpH = await fingerprint({ rv2: 'two-sided', run })
  const hj = await job(pH, 'teamhq:verify-two-sided')
  const hb = await ask(pH, hj, fpH)
  await answer(hb, 'No, leave it')
  const realAsks = await mayAct(db as never, {
    projectId: pH,
    tool: 'notebook.write',
    fingerprint: fpH,
    job: await job(pH, 'telegram:grant-real'),
  })
  check(
    "a harness job's No does not silence a real run of the same action",
    realAsks.verdict === 'ask',
    realAsks.verdict,
  )
  const harnessAsks = await mayAct(db as never, {
    projectId: pH,
    tool: 'notebook.write',
    fingerprint: fpH,
    job: await job(pH, 'teamhq:verify-two-sided-b'),
  })
  check(
    'control: another harness run hears it',
    harnessAsks.verdict === 'refuse' && harnessAsks.remembered === true,
    harnessAsks.verdict,
  )
  const pR = await project('two-sided-real', 'suggest')
  const rj = await job(pR, 'telegram:grant-real-no')
  const rb = await ask(pR, rj, await fingerprint({ rv2: 'real no', run }))
  await answer(rb, 'No, leave it')
  const harnessUnbound = await mayAct(db as never, {
    projectId: pR,
    tool: 'notebook.write',
    fingerprint: await fingerprint({ rv2: 'real no', run }),
    job: await job(pR, 'teamhq:verify-unbound'),
  })
  check(
    'and a real No does not bind a harness run',
    harnessUnbound.verdict === 'ask',
    harnessUnbound.verdict,
  )

  // (c) two doors answer one question: the second is told it was already answered, and cannot overwrite
  const j3 = await job(p, 'telegram:grant-rv2c')
  const b3 = await ask(p, j3, await fingerprint({ rv2: 'race', run }))
  await answer(b3, 'Yes, do it')
  const late = json(
    (
      await one(
        `select app.answer_generation_approval(coalesce((select zz_o.office_id from public.blockers zz_o where zz_o.blocker_id = ${lit(b3)}::uuid), app.operator_office()), ${lit(b3)}::uuid, false, 'grant')::text as r`,
      )
    ).r,
  )
  const kept = await one(
    `select answered_option as o from public.blockers where blocker_id = ${lit(b3)}::uuid`,
  )
  check(
    'the button door cannot overwrite an answer already given',
    late.already === true && kept.o === 'Yes, do it',
    JSON.stringify(late).slice(0, 70),
  )
  const lockSrc = String(
    (
      await one(
        `select pg_get_functiondef('app.answer_generation_approval(uuid, uuid, boolean, text)'::regprocedure) as d`,
      )
    ).d,
  )
  check(
    'and it reads the question under a lock (the race is closed, not just the sequence)',
    /for update/i.test(lockSrc),
    'FOR UPDATE present',
  )

  // (d) a to-do that was blocked keeps its reason when a refused tick puts it back
  const j4 = await job(p, 'telegram:grant-rv2d')
  const b4 = String(
    (
      await one(`insert into public.blockers (office_id, project_id, job_id, requested_action, why_needed, consequences_of_delay, approval_options, originating_agent, work_can_continue)
      values (app.operator_office(), ${lit(p)}::uuid, ${lit(j4)}::uuid, 'Blocked tick proof', 'review proof', 'Nothing happens until somebody answers this question.', array['Yes, do it','No, leave it'], 'chief-of-staff', false) returning blocker_id::text as id`)
    ).id,
  )
  const t4 = String(
    (
      await one(
        `select task_id::text as id from public.tasks where satisfies_blocker = ${lit(b4)}::uuid`,
      )
    ).id,
  )
  await db.execute(
    `select app.hq_task_state(app.operator_office(), ${lit(t4)}, 'blocked', 'waiting on the venue', null)`,
  )
  const refused = json(
    (
      await one(
        `select app.hq_task_state(app.operator_office(), ${lit(t4)}, 'done', null, null)::text as r`,
      )
    ).r,
  )
  const back = await one(
    `select state::text as s, blocked_on as w from public.tasks where task_id = ${lit(t4)}::uuid`,
  )
  check(
    'a refused tick of a BLOCKED to-do returns the clean refusal and keeps its reason',
    typeof refused.error === 'string' &&
      /not taken/.test(String(refused.error)) &&
      back.s === 'blocked' &&
      back.w === 'waiting on the venue',
    `${String(refused.error).slice(0, 40)} / ${String(back.s)} / ${String(back.w)}`,
  )

  // (e) the identity-bearing wrappers are not open to the anonymous and authenticated roles
  for (const fn of [
    'public.hq_answer_blocker(uuid, uuid, text, text)',
    'public.hq_approve_tool(uuid, uuid, jsonb, text)',
    'public.hq_decline_tool(uuid, uuid, text, text)',
    'public.hq_grant_standing(uuid, text, text, uuid, timestamptz, text)',
    'public.hq_revoke_standing(uuid, uuid, text, text)',
    'public.hq_withdraw_refusal(uuid, uuid, text)',
    'public.hq_task_state(uuid, text, text, text, text)',
    'public.sender_admitted(text, text, text)',
  ]) {
    const r = await one(
      `select has_function_privilege('anon', '${fn}', 'execute') as a, has_function_privilege('authenticated', '${fn}', 'execute') as u, has_function_privilege('service_role', '${fn}', 'execute') as s`,
    )
    check(
      `${fn}: only the gateway role may execute it`,
      r.a === false && r.u === false && r.s === true,
      JSON.stringify(r),
    )
  }
}

// ---- 13. what the third review found -------------------------------------------------------------
{
  const p = await project('third-review', 'suggest')
  // (a) reading is not reaching: the floor starts where something is written
  const read = await mayAct(db as never, { projectId: p, tool: 'db.read', audience: 'outside' })
  check(
    'a READ labelled outside proceeds (the floor starts at level 1)',
    read.verdict === 'proceed',
    read.verdict,
  )
  const write = await mayAct(db as never, {
    projectId: p,
    tool: 'draft.create',
    audience: 'outside',
  })
  check('control: a write labelled outside still asks', write.verdict === 'ask', write.verdict)

  // (b) the duty is held to its specialist's grant too
  const [holder, bare] = (
    await db.execute(`select slug from public.staff order by slug limit 2`)
  ).rows.map((r) => String((r as { slug: string }).slug))
  await db.execute(
    `insert into public.staff_tools (office_id, staff_slug, tool) values (app.operator_office(),${lit(String(holder))}, 'notebook.write') on conflict do nothing`,
  )
  await db.execute(
    `delete from public.staff_tools where staff_slug = ${lit(String(bare))} and tool = 'notebook.write'`,
  )
  const duty = async (agent: string) => {
    const j = await job(p, 'duty:third-review', 'google.write_calendar_tasks')
    return governOutward(db as never, {
      jobId: j,
      projectId: p,
      tool: 'notebook.write',
      summary: 's',
      detail: 'd',
      empty: false,
      agent,
    })
  }
  const granted = await duty(String(holder))
  check(
    'a duty by a specialist who holds the tool asks as it always did (control)',
    !granted.go && granted.blocker !== null,
    `blocker ${String(granted.blocker).slice(0, 8)}`,
  )
  const ungranted = await duty(String(bare))
  check(
    'a duty by a specialist whose grant was taken away is refused, whatever else holds',
    !ungranted.go &&
      ungranted.decision.reason === 'specialist_not_granted' &&
      ungranted.blocker === null,
    String(ungranted.decision.reason),
  )
  await db.execute(
    `select app.grant_standing(app.operator_office(), 'notebook.write', ${lit(p)}::uuid, 'third review', 'grant', null)`,
  )
  const standingToo = await duty(String(bare))
  check(
    'even with a standing authorization for the tool',
    !standingToo.go && standingToo.decision.reason === 'specialist_not_granted',
    String(standingToo.decision.reason),
  )

  // (c) a question in flight when 0611 lands still finds its answer under the NEW fingerprint
  const pf = await project('legacy', 'act')
  const jf = await job(pf, 'telegram:grant-legacy', 'office.pursue')
  await db
    .execute(
      `update public.jobs set state = 'running', started_at = now(), leased_until = now() + interval '5 minutes', lease_owner = 'authority' where job_id = ${lit(jf)}::uuid`,
    )
    .catch(() => undefined)
  const why = `LEGACY ${run}`
  const oldShape = {
    step: 'k9:task.create',
    capability: 'task.create',
    project: pf,
    why,
    needs: [] as string[],
  }
  await pauseJob(db as never, jf, {
    reason: 'awaiting_approval',
    detail: 'legacy',
    resumeWhen: 'an answer',
    resumable: false,
    binds: oldShape,
  })
  const bf = String(
    (
      await one(`insert into public.blockers (office_id, project_id, job_id, requested_action, why_needed, consequences_of_delay, approval_options, originating_agent, work_can_continue)
      values (app.operator_office(), ${lit(pf)}::uuid, ${lit(jf)}::uuid, 'Legacy proof', 'authority proof', 'Nothing happens until somebody answers this question.', array['Yes, do it','No, leave it'], 'chief-of-staff', false) returning blocker_id::text as id`)
    ).id,
  )
  const sql = readFileSync(
    'migrations/0611_authorization_is_asked_once_and_a_no_is_remembered.sql',
    'utf8',
  )
  await db.execute(/-- BACKFILL-BEGIN([\s\S]*?)-- BACKFILL-END/.exec(sql)?.[1] ?? 'select 1')
  await answer(bf, 'No, leave it')
  const legacyStep = (capability: 'task.create') => ({
    goal: 'legacy',
    steps: [{ id: 'k9', capability, why, needs: [], specialist: null, audience: 'outside' }],
    unreachable: [],
    refused: [],
    how: 'fallback',
  })
  const [st] = compile(legacyStep('task.create') as never, db as never, jf, pf, 'legacy proof')
  const res = await st?.run({})
  check(
    'a pre-0611 question answered No is honoured by the step that resumes under the new fingerprint, at a level where it would otherwise proceed',
    (res?.outcome as { declined?: boolean } | undefined)?.declined === true,
    JSON.stringify(res?.outcome ?? res?.pause ?? {}).slice(0, 80),
  )

  // (d) the revoke block, run against Supabase-style default privileges, closes every door it names
  const names = [
    'hq_answer_blocker',
    'hq_approve_tool',
    'hq_decline_tool',
    'hq_grant_standing',
    'hq_revoke_standing',
    'sender_admitted',
    'hq_withdraw_refusal',
    'hq_task_state',
    'hq_autonomy_set',
    'hq_staff_tool_set',
    'approve_document',
    'discard_document',
  ]
  await db.execute(`do $g$ declare f record; begin
      for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in (${names.map(lit).join(',')})
      loop execute format('grant execute on function %s to public, anon, authenticated', f.sig); end loop; end $g$`)
  const open = async () =>
    Number(
      (
        await one(
          `select count(*)::int as n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in (${names.map(lit).join(',')}) and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`,
        )
      ).n,
    )
  const before = await open()
  check(
    'control: with the default grants restored, those functions are open to anon and authenticated',
    before >= names.length,
    `${String(before)} open`,
  )
  const block = /-- REVOKE-BEGIN([\s\S]*?)-- REVOKE-END/.exec(sql)?.[1] ?? ''
  await db.execute(block)
  const after = await open()
  check(
    'the revoke block closes every one, and the gateway role keeps them',
    after === 0 &&
      Number(
        (
          await one(
            `select count(*)::int as n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in (${names.map(lit).join(',')}) and not has_function_privilege('service_role', p.oid, 'execute')`,
          )
        ).n,
      ) === 0,
    `${String(after)} still open`,
  )
  const pBy = Number(
    (
      await one(
        `select count(*)::int as n from pg_proc p where p.pronamespace = 'public'::regnamespace and pg_get_function_arguments(p.oid) ~ '\\mp_by\\M' and (has_function_privilege('anon', p.oid, 'execute'))`,
      )
    ).n,
  )
  check(
    'and no public function that names p_by is left open to anon',
    pBy === 0,
    `${String(pBy)} open`,
  )

  // (e) the set of enabled level-1 tools is a decision, not an accident
  const level1 = (
    await db.execute(
      `select tool from public.tool_permissions where level = 1 and enabled order by tool`,
    )
  ).rows.map((r) => String((r as { tool: string }).tool))
  check(
    'the enabled level-1 tools are exactly the ones classified as internal or read-only (a new one must be decided)',
    JSON.stringify(level1) ===
      JSON.stringify([
        'document.create',
        'draft.create',
        // Decided 9 December 2026 (migration 1161, ADR-0087): a reply put in his own Drafts reaches nobody unless he
        // sends it himself. The plan step always waits for his yes to the exact words (`alwaysAsk`), checked again
        // by the executor before it writes, and gmail.send stays level 3 and off.
        'gmail.draft',
        'preference.update',
        // Decided 7 October 2026 (migration 1001): keeps a report's look as the project's style. It writes one
        // row inside the office, reaches nobody, and asks before replacing an existing style, so it is internal.
        'style.save',
        'task.create',
        'task.extract',
        'web.read',
      ]),
    level1.join(','),
  )

  // (f) a tick from nobody writes no impediment, and a tick that answered offers no undo
  const j6 = await job(p, 'telegram:grant-third-tick')
  const b6 = String(
    (
      await one(`insert into public.blockers (office_id, project_id, job_id, requested_action, why_needed, consequences_of_delay, approval_options, originating_agent, work_can_continue)
      values (app.operator_office(), ${lit(p)}::uuid, ${lit(j6)}::uuid, 'Quiet tick proof', 'third review', 'Nothing happens until somebody answers this question.', array['Yes, do it','No, leave it'], 'chief-of-staff', false) returning blocker_id::text as id`)
    ).id,
  )
  const t6 = String(
    (
      await one(
        `select task_id::text as id from public.tasks where satisfies_blocker = ${lit(b6)}::uuid`,
      )
    ).id,
  )
  await db.execute(
    `update public.tasks set state = 'done', done_at = now() where task_id = ${lit(t6)}::uuid`,
  )
  await db.execute(
    `update public.tasks set state = 'done', done_at = now() where task_id = ${lit(t6)}::uuid`,
  )
  const imp = Number(
    (
      await one(
        `select count(*)::int as n from public.job_impediments where job_id = ${lit(j6)}::uuid`,
      )
    ).n,
  )
  check(
    'an external "done" with no principal is reconciled quietly: no append-only row per sync',
    imp === 0,
    `${String(imp)} impediments`,
  )
  const ok = json(
    (
      await one(
        `select app.hq_task_state(app.operator_office(), ${lit(t6)},'done', null, 'grant')::text as r`,
      )
    ).r,
  )
  check(
    'a tick that answers the question offers no undo (it could not take the answer back)',
    ok.undo === null || ok.undo === undefined,
    JSON.stringify(ok).slice(0, 80),
  )
}

// ---- 14. who holds task.extract and drive.ingest (1163, #387, ADR-0090) ------------------------
// Placed before section 10, which removes app.authorize_effect to prove the boundary throws without it.
{
  const p = await project('holders-387', 'suggest')
  // every permanent specialist in every active person office holds task.extract (0863 gave it only to new offices)
  const missing = (
    await db.execute(`select o.name, s.slug from public.offices o cross join public.staff s
       where o.kind = 'person' and o.state = 'active' and s.active and s.permanent and not s.is_fixture
         and not exists (select 1 from public.staff_tools st
                          where st.office_id = o.office_id and st.staff_slug = s.slug and st.tool = 'task.extract')`)
  ).rows
  const specialists = Number(
    (
      await one(
        `select count(*)::int as n from public.staff s where s.active and s.permanent and not s.is_fixture`,
      )
    ).n,
  )
  check(
    'every permanent specialist in every active person office holds task.extract (1163)',
    missing.length === 0 && specialists > 0,
    `${String(missing.length)} missing of ${String(specialists)} specialists per office`,
  )
  const holder = String(
    (
      await one(
        `select slug from public.staff where active and permanent and not is_fixture order by slug desc limit 1`,
      )
    ).slug,
  )
  const extract = await mayAct(db as never, { projectId: p, tool: 'task.extract', staff: holder })
  check(
    'so a plan step that names a specialist for task.extract proceeds at suggest, unasked',
    extract.verdict === 'proceed',
    `${extract.verdict}/${String(extract.reason)}`,
  )
  const outside = await mayAct(db as never, {
    projectId: p,
    tool: 'task.extract',
    staff: holder,
    audience: 'outside',
  })
  check(
    'the grant lifts no floor: the same step asks when its audience is outside',
    outside.verdict === 'ask' && outside.reason === 'outside_audience',
    `${outside.verdict}/${String(outside.reason)}`,
  )
  const watch = await project('holders-387-observe', 'observe')
  const watched = await mayAct(db as never, {
    projectId: watch,
    tool: 'task.extract',
    staff: holder,
  })
  check(
    'and the dial still governs it: at observe the same step is refused',
    watched.verdict === 'refuse' && watched.reason !== 'specialist_not_granted',
    `${watched.verdict}/${String(watched.reason)}`,
  )
  // negative control: the grant is what lets it through
  await db.execute(
    `delete from public.staff_tools where office_id = app.operator_office() and staff_slug = ${lit(holder)} and tool = 'task.extract'`,
  )
  const without = await mayAct(db as never, { projectId: p, tool: 'task.extract', staff: holder })
  check(
    'control: without the grant the same specialist is refused task.extract',
    without.verdict === 'refuse' && without.reason === 'specialist_not_granted',
    `${without.verdict}/${String(without.reason)}`,
  )
  await db.execute(
    `insert into public.staff_tools (office_id, staff_slug, tool) values (app.operator_office(), ${lit(holder)}, 'task.extract') on conflict do nothing`,
  )
  const provision = String(
    (
      await one(
        `select pg_get_functiondef('app.provision_person_office(text, text, text)'::regprocedure) as d`,
      )
    ).d,
  )
  check(
    'and a person office provisioned tomorrow still receives task.extract (0863 unchanged)',
    /\('task\.extract'\)/.test(provision) && !/\('drive\.ingest'\)/.test(provision),
    'provision_person_office body scanned',
  )

  // drive.ingest is office-only by design: the drive.watch duty performs it, as the office, never a specialist
  const ingestHolders = Number(
    (
      await one(`select count(*)::int as n from public.staff_tools st join public.offices o using (office_id)
       where st.tool = 'drive.ingest' and o.kind = 'person'`)
    ).n,
  )
  check(
    'no specialist holds drive.ingest: it is office-only by design (ADR-0090)',
    ingestHolders === 0,
    `${String(ingestHolders)} holder(s)`,
  )
  const named = await mayAct(db as never, { projectId: p, tool: 'drive.ingest', staff: holder })
  check(
    'so a plan step that names a specialist for drive.ingest is refused, and the sentence says it is not theirs',
    named.verdict === 'refuse' &&
      named.reason === 'specialist_not_granted' &&
      named.because.includes('drive.ingest'),
    `${named.verdict}/${String(named.reason)}`,
  )
  const office = await mayAct(db as never, { projectId: p, tool: 'drive.ingest' })
  check(
    'control: the office itself (the drive.watch duty, no specialist) is not refused; it asks at suggest',
    office.verdict === 'ask' && office.actionLevel === 2,
    `${office.verdict} level ${String(office.actionLevel)}`,
  )
}

// ---- 15. the dial offers only the settings that differ (1163, #387, ADR-0090) ------------------
{
  const offered = (
    await db.execute(
      `select c ->> 'id' as id from jsonb_array_elements(app.autonomy_choices()) with ordinality as t(c, n) order by n`,
    )
  ).rows.map((r) => String((r as { id: string }).id))
  check(
    'the dial offers observe, suggest and act: "Act, then show me" is no longer a choice',
    JSON.stringify(offered) === JSON.stringify(['observe', 'suggest', 'act']),
    offered.join(','),
  )
  const differs = (
    await db.execute(`select r.action_level, r.verdict::text as r, s.verdict::text as s
       from public.autonomy_policy r
       left join public.autonomy_policy s on s.autonomy = 'suggest' and s.action_level = r.action_level
      where r.autonomy = 'act_with_review' order by r.action_level`)
  ).rows as { action_level: number; r: string; s: string | null }[]
  check(
    'because act_with_review resolves exactly as suggest at every level (what the page relies on to show it as "Ask me first")',
    differs.length === 4 && differs.every((d) => d.r === d.s),
    differs.map((d) => `${String(d.action_level)}:${d.r}/${String(d.s)}`).join(' '),
  )
  // an office already set to it keeps working: the setter still accepts it, and the policy reads it like suggest
  const kept = await project('kept-387', 'suggest')
  const set = json(
    (
      await one(
        `select app.hq_autonomy_set(app.operator_office(), 'act_with_review', ${lit(kept)}::uuid, 'grant', 'authority proof')::text as r`,
      )
    ).r,
  )
  const level = String(
    (await one(`select app.autonomy_for_in(app.operator_office(), ${lit(kept)}::uuid)::text as l`))
      .l,
  )
  check(
    'an office or project still set to act_with_review keeps working: the setter accepts it and the dial reads it',
    set.error === undefined && level === 'act_with_review',
    `${JSON.stringify(set).slice(0, 60)} -> ${level}`,
  )
  const plain = await project('plain-387', 'suggest')
  const pairs: { tool: string; kept: string; plain: string }[] = []
  // one of each level: read (0), internal (1), outward (2), consequential (3, one that is switched on, so the dial is reached)
  for (const tool of ['db.read', 'task.create', 'notebook.write', 'task.board.delete']) {
    const a = await mayAct(db as never, { projectId: kept, tool })
    const b = await mayAct(db as never, { projectId: plain, tool })
    pairs.push({ tool, kept: a.verdict, plain: b.verdict })
  }
  check(
    'and every effect it is asked about is answered as a suggest project answers it',
    pairs.every((x) => x.kept === x.plain) && new Set(pairs.map((x) => x.plain)).size > 1,
    pairs.map((x) => `${x.tool}:${x.kept}/${x.plain}`).join(' '),
  )
}

// ---- 10. review findings, each with the state it would have corrupted --------
{
  const p = await project('review')
  // (a) a refused tick must not report success or offer an undo for it
  const j = await job(p, 'telegram:grant-review')
  const b = String(
    (
      await one(`insert into public.blockers (office_id, project_id, job_id, requested_action, why_needed, consequences_of_delay, approval_options, originating_agent, work_can_continue)
      values (app.operator_office(), ${lit(p)}::uuid, ${lit(j)}::uuid, 'Review tick', 'authority proof', 'Nothing happens until somebody answers this question.', array['Yes, do it','No, leave it'], 'chief-of-staff', false) returning blocker_id::text as id`)
    ).id,
  )
  const t = String(
    (
      await one(
        `select task_id::text as id from public.tasks where satisfies_blocker = ${lit(b)}::uuid`,
      )
    ).id,
  )
  const undosBefore = Number((await one(`select count(*)::int as n from public.undo_offers`)).n)
  const reply = json(
    (
      await one(
        `select app.hq_task_state(app.operator_office(), ${lit(t)}, 'done', null, null)::text as r`,
      )
    ).r,
  )
  const undosAfter = Number((await one(`select count(*)::int as n from public.undo_offers`)).n)
  const stored = String(
    (await one(`select state::text as s from public.tasks where task_id = ${lit(t)}::uuid`)).s,
  )
  check(
    'a refused tick is reported as not taken, matches the stored task, and offers no undo',
    typeof reply.error === 'string' && stored === 'todo' && undosAfter === undosBefore,
    `${String(reply.error).slice(0, 50)} / ${stored} / undo ${String(undosBefore)}->${String(undosAfter)}`,
  )

  // (b) an answer by the button path is a column too
  const j2 = await job(p, 'telegram:grant-button')
  const fp = await fingerprint({ button: run })
  const b2 = await ask(p, j2, fp)
  await db.execute(
    `select app.answer_generation_approval(coalesce((select zz_o.office_id from public.blockers zz_o where zz_o.blocker_id = ${lit(b2)}::uuid), app.operator_office()), ${lit(b2)}::uuid, false, 'grant')`,
  )
  const viaButton = await mayAct(db as never, {
    projectId: p,
    tool: 'notebook.write',
    fingerprint: fp,
    job: j2,
  })
  check(
    'a No given by the approve/decline button is seen by the boundary',
    viaButton.verdict === 'refuse' && viaButton.declined,
    viaButton.verdict,
  )

  // (c) an answered question whose job has not finished is backfilled from its sentence, once
  const j3 = await job(p, 'telegram:grant-live', 'office.pursue')
  await db
    .execute(
      `update public.jobs set state = 'running', started_at = now(), leased_until = now() + interval '5 minutes', lease_owner = 'authority' where job_id = ${lit(j3)}::uuid`,
    )
    .catch(() => undefined)
  const b3 = String(
    (
      await one(`insert into public.blockers (office_id, project_id, job_id, requested_action, why_needed, consequences_of_delay, approval_options, originating_agent, work_can_continue, state, resolved_at, resolution)
      values (app.operator_office(), ${lit(p)}::uuid, ${lit(j3)}::uuid, 'Live proof', 'authority proof', 'Nothing happens until somebody answers this question.', array['Yes, do it','No, leave it'], 'chief-of-staff', true, 'resolved', now(), 'Yes, do it — answered by grant') returning blocker_id::text as id`)
    ).id,
  )
  const sql = readFileSync(
    'migrations/0611_authorization_is_asked_once_and_a_no_is_remembered.sql',
    'utf8',
  )
  await db.execute(/-- BACKFILL-BEGIN([\s\S]*?)-- BACKFILL-END/.exec(sql)?.[1] ?? 'select 1')
  const filled = String(
    (
      await one(
        `select answered_option as o from public.blockers where blocker_id = ${lit(b3)}::uuid`,
      )
    ).o,
  )
  check(
    'a question answered before the deploy, on a job still live, gets its answer as a column',
    filled === 'Yes, do it',
    filled,
  )

  // (d) a worker that ships BEFORE the migration fails loudly; it does not silently fall back
  await db.execute(
    `alter table public.blockers drop column action_fingerprint, drop column decline_option`,
  )
  await db.execute(
    `drop function app.authorize_effect(uuid, uuid, text, uuid, text, text, text, uuid, text, text)`,
  )
  const boundary = await mayAct(db as never, {
    projectId: p,
    tool: 'notebook.write',
    fingerprint: fp,
    job: j2,
  }).then(
    (d) => `answered ${d.verdict}`,
    (e: Error) => `threw: ${e.message.slice(0, 40)}`,
  )
  check(
    'without app.authorize_effect the boundary throws (no quiet fall back to a policy that cannot read an answer)',
    boundary.startsWith('threw'),
    boundary,
  )
  const writer = await raiseBlocker(
    db as never,
    {
      jobId: j2,
      projectId: p,
      requestedAction: 'Loud proof',
      whyNeeded: 'authority proof',
      consequencesOfDelay: 'Nothing happens until somebody answers this question.',
      approvalOptions: OPTS,
      originatingAgent: 'chief-of-staff',
      workCanContinue: true,
      actionFingerprint: fp,
      declineOption: 'No, leave it',
    } as never,
  ).then(
    () => 'wrote it',
    (e: Error) => `threw: ${e.message.slice(0, 40)}`,
  )
  check(
    'and the question writer throws rather than writing a question nothing can read',
    writer.startsWith('threw'),
    writer,
  )
}

const failed = results.filter((r) => !r.ok).length
console.log(`\n${String(results.length - failed)}/${String(results.length)} passed`)
await db.end()
process.exitCode = failed === 0 ? 0 : 1
