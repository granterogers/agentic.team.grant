/**
 * Microsoft To Do: lists imported, one list per dashboard project, kept in step, per office (ADR-0103, 1190, 1191).
 *
 *   npx tsx scripts/isolated/mstodo-lists.ts <replica-db>
 *
 * REAL: the hq-api gateway (registering the app, starting a connection, refusals), the microsoft-oauth callback (state,
 * PKCE, the code exchange, storing the consent), the `tasks.sync` handler with its policy gate, `syncLists`, `syncOnce`,
 * and every database function behind them. STOOD IN: Microsoft itself, by the in-memory Graph of tests/tasks/fake-graph.ts
 * (one per office, so a token crossing offices would be refused by the wrong one), reached only through the emulator's
 * `elsewhere` hook and the provider's injected fetch. No network. Vikunja parity is driven through the same list engine.
 *
 * Each group carries its control: the counts that must NOT move are read before and after, and a refusal is read for
 * what it refused.
 */
import { createHash } from 'node:crypto'
import { tasksSyncHandler } from '../../src/handlers/tasks-sync.ts'
import { syncLists } from '../../src/tasks/lists.ts'
import { MicrosoftToDoProvider, RefreshingToken } from '../../src/tasks/microsoft.ts'
import { permitEverything, syncOnce } from '../../src/tasks/sync.ts'
import { VikunjaProvider } from '../../src/tasks/vikunja.ts'
import { FakeGraph } from '../../tests/tasks/fake-graph.ts'
import { FakeVikunja } from '../../tests/tasks/fake-vikunja.ts'
import { startEdge } from './edge-emulator.ts'
import {
  GRANT_EMAIL,
  HARNESS_EMAIL,
  json,
  lit,
  policyWorld,
  S_GRANT,
  S_HARNESS,
  TOKEN,
} from './policy-lib.ts'

const w = await policyWorld('mst_scratch')
const { db, one, rows, check, run } = w
const n = async (sql: string): Promise<number> => Number((await one(sql)).n ?? 0)

const O = String((await one(`select app.operator_office()::text as o`)).o)
const B = String((await one(`select app.test_office()::text as o`)).o)
const gA = new FakeGraph()
const gB = new FakeGraph()
gB.account = 'test@example.com'
const graphs = new Map<string, FakeGraph>()
let current: FakeGraph = gA
const isMicrosoft = (u: string) =>
  u.startsWith('https://login.microsoftonline.com/') || u.startsWith('https://graph.microsoft.com/')

// ---- 0. the app registration is the deployment's, set by its operator --------------------------------------------
const CLIENT = '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0'
const SECRET = `Q8~${'s'.repeat(37)}`
const byKey = await w.asKey('microsoft_app_set', { p_client_id: CLIENT, p_client_secret: SECRET })
const byTest = await w.asTest('microsoft_app_set', { p_client_id: CLIENT, p_client_secret: SECRET })
check(
  'the office key and a test member cannot register the Microsoft app',
  byKey.status === 403 && byTest.status === 403,
  `key http ${String(byKey.status)}, test http ${String(byTest.status)}`,
)
const idNotValue = await w.asPerson('microsoft_app_set', {
  p_client_id: CLIENT,
  p_client_secret: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
})
check(
  "the secret's ID pasted for its Value is refused by name, and nothing is stored",
  /secret's ID/.test(String(json(idNotValue.body.result).error)) &&
    (await n(
      `select count(*)::int as n from vault.secrets where name like 'microsoft.client%'`,
    )) === 0,
  String(json(idNotValue.body.result).error).slice(0, 80),
)
const before = json((await one(`select app.hq_microsoft_todo(${lit(O)}::uuid) as v`)).v)
const set = await w.asPerson('microsoft_app_set', { p_client_id: CLIENT, p_client_secret: SECRET })
const after = json((await one(`select app.hq_microsoft_todo(${lit(O)}::uuid) as v`)).v)
check(
  'the operator registers it; Settings goes from "not registered" to ready, and never shows the secret',
  json(set.body.result).ok === true &&
    before.app_ready === false &&
    after.app_ready === true &&
    after.connected === false &&
    !JSON.stringify(after).includes(SECRET),
  `before ${String(before.app_ready)}, after ${String(after.app_ready)}`,
)

// ---- 1. connecting: the gateway starts it, the callback finishes it ----------------------------------------------
const keyStart = await w.asKey('microsoft_todo_connect', {})
check(
  'a machine cannot start a connection',
  keyStart.status === 403,
  `http ${String(keyStart.status)}`,
)
const started = json((await w.asPerson('microsoft_todo_connect', {})).body.result)
const consent = new URL(String(started.url ?? 'https://invalid.invalid/'))
const stateA = consent.searchParams.get('state') ?? ''
check(
  'Connect answers Microsoft’s consent address: this app, S256 PKCE, the three scopes, the callback, a state',
  consent.host === 'login.microsoftonline.com' &&
    consent.searchParams.get('client_id') === CLIENT &&
    consent.searchParams.get('code_challenge_method') === 'S256' &&
    consent.searchParams.get('scope') === 'offline_access Tasks.ReadWrite User.Read' &&
    String(consent.searchParams.get('redirect_uri')).endsWith(
      '/functions/v1/microsoft-oauth/callback',
    ) &&
    stateA.length >= 32,
  consent
    .toString()
    .replace(/state=[^&]+/, 'state=…')
    .slice(0, 120),
)

// The callback, booted as the deploy ships it. Microsoft is the office's own fake, reached through `elsewhere` only.
const cb = await startEdge({
  db,
  edgeFile: 'supabase/functions/microsoft-oauth/index.ts',
  env: {
    HQ_API_TOKEN: TOKEN,
    SUPABASE_SERVICE_ROLE_KEY: 'isolated-service-key',
    SUPABASE_ANON_KEY: 'isolated-anon',
    SIGNIN_ALLOWED_ORIGIN: 'https://page.invalid',
  },
  authUsers: { [S_GRANT]: GRANT_EMAIL, [S_HARNESS]: HARNESS_EMAIL },
  elsewhere: (url, init) => (isMicrosoft(url) ? current.fetch(url, init) : undefined),
})
const callback = async (q: string) => {
  const r = await cb.call(
    new Request(`https://fn.invalid/functions/v1/microsoft-oauth/callback?${q}`),
  )
  return { status: r.status, where: r.headers.get('location') ?? '', text: await r.text() }
}
const tokenCalls = () => gA.tokenCalls.length + gB.tokenCalls.length

const forged = await callback(`code=anything&state=${'f'.repeat(48)}`)
check(
  'a callback with a state nobody minted changes nothing and never reaches Microsoft',
  /microsoft=refused/.test(forged.where + forged.text) ||
    /not started from Settings/.test(forged.text),
  `http ${String(forged.status)}`,
)
check('...no code was exchanged', tokenCalls() === 0, `${String(tokenCalls())} token call(s)`)

gA.code = { code: `code-${run}`, challenge: String(consent.searchParams.get('code_challenge')) }
const done = await callback(`code=code-${run}&state=${stateA}`)
check(
  'the real callback exchanges the code with the PKCE verifier and goes back to Team HQ connected',
  (done.status === 302 && done.where.includes('microsoft=connected')) ||
    /is connected/.test(done.text),
  `http ${String(done.status)} ${done.where.replace(/\?.*$/, '?…')}`,
)
check(
  'the verifier sent was the one the challenge was made from (the fake refuses any other)',
  gA.tokenCalls[0]?.grant === 'authorization_code' &&
    createHash('sha256').update(String(gA.tokenCalls[0]?.verifier)).digest('base64url') ===
      String(consent.searchParams.get('code_challenge')),
  String(gA.tokenCalls[0]?.grant),
)
const replay = await callback(`code=code-${run}&state=${stateA}`)
check(
  'the same callback replayed is refused and exchanges nothing',
  replay.where.includes('microsoft=refused') && gA.tokenCalls.length === 1,
  `http ${String(replay.status)}, ${String(gA.tokenCalls.length)} exchange(s)`,
)
const vaultA = String(
  (
    await one(
      `select decrypted_secret as s from vault.decrypted_secrets where name = app.microsoft_todo_vault_name(${lit(O)}::uuid)`,
    )
  ).s ?? '',
)
const card = json((await one(`select app.hq_microsoft_todo(${lit(O)}::uuid) as v`)).v)
check(
  "the refresh token is in the vault under THIS office's name, and Settings says connected as the account",
  vaultA === gA.refreshToken && card.connected === true && card.account === gA.account,
  `connected ${String(card.connected)} as ${String(card.account)}`,
)
const duty = await one(
  `select enabled, last_run_at is null as due from public.responsibilities where office_id = ${lit(O)}::uuid and job_kind = 'tasks.sync'`,
)
const standing = await rows(
  `select scope_ref from public.standing_authorizations where office_id = ${lit(O)}::uuid and tool = 'task.board.write' and revoked_at is null`,
)
check(
  "connecting switches the office's sync duty on, due now, and is the yes for THIS office's To Do only",
  duty.enabled === true &&
    duty.due === true &&
    standing.map((s) => s.scope_ref).join() === `microsoft:todo#${O}`,
  JSON.stringify(standing),
)

// ---- 2. the rounds ------------------------------------------------------------------------------------------------
// What Grant already has in To Do: a few lists of his own, one of them named exactly like a project.
const groceries = gA.addList(`Groceries ${run}`)
const reading = gA.addList(`Reading ${run}`)
const kitchenName = `Kitchen refit ${run}`
const kitchenList = gA.addList(kitchenName)
gA.addTask(groceries.id, `Milk ${run}`)
gA.addTask(reading.id, `Dune ${run}`, { importance: 'high' })
gA.addTask(gA.defaultList().id, `Call the bank ${run}`)
gA.addTask(kitchenList.id, `Measure the worktop ${run}`)

const project = async (office: string, slug: string, name: string): Promise<string> =>
  String(
    (
      await one(`with p as (insert into public.projects (office_id, slug, name) values (${lit(office)}::uuid, ${lit(slug)}, ${lit(name)})
                  returning project_id, slug),
                a as (insert into public.project_attachments (project_id, connector, external_ref, display_name, role)
                  select project_id, 'upload', slug, 'Uploads', 'source' from p)
                select project_id::text as id from p`)
    ).id,
  )
const kitchen = await project(O, `kitchen-${run}`, kitchenName)
const garden = await project(O, `garden-${run}`, `Garden ${run}`)
await one(
  `select app.hq_task_add(${lit(O)}::uuid, ${lit(`garden-${run}`)}, ${lit(`Plant the bulbs ${run}`)}) as r`,
)
await one(
  `select app.my_task_add(p_office => ${lit(O)}::uuid, p_title => ${lit(`Renew the passport ${run}`)}) as r`,
)

const handler = tasksSyncHandler(db, {
  microsoft: (config) => {
    const g = current
    return new MicrosoftToDoProvider({
      tokens: new RefreshingToken({ ...config, fetch: g.fetch }),
      fetch: g.fetch,
      sleep: async () => undefined,
    })
  },
})
const jobFor = async (office: string) =>
  w.jobOf(
    String(
      (
        await one(`insert into public.jobs (office_id, kind, requested_by, idempotency_key, correlation_id)
          values (${lit(office)}::uuid, 'tasks.sync', 'duty:task-sync', 'mst-' || gen_random_uuid(), gen_random_uuid())
          returning job_id::text as id`)
      ).id,
    ),
  )
const tick = async (office: string, g: FakeGraph) => {
  current = g
  graphs.set(office, g)
  return await handler.handle(await jobFor(office), db)
}

const liveProjects = async (office: string) =>
  await rows(`select project_id::text as id, name from public.projects
               where office_id = ${lit(office)}::uuid and status in ('active', 'paused') and not coalesce(is_fixture, false)`)
const links = async (office: string) =>
  await rows(`select list_link_id::text as id, external_list_id as ext, name, project_id::text as project, origin
                from public.task_list_links where office_id = ${lit(office)}::uuid and provider = 'microsoft' and gone_at is null`)
const taskHere = async (title: string) =>
  (await one(`select t.task_id::text as id, t.project_id::text as project, t.list_link_id::text as list, t.priority
               from public.tasks t where t.office_id = ${lit(O)}::uuid and t.title = ${lit(title)}`)) ??
  {}

const first = await tick(O, gA)
const L1 = await links(O)
const remoteLists = [...gA.lists.values()].filter((l) => l.wellknownListName !== 'flaggedEmails')
check(
  'every list in To Do is imported (N of N), and Outlook’s Flagged email is not one of them',
  L1.length === remoteLists.length &&
    remoteLists.every((r) => L1.some((l) => l.ext === r.id)) &&
    !L1.some((l) => l.name === 'Flagged email'),
  `${String(L1.length)} of ${String(remoteLists.length)} lists; round said: ${first.body.slice(0, 120)}`,
)
const live = await liveProjects(O)
const perProject = live.map((p) => ({
  p,
  mine: L1.filter((l) => l.project === p.id),
}))
check(
  'every live dashboard project has exactly one list, and To Do holds a list of that name',
  live.length >= 2 &&
    perProject.every(
      (x) =>
        x.mine.length === 1 &&
        gA.lists.get(String(x.mine[0]?.ext))?.displayName.startsWith(String(x.p.name)),
    ),
  `${String(live.length)} live project(s)`,
)
check(
  'a list already named like a project is ADOPTED by it, not made twice',
  L1.find((l) => l.project === kitchen)?.ext === kitchenList.id &&
    [...gA.lists.values()].filter((l) => l.displayName === kitchenName).length === 1,
  String(L1.find((l) => l.project === kitchen)?.origin),
)
check(
  'a project with no list gets one made, named after it',
  gA.listNamed(`Garden ${run}`) !== undefined &&
    L1.find((l) => l.project === garden)?.origin === 'made',
  String(gA.listNamed(`Garden ${run}`)?.id ?? 'none'),
)
const milk = await taskHere(`Milk ${run}`)
const dune = await taskHere(`Dune ${run}`)
const bank = await taskHere(`Call the bank ${run}`)
const worktop = await taskHere(`Measure the worktop ${run}`)
check(
  'a task in an unmapped list lives here under that list’s group, with no project',
  milk.list === L1.find((l) => l.ext === groceries.id)?.id &&
    milk.project === null &&
    dune.list === L1.find((l) => l.ext === reading.id)?.id,
  `milk list ${String(milk.list)}`,
)
check(
  'importance comes in: a starred task is important (20)',
  Number(dune.priority) === 20,
  String(dune.priority),
)
check(
  'a task in the default list is just a task (no group, no project)',
  bank.id !== undefined && bank.list === null && bank.project === null,
  String(bank.id),
)
check(
  "a task in a project's list belongs to that project",
  worktop.project === kitchen && worktop.list === null,
  String(worktop.project),
)
check(
  "a project's task is pushed into the project's list; a personal task into the default list",
  gA.byTitle(`Plant the bulbs ${run}`)[0]?.listId === gA.listNamed(`Garden ${run}`)?.id &&
    gA.byTitle(`Renew the passport ${run}`)[0]?.listId === gA.defaultList().id,
  `${String(gA.byTitle(`Plant the bulbs ${run}`).length)} bulbs, ${String(gA.byTitle(`Renew the passport ${run}`).length)} passport`,
)

// ---- 3. no duplicates on a re-run -----------------------------------------------------------------------------------
const snap = async () => ({
  lists: gA.lists.size,
  remote: gA.all().length,
  here: await n(`select count(*)::int as n from public.tasks where office_id = ${lit(O)}::uuid`),
  linksHere: (await links(O)).length,
  posts: gA.count('POST '),
})
const s1 = await snap()
await tick(O, gA)
await tick(O, gA)
const s2 = await snap()
check(
  'two more rounds with nothing changed make nothing: no list, no task, no row, no POST',
  JSON.stringify(s1) === JSON.stringify(s2),
  `${JSON.stringify(s1)} -> ${JSON.stringify(s2)}`,
)
check(
  'and nothing was ever deleted in To Do',
  gA.count('DELETE ') === 0,
  `${String(gA.count('DELETE '))} delete(s)`,
)

// ---- 4. rename and archive ------------------------------------------------------------------------------------------
const gardenList = String(gA.listNamed(`Garden ${run}`)?.id)
await one(
  `select app.hq_rename_project(${lit(O)}::uuid, ${lit(`garden-${run}`)}, ${lit(`Garden and shed ${run}`)}) as r`,
)
await tick(O, gA)
check(
  'renaming a project renames ITS list in To Do (the same list, not a new one)',
  gA.lists.get(gardenList)?.displayName === `Garden and shed ${run}` &&
    gA.listNamed(`Garden ${run}`) === undefined &&
    gA.lists.size === s2.lists,
  String(gA.lists.get(gardenList)?.displayName),
)
await one(
  `update public.projects set status = 'archived' where project_id = ${lit(kitchen)}::uuid returning 1 as x`,
)
await one(
  `update public.tasks set title = ${lit(`Measure the worktop twice ${run}`)} where task_id = ${lit(String(worktop.id))}::uuid returning 1 as x`,
)
const writesBefore = gA.count('PATCH ') + gA.count('POST ') + gA.count('DELETE ')
await tick(O, gA)
check(
  "an archived project's list is left alone in To Do, and its tasks stop travelling",
  gA.lists.get(kitchenList.id)?.displayName === kitchenName &&
    gA.byTitle(`Measure the worktop ${run}`).length === 1 &&
    gA.byTitle(`Measure the worktop twice ${run}`).length === 0 &&
    gA.count('PATCH ') + gA.count('POST ') + gA.count('DELETE ') === writesBefore,
  `${String(gA.count('PATCH ') + gA.count('POST ') + gA.count('DELETE ') - writesBefore)} write(s) this round`,
)
const glance = json((await one(`select public.task_lists_glance(${lit(O)}::uuid) as v`)).v)
const groups = (glance.lists ?? []) as Record<string, unknown>[]
check(
  'the to-do view’s glance shows every imported list, grouped, with its tasks',
  groups.length >= remoteLists.length &&
    groups.some(
      (g) =>
        g.name === `Groceries ${run}` &&
        ((g.tasks ?? []) as Record<string, unknown>[]).some((t) => t.title === `Milk ${run}`),
    ),
  `${String(groups.length)} group(s)`,
)
const rotated = String(
  (
    await one(
      `select decrypted_secret as s from vault.decrypted_secrets where name = app.microsoft_todo_vault_name(${lit(O)}::uuid)`,
    )
  ).s ?? '',
)
check(
  'a refresh token Microsoft rotated is stored for the office (the next round would otherwise be refused)',
  rotated === gA.refreshToken && rotated !== vaultA,
  'rotated and stored',
)

// ---- 5. office isolation ------------------------------------------------------------------------------------------
const bNothing = await tick(B, gB)
check(
  'an office that never connected is not synced with anyone’s To Do: no Graph call, no list row',
  gB.calls.length === 0 &&
    gB.tokenCalls.length === 0 &&
    (await n(
      `select count(*)::int as n from public.task_list_links where office_id = ${lit(B)}::uuid`,
    )) === 0,
  bNothing.body.slice(0, 60),
)
check(
  "and O's credential is not served to B's job",
  (await one(`select app.microsoft_todo_credentials(${lit((await jobFor(B)).jobId)}::uuid) as v`))
    .v === null,
  'null',
)
const startedB = json((await w.asTest('microsoft_todo_connect', {})).body.result)
const consentB = new URL(String(startedB.url ?? 'https://invalid.invalid/'))
gB.code = { code: `codeB-${run}`, challenge: String(consentB.searchParams.get('code_challenge')) }
current = gB
const doneB = await callback(`code=codeB-${run}&state=${consentB.searchParams.get('state') ?? ''}`)
gB.addList(`Office B list ${run}`)
gB.addTask(gB.defaultList().id, `B's own task ${run}`)
const aCalls = gA.calls.length
await tick(B, gB)
const LB = await rows(
  `select name from public.task_list_links where office_id = ${lit(B)}::uuid and provider = 'microsoft' and gone_at is null`,
)
check(
  "a second office connects ITS OWN To Do; its lists are its own, and O's To Do is not touched",
  (doneB.where.includes('microsoft=connected') || /is connected/.test(doneB.text)) &&
    LB.some((l) => l.name === `Office B list ${run}`) &&
    !LB.some((l) => String(l.name).includes(`Groceries ${run}`)) &&
    gA.calls.length === aCalls,
  `${String(LB.length)} list(s) for B`,
)
check(
  "neither office's glance shows the other's lists or tasks",
  !JSON.stringify(
    json((await one(`select public.task_lists_glance(${lit(B)}::uuid) as v`)).v),
  ).includes(`Groceries ${run}`) &&
    !JSON.stringify(
      json((await one(`select public.task_lists_glance(${lit(O)}::uuid) as v`)).v),
    ).includes(`Office B list ${run}`) &&
    (await n(
      `select count(*)::int as n from public.tasks where office_id = ${lit(O)}::uuid and title = ${lit(`B's own task ${run}`)}`,
    )) === 0,
  'separate',
)
check(
  "each office's token stays its own in the vault",
  String(
    (
      await one(
        `select decrypted_secret as s from vault.decrypted_secrets where name = app.microsoft_todo_vault_name(${lit(B)}::uuid)`,
      )
    ).s,
  ) === gB.refreshToken && gB.refreshToken !== gA.refreshToken,
  'two names, two tokens',
)

// ---- 6. Vikunja parity: its projects are its lists, through the same engine -----------------------------------------
const v = new FakeVikunja(7)
v.seedProject(`Errands ${run}`)
const vik = new VikunjaProvider({
  baseUrl: 'https://v.test',
  token: 'tk_x',
  projectId: 7,
  fetch: v.fetch,
})
const vr1 = await syncLists(db, vik, permitEverything, { office: O })
await syncOnce(db, vik, permitEverything, { office: O, lists: vr1.map })
const vProjects = v.projects.size
await syncOnce(db, vik, permitEverything, {
  office: O,
  lists: (await syncLists(db, vik, permitEverything, { office: O })).map,
})
const vLinks = await rows(
  `select name, project_id::text as project from public.task_list_links where office_id = ${lit(O)}::uuid and provider = 'vikunja' and gone_at is null`,
)
check(
  'Vikunja works the same way: its projects imported, a project of its own per live dashboard project, none twice',
  vLinks.some((l) => l.name === `Errands ${run}`) &&
    (await liveProjects(O)).every((p) => vLinks.filter((l) => l.project === p.id).length === 1) &&
    v.projects.size === vProjects,
  `${String(vLinks.length)} Vikunja list(s), ${String(v.projects.size)} project(s) there`,
)

// ---- 7. disconnecting ---------------------------------------------------------------------------------------------
const kept = await n(
  `select count(*)::int as n from public.tasks where office_id = ${lit(O)}::uuid`,
)
const forgot = json((await w.asPerson('microsoft_todo_disconnect', {})).body.result)
check(
  'disconnecting removes the consent and the list rows, keeps every task, and deletes nothing in To Do',
  forgot.ok === true &&
    (await n(
      `select count(*)::int as n from vault.secrets where name = app.microsoft_todo_vault_name(${lit(O)}::uuid)`,
    )) === 0 &&
    (await n(
      `select count(*)::int as n from public.task_list_links where office_id = ${lit(O)}::uuid and provider = 'microsoft'`,
    )) === 0 &&
    (await n(`select count(*)::int as n from public.tasks where office_id = ${lit(O)}::uuid`)) ===
      kept &&
    gA.count('DELETE ') === 0,
  JSON.stringify(forgot).slice(0, 120),
)
const callsAfter = gA.calls.length
await tick(O, gA)
check(
  '...and the next round does not reach Microsoft for that office',
  gA.calls.length === callsAfter,
  'quiet',
)
check(
  'B is still connected after O disconnected',
  json((await one(`select app.hq_microsoft_todo(${lit(B)}::uuid) as v`)).v).connected === true,
  'connected',
)

await w.finish()
