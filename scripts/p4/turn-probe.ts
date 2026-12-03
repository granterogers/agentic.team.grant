/**
 * Turn latency probe: sends ONE message to the Sample Office through the chat's own door (voice /turn), as Team HQ does,
 * and reads back the wait (queue) and run (model) of the job it raised.
 *
 *   ALLOW_PRODUCTION_CHECKS=1 ALLOW_PRODUCTION_WRITES=1 npx tsx scripts/p4/turn-probe.ts
 *
 * Writes one message to the Sample Office's personal project. Before 0.128.0 this door queued the job and started
 * nothing, so the wait was the heartbeat's (up to a minute).
 */
import '../../src/safety/require-production-writes.ts'
import { db, SECOND_OFFICE, secondSession } from './lib.ts'

const session = await secondSession()
const project = String(
  (
    await db.execute(
      `select project_id::text v from public.projects where office_id='${SECOND_OFFICE}' and slug='personal'`,
    )
  ).rows[0]?.v ?? '',
)
if (project === '') throw new Error('the Sample Office has no personal project')
const ref = process.env.SUPABASE_PROJECT_REF ?? 'baujwlzcziasnfhhkchg'
const sent = new Date()
const message = `m${Date.now().toString(36)}probe${Math.random().toString(36).slice(2, 10)}`
const r = await fetch(`https://${ref}.supabase.co/functions/v1/voice/turn`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    said: `Turn probe ${sent.toISOString()}: reply with the single word OK.`,
    session: 'verify-probe',
    message,
    project,
  }),
})
const body = (await r.json()) as Record<string, unknown>
console.log(`turn: HTTP ${String(r.status)} did=${String(body.did)} kicked=${String(body.kicked)}`)
const deadline = Date.now() + 180_000
let row: Record<string, unknown> | undefined
while (Date.now() < deadline) {
  row = (
    await db.execute(
      `select state, round(extract(epoch from (started_at-created_at))::numeric,1) wait_s,
              round(extract(epoch from (finished_at-started_at))::numeric,1) run_s
         from public.jobs where office_id='${SECOND_OFFICE}' and kind='office.instruction'
          and created_at >= '${sent.toISOString()}'::timestamptz - interval '5 seconds' order by created_at desc limit 1`,
    )
  ).rows[0] as Record<string, unknown> | undefined
  if (row !== undefined && row.state !== 'queued' && row.state !== 'running') break
  await new Promise((ok) => setTimeout(ok, 2000))
}
console.log(row === undefined ? 'no job found' : JSON.stringify(row))
