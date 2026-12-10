/**
 * Migration 1178: a Slack signing secret rotated from the Reconnect Slack form takes effect at once, and the app has its
 * Client ID.
 *
 *   npx tsx scripts/isolated/slack-vault-signing-1178.ts <replica-db>
 *
 * Drives the REAL `slack-events` handler (edge emulator, the deployed files) whose deployed copy of the secret is the
 * OLD one, while the vault holds the NEW one, exactly as after a reconnect from the page and before any redeploy:
 *
 *   - a request signed with the deployed (old) secret is still accepted (positive control: the usual path);
 *   - a request signed with the vault's (new) secret is accepted, through public.slack_signature_ok;
 *   - a request signed with neither is refused, and so is a new-secret request outside the five-minute window, one with a
 *     malformed timestamp, and one with an unknown signature version;
 *   - public.slack_signature_ok answers the same directly, refuses an empty vault, and only the service role may call it;
 *   - slack.client_id holds the app's Client ID, and a value already held is never overwritten by re-applying.
 *
 * Red on a clone without 1178 (the vault path does not exist, so the new-secret request is refused). Disposable clone.
 */
import { readFile } from 'node:fs/promises'
import { computeSignature } from '../../src/slack/signature.ts'
import { startEdge } from './edge-emulator.ts'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'x1178')
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string) =>
  ((await db.execute(sql)).rows[0] ?? {}) as Record<string, unknown>
let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail: string) => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} - ${detail}`)
}

// Not real secrets: fixed 32-character hex strings. secret-scan:allow-shape
const OLD = '0123456789abcdef0123456789abcdef'
const NEW = 'fedcba9876543210fedcba9876543210'
const OTHER = '00112233445566778899aabbccddeeff'

const held = await one(
  `select (select decrypted_secret from vault.decrypted_secrets where name = 'slack.signing_secret') as v`,
)
await db.execute(
  `select app.store_secret('slack.signing_secret', ${lit(NEW)}, 'isolated proof 1178')`,
)

const door = await startEdge({
  db,
  edgeFile: 'supabase/functions/slack-events/index.ts',
  beside: [
    ['src/slack/events.ts', 'events.ts'],
    ['src/slack/interactions.ts', 'interactions.ts'],
    ['src/slack/signature.ts', 'signature.ts'],
  ],
  env: {
    SLACK_SIGNING_SECRET: OLD,
    SLACK_BOT_USER_ID: 'U0BOTUSERX',
    SUPABASE_SERVICE_ROLE_KEY: 'isolated-service-key',
  },
})

const now = () => String(Math.floor(Date.now() / 1000) - 5)
let n = 0
// A url_verification handshake: answered with its challenge once the signature is accepted, and it stores nothing.
const handshake = async (secret: string | null, opts: { ts?: string; sig?: string } = {}) => {
  n += 1
  const challenge = `c1178-${String(n)}`
  const raw = JSON.stringify({ type: 'url_verification', challenge, token: 'unused' })
  const ts = opts.ts ?? now()
  const sig =
    opts.sig ?? (secret === null ? `v0=${'0'.repeat(64)}` : await computeSignature(secret, ts, raw))
  const r = await door.call(
    new Request('https://door.invalid/functions/v1/slack-events', {
      method: 'POST',
      headers: {
        'X-Slack-Signature': sig,
        'X-Slack-Request-Timestamp': ts,
        'Content-Type': 'application/json',
      },
      body: raw,
    }),
  )
  const text = await r.text()
  return { status: r.status, answered: text.includes(challenge) }
}

{
  const r = await handshake(OLD)
  check(
    'the deployed (old) secret is still accepted',
    r.status === 200 && r.answered,
    JSON.stringify(r),
  )
}
{
  const r = await handshake(NEW)
  check(
    "the vault's (new) secret is accepted though the deployed copy is stale",
    r.status === 200 && r.answered,
    JSON.stringify(r),
  )
}
{
  const r = await handshake(OTHER)
  check(
    'a request signed with neither secret is refused',
    r.status === 401 && !r.answered,
    JSON.stringify(r),
  )
}
{
  const r = await handshake(null)
  check('an all-zero signature is refused', r.status === 401, JSON.stringify(r))
}
{
  const stale = String(Math.floor(Date.now() / 1000) - 3600)
  const r = await handshake(NEW, { ts: stale })
  check(
    'a new-secret request an hour old is refused (replay window)',
    r.status === 401,
    JSON.stringify(r),
  )
}
{
  const r = await handshake(NEW, { ts: '12abc' })
  check(
    'a malformed timestamp is refused before any secret is asked',
    r.status === 401,
    JSON.stringify(r),
  )
}
{
  const r = await handshake(NEW, { sig: 'v1=abc' })
  check('an unknown signature version is refused', r.status === 401, JSON.stringify(r))
}

// ---- the function directly --------------------------------------------------------------
const ts = String(Math.floor(Date.now() / 1000))
const body = '{"type":"event_callback"}'
const said = async (sig: string, t = ts) =>
  (await one(`select public.slack_signature_ok(${lit(t)}, ${lit(body)}, ${lit(sig)}) as ok`)).ok
check(
  'the function says yes to the vault secret',
  (await said(await computeSignature(NEW, ts, body))) === true,
  'NEW',
)
check(
  'the function says no to the old secret',
  (await said(await computeSignature(OLD, ts, body))) === false,
  'OLD',
)
check(
  'the function says no to a body it was not signed over',
  (
    await one(
      `select public.slack_signature_ok(${lit(ts)}, ${lit(`${body} `)}, ${lit(await computeSignature(NEW, ts, body))}) as ok`,
    )
  ).ok === false,
  'tampered body',
)
// app.store_secret refuses an empty value, so "no secret held" is the row gone (the replica only).
await db.execute(`delete from vault.secrets where name = 'slack.signing_secret'`)
check(
  'with no vault secret nothing is signed',
  (await said(await computeSignature(NEW, ts, body))) === false,
  'no row',
)
await db.execute(
  `select app.store_secret('slack.signing_secret', ${lit(NEW)}, 'isolated proof 1178')`,
)

const may = await one(
  `select has_function_privilege('service_role', 'public.slack_signature_ok(text, text, text)', 'execute') as svc,
          has_function_privilege('anon', 'public.slack_signature_ok(text, text, text)', 'execute') as anon,
          has_function_privilege('authenticated', 'public.slack_signature_ok(text, text, text)', 'execute') as auth`,
)
check(
  'only the service role may ask',
  may.svc === true && may.anon === false && may.auth === false,
  JSON.stringify(may),
)

// ---- the Client ID ------------------------------------------------------------------------
const id = await one(
  `select value #>> '{}' as v from public.system_config where key = 'slack.client_id'`,
)
check(
  "slack.client_id holds the app's Client ID",
  /^\d+\.\d+$/.test(String(id.v ?? '')),
  String(id.v),
)
await db.execute(
  `update public.system_config set value = to_jsonb('999.999'::text) where key = 'slack.client_id'`,
)
const sql = await readFile(
  'migrations/1178_slack_signing_is_asked_of_the_vault_and_the_app_has_its_client_id.sql',
  'utf8',
)
await db.execute(sql)
const kept = await one(
  `select value #>> '{}' as v from public.system_config where key = 'slack.client_id'`,
)
check('re-applying never overwrites a Client ID already held', kept.v === '999.999', String(kept.v))
await db.execute(
  `update public.system_config set value = ${lit(JSON.stringify(String(id.v)))}::jsonb where key = 'slack.client_id'`,
)

check(
  'nothing tried to leave the machine',
  door.refusedUrls.length === 0,
  JSON.stringify(door.refusedUrls),
)

// Put the vault back as the replica had it.
if (typeof held.v === 'string') {
  await db.execute(`select app.store_secret('slack.signing_secret', ${lit(held.v)}, 'restored')`)
}

console.log(`\n${String(passed)}/${String(passed + failed)} passed`)
process.exit(failed === 0 ? 0 : 1)
