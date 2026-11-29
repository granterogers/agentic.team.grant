/**
 * Reads where one worker pass spends its time, from the timing list the worker returns (0.117.10). Prints only the timing list
 * and the status, never the secret it sends.
 *
 *   ALLOW_PRODUCTION_CHECKS=1 ALLOW_PRODUCTION_WRITES=1 npx tsx scripts/p4/worker-timing.ts
 *
 * A kick with no work to do is harmless: it finds the queue empty, runs its housekeeping, and returns.
 */
import '../../src/safety/require-production-writes.ts'
import { ENDPOINT, vaultSecret } from './lib.ts'

const WORKER = ENDPOINT.replace('/functions/v1/hq-api', '/functions/v1/worker')
const secret = await vaultSecret('worker.kick_secret')
if (secret === '') throw new Error('the worker kick secret is not in the vault')
const res = await fetch(WORKER, {
  method: 'POST',
  headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ source: 'worker-timing' }),
})
const body = (await res.json().catch(() => ({}))) as {
  timing?: string[]
  handled?: number
  error?: string
}
console.log(
  `HTTP ${String(res.status)}, handled ${String(body.handled ?? '-')}${body.error ? `, error: ${body.error}` : ''}`,
)
console.log(JSON.stringify(body.timing ?? 'no timing in the response', null, 1))
// The pass's own log: buildPass times its setup and each step it runs, and the edge worker returns those lines here too.
console.log(JSON.stringify((body as { log?: string[] }).log ?? [], null, 1))
