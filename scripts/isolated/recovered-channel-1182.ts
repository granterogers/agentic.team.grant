/**
 * Migration 1182: a channel whose later deliveries got through is carrying, not struggling.
 *
 *   npx tsx scripts/isolated/recovered-channel-1182.ts <replica-db>
 *
 * On a disposable clone, a real turn's job is given Slack deliveries as production had them on 10 December 2026, and
 * app.conversation_channels is read for the operator's office:
 *
 *   - one failure (invalid_auth) followed by sent deliveries: Slack is not degraded and does not say "refusing";
 *   - and still reports the failure: recent_failures 1, last_error invalid_auth ("1 could not be delivered today");
 *   - CONTROL: a failure after the last sent delivery reads degraded, "the provider is refusing messages";
 *   - a failure on another channel is not got past by a Slack delivery (Telegram's failure keeps Telegram degraded);
 *   - only failures: degraded.
 *
 * Red on a clone without 1182 (the recovered Slack reads degraded).
 */
import { isolated } from './guard.ts'
import { realParent } from './real-telegram.ts'

const db = await isolated(process.argv[2] ?? 'x1182')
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
const job = await realParent(db)
// Both channels connected, as production has them: the state then turns on the deliveries alone.
await db.execute(
  `delete from public.connection_health where service in ('Slack', 'Telegram') and office_id = '${OP}'::uuid`,
)
for (const service of ['Slack', 'Telegram']) {
  await db.execute(`insert into public.connection_health (office_id, service, credential, state, detail, owner, purpose)
    values ('${OP}'::uuid, '${service}', 'bot token', 'ok', 'proof 1182', 'proof 1182', 'acts')`)
}
let n = 0
const delivery = async (channel: string, state: 'sent' | 'failed', minutesAgo: number) => {
  n++
  await db.execute(`insert into public.deliveries
      (channel, dedupe_key, account_ref, target_ref, purpose, state, attempt, lease_expires_at, job_id, error_code,
       sent_at, message_ref, office_id, created_at, updated_at)
    values ('${channel}', 'p1182-${String(n)}-${String(Date.now())}', 'bot', '${channel === 'telegram' ? '123456' : 'D0PROOF'}', 'result',
            '${state}'::slack_delivery_state, 1, now(), '${job}'::uuid,
            ${state === 'failed' ? "'invalid_auth'" : 'null'},
            ${state === 'sent' ? `now() - interval '${String(minutesAgo)} minutes'` : 'null'},
            ${state === 'sent' ? `'m1182-${String(n)}'` : 'null'},
            '${OP}'::uuid, now() - interval '${String(minutesAgo)} minutes', now() - interval '${String(minutesAgo)} minutes')`)
}
const clear = async () => {
  await db.execute(
    `delete from public.deliveries where office_id = '${OP}'::uuid and updated_at > now() - interval '25 hours'`,
  )
}
const read = async (channel: string) =>
  (await one(`select c ->> 'state' as state, c ->> 'says' as says, (c ->> 'recent_failures')::int as failures,
                     c ->> 'last_error' as last_error
                from jsonb_array_elements(app.conversation_channels('${OP}'::uuid)) c
               where c ->> 'channel' = '${channel}'`)) as {
    state?: string
    says?: string
    failures?: number
    last_error?: string
  }

// As production had it: one failure at 17:30, then the reconnect, then every delivery sent.
await clear()
await delivery('slack', 'sent', 240)
await delivery('slack', 'failed', 190)
await delivery('slack', 'sent', 60)
await delivery('slack', 'sent', 10)
{
  const s = await read('slack')
  // carrying, or quiet on a replica with no inbound Slack messages: the traffic decides between those, not 1182.
  check(
    'Slack whose later deliveries were sent is not degraded',
    s.state === 'carrying' || s.state === 'quiet',
    JSON.stringify(s),
  )
  check(
    'and does not say the provider is refusing messages',
    !/refusing/.test(String(s.says)),
    String(s.says),
  )
  check(
    'and still reports the failure of the day',
    s.failures === 1 && s.last_error === 'invalid_auth',
    JSON.stringify(s),
  )
}

// CONTROL: the latest delivery failed.
await delivery('slack', 'failed', 2)
{
  const s = await read('slack')
  check(
    'a failure after the last sent delivery reads degraded',
    s.state === 'degraded',
    JSON.stringify(s),
  )
  check(
    'and says the provider is refusing messages',
    /refusing messages/.test(String(s.says)),
    String(s.says),
  )
}

// A Slack delivery does not get past a Telegram failure.
await clear()
await delivery('telegram', 'failed', 30)
await delivery('slack', 'sent', 5)
{
  const t = await read('telegram')
  check(
    "a Slack delivery does not get past Telegram's failure",
    t.state === 'degraded',
    JSON.stringify(t),
  )
}

// Only failures.
await clear()
await delivery('slack', 'failed', 20)
{
  const s = await read('slack')
  check('a channel with only failures reads degraded', s.state === 'degraded', JSON.stringify(s))
}

console.log(`\n${String(passed)}/${String(passed + failed)} passed`)
process.exit(failed === 0 ? 0 : 1)
