/**
 * Put the OAuth callback's address in the Slack app, by manifest rather than by browser.
 *
 *   npm run slack:add-redirect
 *
 * Issue #410, ADR-0065. A second person connects their own Slack workspace through `slack-oauth`; Slack sends them back
 * only to an address the app lists under OAuth & Permissions → Redirect URLs. That list is part of the app manifest, so
 * this script adds it with the app-configuration token in the vault, the way `slack:add-scope` adds a scope (§31 of the
 * frontend standard: prefer API over a manual step).
 *
 * ## What this cannot do
 * Slack offers no API for "Activate public distribution", and the app's Client ID is not in the manifest. Both stay
 * owner steps in the Slack console (#410 says which buttons). The Client ID is public (it is in every install link), so
 * it can be given to the office in plain text; the client SECRET is already in the vault and is never asked for.
 *
 * ## Read back, always
 * `apps.manifest.update` answering `ok: true` means the call was accepted. Only an export shows what the app lists.
 */
import '../../src/safety/require-production-writes.ts'
import { ManagementApiExecutor } from '../../src/db/executor.ts'

const supabase = process.env.SUPABASE_ACCESS_TOKEN
if (supabase === undefined || supabase === '') {
  console.error('SUPABASE_ACCESS_TOKEN is required')
  process.exit(2)
}

const ref = process.env.SUPABASE_PROJECT_REF ?? 'baujwlzcziasnfhhkchg'
const APP_ID = process.env.SLACK_APP_ID ?? 'A0BUFRVSSLD'
const REDIRECT = `https://${ref}.supabase.co/functions/v1/slack-oauth`
const db = new ManagementApiExecutor(ref, supabase)

const configToken = String(
  (
    await db.execute(
      `select decrypted_secret as v from vault.decrypted_secrets where name = 'slack.config_token'`,
    )
  ).rows[0]?.v ?? '',
)
if (configToken === '') {
  console.error('no slack.config_token in the vault — run `npm run slack:rotate`')
  process.exit(1)
}

const slack = async (method: string, body: unknown): Promise<Record<string, unknown>> => {
  const r = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${configToken}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(body),
  })
  return (await r.json()) as Record<string, unknown>
}

const redirectsOf = (m: unknown): string[] => {
  const oauth = ((m as Record<string, unknown> | undefined)?.oauth_config ?? {}) as Record<
    string,
    unknown
  >
  return (oauth.redirect_urls as string[] | undefined) ?? []
}

const exported = await slack('apps.manifest.export', { app_id: APP_ID })
if (exported.ok !== true) {
  console.error(`export failed: ${String(exported.error ?? 'unknown')}`)
  process.exit(1)
}
const manifest = exported.manifest as Record<string, unknown>
const listed = redirectsOf(manifest)
console.log(`app ${APP_ID}: ${String(listed.length)} redirect URL(s) today`)
if (listed.includes(REDIRECT)) {
  console.log(`already listed: ${REDIRECT}`)
  process.exit(0)
}

const oauth = (manifest.oauth_config ?? {}) as Record<string, unknown>
const updated = { ...manifest, oauth_config: { ...oauth, redirect_urls: [...listed, REDIRECT] } }

const valid = await slack('apps.manifest.validate', { app_id: APP_ID, manifest: updated })
if (valid.ok !== true) {
  console.error(`validation failed: ${JSON.stringify(valid.errors ?? valid.error ?? 'unknown')}`)
  process.exit(1)
}
const applied = await slack('apps.manifest.update', { app_id: APP_ID, manifest: updated })
if (applied.ok !== true) {
  console.error(`update failed: ${JSON.stringify(applied.errors ?? applied.error ?? 'unknown')}`)
  process.exit(1)
}

const after = await slack('apps.manifest.export', { app_id: APP_ID })
if (!redirectsOf(after.manifest).includes(REDIRECT)) {
  console.error('applied, but the export does not list the callback')
  process.exit(1)
}
console.log(`listed now: ${REDIRECT}`)
console.log(
  "\nStill the owner's, in the Slack console (no API exists for these):\n" +
    `  1. https://api.slack.com/apps/${APP_ID}/distribute → Activate Public Distribution.\n` +
    `  2. https://api.slack.com/apps/${APP_ID}/general → App Credentials → copy the Client ID (public, not the secret)\n` +
    '     and give it to the office, which stores it as system_config slack.client_id.',
)
