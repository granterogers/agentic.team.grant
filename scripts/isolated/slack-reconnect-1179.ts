/**
 * Migration 1179: the office owner reconnects the deployment's own Slack app through Slack's consent screen ("Add to
 * Slack"), and the signing secret has a box of its own.
 *
 *   npx tsx scripts/isolated/slack-reconnect-1179.ts <replica-db>
 *
 * Drives the REAL `slack-oauth` callback (edge emulator, the deployed files) with Slack's OAuth endpoint answered by a
 * transport double, against a disposable replica clone:
 *
 *   - a state minted by app.slack_reconnect_begin for the operator's office, redeemed with the app's own workspace, puts
 *     the new bot token in the vault as slack.bot_token, re-enables the credentials row and says the bot token is ok;
 *   - the token is in no redirect; a replay, a forged state, an expired state and a different workspace change nothing;
 *   - a state minted for a person's office still goes to 0891's install path, unchanged (it installs THEIR workspace);
 *   - begin refuses a person's office, someone who is not the office's person, and a missing Client ID;
 *   - app.hq_set_slack_signing_secret stores 32 hex characters (cleaned of invisible characters) and refuses empty,
 *     a token, the wrong length and non-hex, each with its own reason; only the service role may call the doors.
 *
 * Red on a clone without 1179 (slack_reconnect_begin does not exist). Nothing leaves the machine.
 */
import { startEdge } from './edge-emulator.ts'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'x1179')
const run = Date.now().toString(36)
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string) =>
  ((await db.execute(sql)).rows[0] ?? {}) as Record<string, unknown>
let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail = '') => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === '' ? '' : ` - ${detail}`}`)
}

const suffix = run
  .toUpperCase()
  .replace(/[^A-Z0-9]/g, 'X')
  .padEnd(8, 'X')
  .slice(0, 8)
const OP = String((await one('select app.operator_office()::text o')).o)
const OWNER = String((await one(`select app.office_actor(${lit(OP)}::uuid) a`)).a ?? '')
const TEAM_OP = `T7${suffix}`
const TEAM_OTHER = `T8${suffix}`
const APP = `A7${suffix}`
const USER = `U7${suffix}`
const BOTU = `U9${suffix}`
// Made-up values, assembled so check:secrets stays clean. secret-scan:allow-shape
const TOKEN_NEW = `${'xo'}xb-1111111111-${suffix.toLowerCase()}isolatednew`
const TOKEN_OTHER = `${'xo'}xb-2222222222-${suffix.toLowerCase()}isolatedother`

// The operator's app row as the replica has it, or one made for the proof.
const heldCred = await one(
  `select slack_app_id, team_id from public.slack_app_credentials where office_id = ${lit(OP)}::uuid limit 1`,
)
const madeCred = heldCred.slack_app_id === undefined
if (madeCred) {
  await db.execute(
    `insert into public.slack_app_credentials (office_id, slack_app_id, team_id, app_name, enabled, disabled_reason)
     values (${lit(OP)}::uuid, ${lit(APP)}, ${lit(TEAM_OP)}, 'proof 1179', false, 'revoked at Slack')`,
  )
} else {
  await db.execute(
    `update public.slack_app_credentials set slack_app_id = ${lit(APP)}, team_id = ${lit(TEAM_OP)}, enabled = false,
            disabled_reason = 'revoked at Slack' where office_id = ${lit(OP)}::uuid`,
  )
}
await db.execute(
  `insert into public.slack_workspaces (team_id, team_name, bot_user_id, app_id, office_id)
   values (${lit(TEAM_OP)}, 'Proof workspace', 'U0OLDBOTXX', ${lit(APP)}, ${lit(OP)}::uuid) on conflict (team_id) do nothing`,
)
await db.execute(`insert into public.system_config (key, value, description)
  values ('slack.client_id', to_jsonb('1111.2222'::text), 'isolated') on conflict (key) do update set value = excluded.value`)

// ---- the Slack transport double ---------------------------------------------------------------------------------------
let slackAnswer: Record<string, unknown> = {}
const reply = (team: string, token: string, app = APP) => ({
  ok: true,
  access_token: token,
  bot_user_id: BOTU,
  app_id: app,
  team: { id: team, name: `Workspace ${team}` },
  authed_user: { id: USER },
})
const edge = await startEdge({
  db,
  edgeFile: 'supabase/functions/slack-oauth/index.ts',
  beside: [['src/slack/oauth.ts', 'oauth.ts']],
  env: {
    SLACK_CLIENT_SECRET: `isolated-client-secret-${run}`,
    SUPABASE_SERVICE_ROLE_KEY: 'isolated-service-key',
    HQ_SITE_URL: 'https://site.invalid',
  },
})
const emulatorFetch = globalThis.fetch
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input)
  if (url.startsWith('https://slack.com/api/')) return Response.json(slackAnswer)
  return emulatorFetch(input, init)
}) as typeof fetch

const begin = async (office: string, by = OWNER) =>
  (await one(`select public.slack_reconnect_begin(${lit(office)}::uuid, ${lit(by)}) r`))
    .r as Record<string, unknown>
const callback = async (state: string): Promise<string> => {
  const res = await edge.call(
    new Request(
      `http://replica.invalid/functions/v1/slack-oauth?code=isolatedcode123&state=${state}`,
    ),
  )
  return res.headers.get('location') ?? `http ${String(res.status)}`
}
const word = (loc: string): string => /slack=(\w+)/.exec(loc)?.[1] ?? loc
const vaultToken = async () =>
  String(
    (
      await one(
        `select decrypted_secret v from vault.decrypted_secrets where name = 'slack.bot_token'`,
      )
    ).v ?? '',
  )
const cred = async () =>
  await one(
    `select enabled, disabled_reason, bot_token_ref is not null as has_ref from public.slack_app_credentials
      where office_id = ${lit(OP)}::uuid limit 1`,
  )

check('the operator office has its person', OWNER !== '', OWNER === '' ? 'no office_actor' : '')

// ---- the good reconnect ------------------------------------------------------------------------------------------------
{
  const b = await begin(OP)
  check(
    'begin mints a 36-character state for the operator and hands back the Client ID',
    b.ok === true && /^[0-9a-f]{36}$/.test(String(b.state)) && b.client_id === '1111.2222',
    JSON.stringify({ ok: b.ok, client_id: b.client_id }),
  )
  slackAnswer = reply(TEAM_OP, TOKEN_NEW)
  const loc = await callback(String(b.state))
  check('Slack sends the owner back connected', word(loc) === 'connected', loc)
  check('the token is in no redirect', !loc.includes(TOKEN_NEW), '')
  check('the vault holds the new bot token', (await vaultToken()) === TOKEN_NEW, '')
  const c = await cred()
  check(
    'the credentials row is re-enabled and points at it',
    c.enabled === true && c.disabled_reason === null && c.has_ref === true,
    JSON.stringify(c),
  )
  const ws = await one(
    `select bot_user_id from public.slack_workspaces where team_id = ${lit(TEAM_OP)}`,
  )
  check('the workspace learns the bot user', ws.bot_user_id === BOTU, String(ws.bot_user_id))
  slackAnswer = reply(TEAM_OP, TOKEN_OTHER)
  check(
    'a replay of the same state changes nothing',
    word(await callback(String(b.state))) !== 'connected',
  )
  check('and the vault still holds the first token', (await vaultToken()) === TOKEN_NEW)
}

// ---- refusals ------------------------------------------------------------------------------------------------------------
{
  slackAnswer = reply(TEAM_OP, TOKEN_OTHER)
  check('a forged state changes nothing', word(await callback('a'.repeat(36))) !== 'connected')
  const b = await begin(OP)
  slackAnswer = reply(TEAM_OTHER, TOKEN_OTHER)
  check(
    'a different workspace is refused',
    word(await callback(String(b.state))) !== 'connected' && (await vaultToken()) === TOKEN_NEW,
  )
  const e = await begin(OP)
  await db.execute(
    `update public.channel_link_challenges
        set created_at = now() - interval '20 minutes', expires_at = now() - interval '10 minutes'
      where token_sha256 = encode(sha256(convert_to(${lit(String(e.state))}, 'utf8')), 'hex')`,
  )
  slackAnswer = reply(TEAM_OP, TOKEN_OTHER)
  check(
    'an expired state is refused',
    word(await callback(String(e.state))) !== 'connected' && (await vaultToken()) === TOKEN_NEW,
  )
  const w = await begin(OP)
  slackAnswer = reply(TEAM_OP, TOKEN_OTHER, 'A0SOMEOTHER')
  check(
    'a different app is refused',
    word(await callback(String(w.state))) !== 'connected' && (await vaultToken()) === TOKEN_NEW,
  )
}

// ---- begin's own refusals --------------------------------------------------------------------------------------------
const auth = String((await one('select gen_random_uuid()::text a')).a)
await db.execute(
  `insert into auth.users (id, email) values (${lit(auth)}, ${lit(`slack.r.${run}@example.invalid`)})`,
)
await db.execute(
  `insert into public.offices (auth_user_id, kind, name) values (${lit(auth)}, 'person', ${lit(`Reconnect ${run}`)})`,
)
const PERSON = String(
  (await one(`select office_id::text o from public.offices where auth_user_id = ${lit(auth)}`)).o,
)
// The person is a known member, so their own office's checks pass and the operator rule is what refuses.
await db.execute(
  `insert into public.office_members (email, note, owner_key)
   values (${lit(`slack.r.${run}@example.invalid`)}, 'isolated proof 1179', ${lit(`r1179${run}`)})`,
)
const PERSON_ACTOR = String((await one(`select app.office_actor(${lit(PERSON)}::uuid) a`)).a ?? '')
check('the person is known by their own key', PERSON_ACTOR === `r1179${run}`, PERSON_ACTOR)
{
  const r = await begin(PERSON, PERSON_ACTOR)
  check(
    "a person's own office may not reconnect the deployment's app",
    r.ok !== true && r.error === 'not_operator',
    String(r.error),
  )
  const s = await begin(OP, PERSON_ACTOR)
  check("someone who is not the office's person is refused", s.ok !== true, String(s.error))
  await db.execute(
    `update public.system_config set value = to_jsonb(''::text) where key = 'slack.client_id'`,
  )
  const t = await begin(OP)
  check('no Client ID, no link', t.ok !== true && t.error === 'not_enabled', String(t.error))
  await db.execute(
    `update public.system_config set value = to_jsonb('1111.2222'::text) where key = 'slack.client_id'`,
  )
}

// ---- a person's state still installs THEIR workspace (0891, unchanged) --------------------------------------------------
{
  const r = (await one(`select public.slack_link_begin(${lit(PERSON)}::uuid) r`)).r as Record<
    string,
    unknown
  >
  const TEAM_P = `T6${suffix}`
  slackAnswer = { ...reply(TEAM_P, TOKEN_OTHER, 'A0ISOLATED1'), authed_user: { id: `U6${suffix}` } }
  const loc = await callback(String(r.state))
  const ws = await one(
    `select office_id::text o from public.slack_workspaces where team_id = ${lit(TEAM_P)}`,
  )
  check(
    "a person's state still goes to the install path and connects THEIR office",
    word(loc) === 'connected' && ws.o === PERSON,
    `${loc} ${String(ws.o)}`,
  )
  check("and the deployment's bot token is untouched", (await vaultToken()) === TOKEN_NEW)
}

// ---- the signing secret alone --------------------------------------------------------------------------------------------
const sigSay = async (v: string, by = OWNER) =>
  (
    await one(
      `select public.hq_set_slack_signing_secret(${lit(OP)}::uuid, ${lit(v)}, ${lit(by)}) r`,
    )
  ).r as Record<string, unknown>
const heldSig = await one(
  `select decrypted_secret v from vault.decrypted_secrets where name = 'slack.signing_secret'`,
)
{
  // Not real: a fixed 32-character hex string with a zero-width space and a trailing newline around it.
  const r = await sigSay('​ ABCDEF0123456789abcdef0123456789\n')
  const v = await one(
    `select decrypted_secret v from vault.decrypted_secrets where name = 'slack.signing_secret'`,
  )
  check(
    'a signing secret is stored cleaned and lower-case',
    r.stored === true && v.v === 'abcdef0123456789abcdef0123456789',
    JSON.stringify(r),
  )
  const reasons = [
    [await sigSay(''), 'empty'],
    [await sigSay(TOKEN_NEW), 'token_given'],
    [await sigSay('abc123'), 'wrong_length'],
    [await sigSay('zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'), 'not_hex'],
  ] as const
  for (const [r, want] of reasons)
    check(`a bad signing secret says ${want}`, r.reason === want, JSON.stringify(r))
  const x = await sigSay('0123456789abcdef0123456789abcdef', PERSON_ACTOR)
  check(
    "only the office's person may set it",
    typeof x.error === 'string' && x.stored !== true,
    String(x.error),
  )
  const y = (
    await one(
      `select public.hq_set_slack_signing_secret(${lit(PERSON)}::uuid, '0123456789abcdef0123456789abcdef', ${lit(PERSON_ACTOR)}) r`,
    )
  ).r as Record<string, unknown>
  check(
    "a person's office may not set the deployment's signing secret",
    y.stored !== true,
    String(y.error),
  )
}

const may = await one(
  `select has_function_privilege('service_role', 'public.slack_reconnect_begin(uuid, text)', 'execute') as svc,
          has_function_privilege('anon', 'public.slack_reconnect_begin(uuid, text)', 'execute') as anon,
          has_function_privilege('authenticated', 'public.hq_set_slack_signing_secret(uuid, text, text)', 'execute') as auth,
          has_function_privilege('anon', 'public.slack_link_redeem(text, text, text, text, text, text, text)', 'execute') as redeem`,
)
check(
  'only the service role may call the doors',
  may.svc === true && may.anon === false && may.auth === false && may.redeem === false,
  JSON.stringify(may),
)
check(
  'nothing tried to leave the machine',
  edge.refusedUrls.length === 0,
  JSON.stringify(edge.refusedUrls),
)

// Put the replica back as it was.
if (typeof heldSig.v === 'string') {
  await db.execute(`select app.store_secret('slack.signing_secret', ${lit(heldSig.v)}, 'restored')`)
}
if (madeCred)
  await db.execute(`delete from public.slack_app_credentials where slack_app_id = ${lit(APP)}`)

console.log(`\n${String(passed)}/${String(passed + failed)} passed`)
process.exit(failed === 0 ? 0 : 1)
