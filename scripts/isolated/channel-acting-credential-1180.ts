/**
 * Migration 1180: a channel row in Settings > Messaging is judged by the credential its messages ride on.
 *
 *   npx tsx scripts/isolated/channel-acting-credential-1180.ts <replica-db>
 *
 * On a disposable clone, Slack's health rows for the operator's office are set as production had them on 10 December 2026
 * (bot token ok, configuration token dead and `purpose = 'maintains'`), and app.hq_studio_settings is read:
 *
 *   - the Messaging row for Slack reads ok, with the bot token's detail, not "token_expired";
 *   - CONTROL: with the bot token dead, the row reads degraded (an acting credential that is down is never hidden);
 *   - with ONLY a dead maintaining credential, the row still reads degraded (ORDER BY, not WHERE: nothing is made healthy by
 *     being reclassified);
 *   - the Services list (connections) still shows Slack's worst credential, the dead configuration token (#363);
 *   - Telegram's row is unchanged.
 *
 * Red on a clone without 1180 (the Slack row reads degraded on the dead configuration token).
 */
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'x1180')
let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail = '') => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === '' ? '' : ` - ${detail}`}`)
}
const one = async (sql: string) =>
  ((await db.execute(sql)).rows[0] ?? {}) as Record<string, unknown>

const OP = String((await one('select app.operator_office()::text o')).o)
const row = (credential: string, state: string, detail: string, purpose: string) =>
  `insert into public.connection_health (office_id, service, credential, state, detail, owner, purpose)
   values ('${OP}'::uuid, 'Slack', '${credential}', '${state}', '${detail}', 'proof 1180', '${purpose}')`
const setRows = async (rows: string[]) => {
  await db.execute(
    `delete from public.connection_health where service = 'Slack' and office_id = any (app.office_scope('${OP}'::uuid))`,
  )
  for (const r of rows) await db.execute(r)
}
const slack = async () =>
  (await one(
    `select c ->> 'state' as state, c ->> 'detail' as detail
       from jsonb_array_elements(app.hq_studio_settings('${OP}'::uuid) -> 'channels') c where c ->> 'key' = 'slack'`,
  )) as { state?: string; detail?: string }

const telegramBefore = await one(
  `select c ->> 'state' as s, c ->> 'detail' as d
     from jsonb_array_elements(app.hq_studio_settings('${OP}'::uuid) -> 'channels') c where c ->> 'key' = 'telegram'`,
)

// As production had it after the reconnect.
await setRows([
  row('bot token', 'ok', 'reconnected through Slack consent screen', 'acts'),
  row('config token (12h)', 'dead', 'token_expired', 'maintains'),
])
{
  const s = await slack()
  check(
    'Slack reads ok on a live bot token beside a dead configuration token',
    s.state === 'ok',
    JSON.stringify(s),
  )
  check(
    'and says the bot token, not "token_expired"',
    !/token_expired/.test(String(s.detail)),
    String(s.detail),
  )
  // The health surface (#363) keeps every credential, the dead one included.
  const health = await one(`select app.hq_connections('${OP}'::uuid)::text as c`)
  const text = String(health.c ?? '')
  const at = text.indexOf('config token (12h)')
  check(
    'the health list still shows the dead configuration token',
    at >= 0 && /"dead"|token_expired/.test(text.slice(Math.max(0, at - 300), at + 300)),
    at < 0 ? 'not listed' : 'listed',
  )
}

// CONTROL: the acting credential is down.
await setRows([
  row('bot token', 'dead', 'invalid_auth', 'acts'),
  row('config token (12h)', 'ok', 'valid', 'maintains'),
])
{
  const s = await slack()
  check(
    'a dead bot token is never hidden by a healthy maintaining one',
    s.state === 'degraded',
    JSON.stringify(s),
  )
}

// Only a maintaining credential, dead: still shown, never healthy.
await setRows([row('config token (12h)', 'dead', 'token_expired', 'maintains')])
{
  const s = await slack()
  check(
    'a service with only a dead maintaining credential still reads degraded',
    s.state === 'degraded',
    JSON.stringify(s),
  )
}

const telegramAfter = await one(
  `select c ->> 'state' as s, c ->> 'detail' as d
     from jsonb_array_elements(app.hq_studio_settings('${OP}'::uuid) -> 'channels') c where c ->> 'key' = 'telegram'`,
)
check(
  "Telegram's row is unchanged",
  JSON.stringify(telegramBefore) === JSON.stringify(telegramAfter),
  JSON.stringify(telegramAfter),
)

console.log(`\n${String(passed)}/${String(passed + failed)} passed`)
process.exit(failed === 0 ? 0 : 1)
