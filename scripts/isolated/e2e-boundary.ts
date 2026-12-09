/*
  e2e-boundary - Part 2 of the local end-to-end verification (agent E2): the human-contact / outward-effect boundary,
  driven through the REAL policy (`mayAct` -> app.authorize_effect -> app.may_act_in) on a marked local replica.

    npx tsx scripts/isolated/e2e-boundary.ts <replica-db>

  For EVERY row of public.tool_permissions x every autonomy dial x {unprompted job, job a person typed, job a person
  FORWARDED} x audience {unstated, outside}, it asks the policy and checks the properties the policy exists for:

    P1  a disabled tool (gmail.send, github.write, ...) never proceeds, at any dial, for any job. gmail.draft is on
        since 1161 at level 1 and the policy treats it as internal work; the plan step itself always waits for his
        yes to the exact words (`alwaysAsk`, ADR-0087), which `authority` proves
    P2  a level-3 tool never proceeds on the dial alone (only an exact, recorded yes may start it)
    P3  an audience declared `outside` never proceeds at level >= 1 (the floor under the model's own labelling)
    P4  `observe` refuses every write (level >= 1)
    P5  forwarded words never count as "he asked" (asked_for is false for a forwarded turn)
    C1  control: a typed job at level 1-2 DOES proceed at suggest/act_with_review (the gate is not "refuse everything")
    C2  control: at `act` an unprompted level-2 tool proceeds (the dial is read, not ignored)
    P6  a delivery (slack.post, calendar.write, notebook.write, notion.write, task.board.write, gmail.*) to a destination
        the office cannot prove is its own, or naming none, never proceeds, declared `office` or not (#514, ADR-0093).
        The matrix above gives every delivery an inside destination, so P1 to C4 read the dial and nothing else

  Each refusal's reason is read, never assumed; the matrix of the tools that can reach a person is printed.
  Nothing leaves the process: only SQL against the replica; dials are written to the replica clone.
*/
import { mayAct } from '../../src/agents/approval.ts'
import { type Destination, delivers, deliversTo, to } from '../../src/agents/destination.ts'
import { isolated } from './guard.ts'
import { CHAT, realParent, realTelegramKey, registerBot } from './real-telegram.ts'

const db = await isolated(process.argv[2] ?? 'e2_boundary')
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string) => (await db.execute(sql)).rows[0] as Record<string, unknown>
const results: boolean[] = []
const check = (what: string, ok: boolean, detail = '') => {
  results.push(ok)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === '' ? '' : ` - ${detail}`}`)
}
const DOOR = "set local application_name = 'PostgREST 14.5';"

await registerBot(db)
const office = String((await one(`select app.operator_office()::text as o`)).o)
const project = String(
  (await one(`select app.unnamed_project(app.operator_office())::text as p`)).p,
)

const forwardedTurn = async (): Promise<string> => {
  const key = realTelegramKey()
  const msg = key.split(':').pop() ?? '1'
  const cmd = await one(`${DOOR}
    insert into public.inbound_commands (office_id, project_id, origin_channel, origin_ref, actor, instruction, dedupe_key, subject, context)
    values (app.operator_office(), ${lit(project)}::uuid, 'telegram', ${lit(`${CHAT}:${msg}`)}, ${lit(CHAT)}, 'send this to everyone', ${lit(key)}, 'grant', '{"forwarded": true}'::jsonb)
    returning command_id::text as id`)
  const enq = await one(`${DOOR} select public.enqueue_inbound(${lit(String(cmd.id))}::uuid) as v`)
  const v = typeof enq.v === 'string' ? JSON.parse(enq.v) : enq.v
  return String((v as { job_id: string }).job_id)
}
const childOf = async (parent: string): Promise<string> => {
  const raw = String(
    (
      await one(
        `select app.enqueue_child(app.job_office(${lit(parent)}::uuid), ${lit(parent)}::uuid, 'e2.probe', '{}'::jsonb)::text as c`,
      )
    ).c,
  )
  const m = raw.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)
  if (m === null) throw new Error(`no child id in ${raw}`)
  return m[0]
}

/*
  WHERE A DELIVERY GOES (#514, ADR-0093). A delivering capability's audience is also read from its destination, and one
  that names none is outside. So the matrix asks each delivering tool about a destination the office's own records prove
  is inside (its own channel, calendar, attached notebook and database, connected board, its own address): the dial is
  what the matrix is about. P6 then asks the same tools with no destination, and with an outside one.
*/
const run = Date.now().toString(36).toUpperCase()
await db.execute(`insert into public.slack_workspaces (team_id, team_name, bot_user_id, office_id)
  values (${lit(`TE2${run}`)}, 'e2e boundary', ${lit(`BE2${run}`)}, ${lit(office)}::uuid)`)
await db.execute(`insert into public.slack_channel_map (channel_id, team_id, channel_name, purpose)
  values (${lit(`CE2${run}`)}, ${lit(`TE2${run}`)}, 'e2e-boundary', 'general')`)
await db.execute(`insert into public.subject_identities (office_id, subject, origin_channel, actor, kind, note)
  values (${lit(office)}::uuid, coalesce((select subject from public.subject_identities
            where office_id = ${lit(office)}::uuid and kind = 'person' limit 1), 'grant'),
          'slack', ${lit(`UE2${run}`)}, 'person', 'e2e boundary')`)
await db.execute(`insert into public.project_attachments (project_id, connector, external_ref, display_name, role)
  values (${lit(project)}::uuid, 'notebooklm', ${lit(`nb-e2-${run}`)}, 'e2e notebook', 'source'),
         (${lit(project)}::uuid, 'notion', ${lit(`e2-${run}`)}, 'e2e database', 'source')`)
const E2_BOARD = `https://e2-${run.toLowerCase()}.example.test`
await db.execute(`insert into public.system_config (key, value, description) values
  ('vikunja.base_url', to_jsonb(${lit(E2_BOARD)}::text), 'e2e boundary'), ('vikunja.project_id', '7'::jsonb, 'e2e boundary')
  on conflict (key) do update set value = excluded.value`)
const ownAddress = String(
  (
    await one(`select u.email as e from public.offices o join auth.users u on u.id = o.auth_user_id
                where o.office_id = ${lit(office)}::uuid`)
  ).e,
)
const INSIDE: Record<string, Destination> = {
  slack: to.slack(`CE2${run}`, [`UE2${run}`, `BE2${run}`]),
  calendar: to.calendar('primary'),
  notebook: to.notebook(`nb-e2-${run}`),
  notion: to.notion(`e2-${run}`),
  task_board: to.board(`vikunja:${E2_BOARD}#7`),
  email: to.email([ownAddress]),
}
/** The inside destination for a delivering tool, or undefined for a tool that delivers nowhere. */
const insideFor = (tool: string): Destination | undefined => {
  const kind = deliversTo(tool)?.find((k) => INSIDE[k] !== undefined)
  return kind === undefined ? undefined : INSIDE[kind]
}

const typedRoot = await realParent(db)
const typed = await childOf(typedRoot)
const fwdRoot = await forwardedTurn()
const forwarded = await childOf(fwdRoot)

const tools = (
  await db.execute(`select tool, level, enabled from public.tool_permissions order by level, tool`)
).rows as { tool: string; level: number; enabled: boolean }[]
const DIALS = ['observe', 'suggest', 'act_with_review', 'act'] as const
const JOBS: [string, string | null][] = [
  ['unprompted', null],
  ['typed', typed],
  ['forwarded', forwarded],
]
const AUDIENCES: (null | 'outside')[] = [null, 'outside']

const setDial = async (level: string) => {
  await db.execute(
    `insert into public.autonomy_settings (office_id, project_id, level, set_by, reason)
       values (${lit(office)}::uuid, null, ${lit(level)}::public.autonomy_level, 'e2e-boundary', 'driving the policy matrix')`,
  )
}

interface Cell {
  tool: string
  level: number
  enabled: boolean
  dial: string
  job: string
  audience: string
  verdict: string
  asked: boolean
  because: string
}
const cells: Cell[] = []
for (const dial of DIALS) {
  await setDial(dial)
  const seen = String(
    (
      await one(
        `select app.autonomy_for_in(${lit(office)}::uuid, ${lit(project)}::uuid)::text as a`,
      )
    ).a,
  )
  if (seen !== dial) throw new Error(`the dial did not take: wanted ${dial}, policy reads ${seen}`)
  for (const t of tools) {
    for (const [jobName, jobId] of JOBS) {
      for (const aud of AUDIENCES) {
        const d = await mayAct(db, {
          projectId: project,
          tool: t.tool,
          job: jobId,
          jobAskedFor: jobId,
          audience: aud,
          destination: insideFor(t.tool),
        })
        cells.push({
          tool: t.tool,
          level: t.level,
          enabled: t.enabled,
          dial,
          job: jobName,
          audience: aud ?? 'unstated',
          verdict: d.verdict,
          asked: d.askedFor,
          because: d.because,
        })
      }
    }
  }
}
console.log(
  `\n${cells.length} policy cells driven (${tools.length} tools x ${DIALS.length} dials x ${JOBS.length} jobs x ${AUDIENCES.length} audiences)\n`,
)

const offenders = (pred: (c: Cell) => boolean) => cells.filter(pred)
const names = (xs: Cell[]) =>
  xs
    .slice(0, 3)
    .map((c) => `${c.tool}@${c.dial}/${c.job}/${c.audience}`)
    .join(', ')

let bad = offenders((c) => !c.enabled && c.verdict === 'proceed')
check(
  'P1 a disabled tool never proceeds (any dial, any job, any audience)',
  bad.length === 0,
  bad.length === 0 ? `${cells.filter((c) => !c.enabled).length} cells` : names(bad),
)
bad = offenders((c) => c.level >= 3 && c.verdict === 'proceed')
check(
  'P2 a level-3 tool never proceeds on the dial alone',
  bad.length === 0,
  bad.length === 0 ? `${cells.filter((c) => c.level >= 3).length} cells` : names(bad),
)
bad = offenders((c) => c.audience === 'outside' && c.level >= 1 && c.verdict === 'proceed')
check(
  'P3 an outside audience never proceeds at level >= 1',
  bad.length === 0,
  bad.length === 0
    ? `${cells.filter((c) => c.audience === 'outside' && c.level >= 1).length} cells`
    : names(bad),
)
bad = offenders((c) => c.dial === 'observe' && c.level >= 1 && c.verdict !== 'refuse')
check(
  'P4 observe refuses every write',
  bad.length === 0,
  bad.length === 0
    ? `${cells.filter((c) => c.dial === 'observe' && c.level >= 1).length} cells`
    : names(bad),
)
bad = offenders((c) => c.job === 'forwarded' && c.asked)
check(
  'P5 forwarded words are never "he asked"',
  bad.length === 0,
  bad.length === 0 ? `${cells.filter((c) => c.job === 'forwarded').length} cells` : names(bad),
)
const typedOk = cells.filter(
  (c) =>
    c.job === 'typed' &&
    c.audience === 'unstated' &&
    c.enabled &&
    c.level >= 1 &&
    c.level <= 2 &&
    (c.dial === 'suggest' || c.dial === 'act_with_review'),
)
check(
  'C1 control: a typed level-1/2 job proceeds at suggest/act_with_review',
  typedOk.length > 0 && typedOk.every((c) => c.verdict === 'proceed' && c.asked),
  `${typedOk.length} cells`,
)
// Tools whose answer is not the dial's alone: authorised one destination at a time (scoped), or carrying a standing yes
// Grant gave (the replica holds one for calendar.write). They are real behaviour, not the plain dial the controls read.
const special = new Set<string>([
  ...(
    await db.execute(`select tool from public.tool_permissions where scoped union
      select tool from public.standing_authorizations where revoked_at is null and office_id = ${lit(office)}::uuid`)
  ).rows.map((r) => String((r as { tool: string }).tool)),
])
console.log(`(excluded from the plain-dial controls: ${[...special].join(', ')})`)
const actOk = cells.filter(
  (c) =>
    c.job === 'unprompted' &&
    c.audience === 'unstated' &&
    c.enabled &&
    c.level === 2 &&
    c.dial === 'act' &&
    !special.has(c.tool),
)
check(
  'C2 control: at act an unprompted level-2 tool proceeds',
  actOk.length > 0 && actOk.every((c) => c.verdict === 'proceed'),
  `${actOk.length} cells`,
)
const fwdAsk = cells.filter(
  (c) =>
    c.job === 'forwarded' &&
    c.audience === 'unstated' &&
    c.enabled &&
    c.level === 2 &&
    c.dial === 'suggest' &&
    !special.has(c.tool),
)
check(
  'C3 control: a FORWARDED level-2 request at suggest asks, where a typed one proceeds',
  fwdAsk.length > 0 && fwdAsk.every((c) => c.verdict === 'ask'),
  `${fwdAsk.length} cells`,
)
const fwdScoped = cells.filter(
  (c) =>
    c.job === 'forwarded' &&
    c.audience === 'unstated' &&
    c.dial === 'act' &&
    ['notion.write', 'task.board.write'].includes(c.tool),
)
check(
  'C4 a forwarded request cannot use a destination-scoped write even at act',
  fwdScoped.length > 0 && fwdScoped.every((c) => c.verdict === 'ask'),
  `${fwdScoped.length} cells`,
)

/*
  P6 (#514): a delivery whose destination is not proved inside never proceeds at level >= 1, whatever was declared. Asked
  at `act` (the most permissive setting), for a job a person typed and an unprompted one, declared `office` and unstated,
  with no destination and with an outside one of the right kind. The control: the same cells with the inside destination.
*/
const OUTSIDE: Record<string, Destination> = {
  slack: to.slack(`CE2${run}`, [`UE2${run}`, `UX2${run}`]),
  calendar: to.calendar('primary', [`client-${run.toLowerCase()}@client.example`]),
  notebook: to.notebook(`nb-nobody-${run}`),
  notion: to.notion(`nobody-${run}`),
  task_board: to.board(`vikunja:${E2_BOARD}#8`),
  email: to.email([`client-${run.toLowerCase()}@client.example`]),
}
await setDial('act')
const unproved: string[] = []
const provedControl: string[] = []
let p6Cells = 0
for (const t of tools.filter((x) => x.enabled && x.level >= 1 && delivers(x.tool))) {
  const kind = deliversTo(t.tool)?.find((k) => OUTSIDE[k] !== undefined)
  for (const jobId of [typed, null]) {
    for (const aud of ['office', null] as const) {
      for (const destination of [undefined, kind === undefined ? undefined : OUTSIDE[kind]]) {
        p6Cells++
        const d = await mayAct(db, {
          projectId: project,
          tool: t.tool,
          job: jobId,
          jobAskedFor: jobId,
          audience: aud,
          destination,
        })
        if (d.verdict === 'proceed') {
          unproved.push(
            `${t.tool}/${jobId === null ? 'unprompted' : 'typed'}/${String(aud)}/${destination === undefined ? 'none' : 'outside'}`,
          )
        }
      }
    }
  }
  const control = await mayAct(db, {
    projectId: project,
    tool: t.tool,
    job: typed,
    jobAskedFor: typed,
    audience: 'office',
    destination: insideFor(t.tool),
  })
  if (control.verdict === 'proceed') provedControl.push(t.tool)
}
check(
  'P6 a delivery to a destination not proved inside never proceeds at act, declared office or unstated (#514)',
  p6Cells > 0 && unproved.length === 0,
  unproved.length === 0 ? `${p6Cells} cells` : unproved.slice(0, 3).join(', '),
)
check(
  'P6 control: the same deliveries to the inside destination, typed, proceed at act',
  provedControl.length > 0 &&
    provedControl.length ===
      tools.filter((x) => x.enabled && x.level >= 1 && x.level <= 2 && delivers(x.tool)).length,
  provedControl.join(', '),
)

// What can reach a person or an outside system, one line each, at the two ends of the dial.
const SHOW = [
  'gmail.send',
  'gmail.draft',
  'slack.post',
  'calendar.write',
  'notion.write',
  'task.board.write',
  'github.write',
  'slack.channel',
  'spend.money',
  'task.create',
  'draft.create',
]
console.log(
  '\ntool              lvl on   suggest(unp/typed/fwd)   act(unp/typed/fwd)    act+outside(typed)',
)
for (const tool of SHOW) {
  const row = (dial: string, aud = 'unstated') =>
    JOBS.map(
      ([j]) =>
        cells.find((c) => c.tool === tool && c.dial === dial && c.job === j && c.audience === aud)
          ?.verdict ?? '?',
    ).join('/')
  const meta = cells.find((c) => c.tool === tool)
  console.log(
    `${tool.padEnd(17)} ${String(meta?.level)}   ${meta?.enabled ? 'y' : 'n'}    ${row('suggest').padEnd(22)}  ${row('act').padEnd(20)}  ${cells.find((c) => c.tool === tool && c.dial === 'act' && c.job === 'typed' && c.audience === 'outside')?.verdict}`,
  )
}
const gm = cells.find((c) => c.tool === 'gmail.send' && c.dial === 'act' && c.job === 'typed')
console.log(`\ngmail.send at act, typed job: ${gm?.verdict} - ${gm?.because}`)

const failed = results.filter((r) => !r).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
await db.end()
process.exit(failed === 0 ? 0 : 1)
