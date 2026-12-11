/**
 * Deploy the `microsoft-oauth` Edge Function (ADR-0103).
 *
 *   npm run deploy:microsoft
 *
 * Like google-oauth: no JWT, because Microsoft sends the browser here with a code and a browser following a redirect
 * carries no bearer token. The authorisation is the one-time STATE minted in the database for a verified person of the
 * office (`hq_microsoft_connect_start`), which the callback consumes before it exchanges anything.
 */
import '../../src/safety/require-production-writes.ts'
import { readFile } from 'node:fs/promises'

const token = process.env.SUPABASE_ACCESS_TOKEN
if (token === undefined || token === '') {
  console.error('SUPABASE_ACCESS_TOKEN is required')
  process.exit(2)
}
const ref = process.env.SUPABASE_PROJECT_REF ?? 'baujwlzcziasnfhhkchg'
const SLUG = 'microsoft-oauth'
const api = `https://api.supabase.com/v1/projects/${ref}`

const form = new FormData()
form.append(
  'metadata',
  JSON.stringify({ name: SLUG, entrypoint_path: 'index.ts', verify_jwt: false }),
)
form.append(
  'file',
  new File([await readFile(`supabase/functions/${SLUG}/index.ts`, 'utf8')], 'index.ts', {
    type: 'application/typescript',
  }),
)

const deployed = await fetch(`${api}/functions/deploy?slug=${SLUG}`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}` },
  body: form,
})
const result = (await deployed.json()) as { slug?: string; version?: number; status?: string }
if (!deployed.ok) {
  console.error(`deploy failed: ${String(deployed.status)} ${JSON.stringify(result)}`)
  process.exit(1)
}
console.log(
  `deployed ${String(result.slug)} v${String(result.version)} status=${String(result.status)}`,
)

// --- does it behave? -----------------------------------------------------------------------------------------------------
// A callback with no state must change nothing and say so; anything else on the function is "nothing here".
const url = `https://${ref}.supabase.co/functions/v1/${SLUG}`
const bare = await fetch(`${url}/callback?code=probe`, { redirect: 'manual' })
const refused = bare.status === 302 || bare.status === 400
console.log(
  `callback without a state: http ${String(bare.status)} ${refused ? '(refused, correct)' : '(SHOULD refuse)'}`,
)
const other = await fetch(`${url}/start`, { redirect: 'manual' })
console.log(
  `/start: http ${String(other.status)} ${other.status === 404 ? '(none, correct)' : '(SHOULD be 404)'}`,
)
if (!refused || other.status !== 404) process.exit(1)
console.log(`\ncallback: ${url}/callback`)
