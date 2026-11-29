/**
 * Reply latency probe: sends ONE message to the Sample Office and reads back how long the office took to pick it up and to finish.
 *
 *   ALLOW_PRODUCTION_CHECKS=1 ALLOW_PRODUCTION_WRITES=1 npx tsx scripts/p4/latency-probe.ts
 *
 * Writes one message to the Sample Office (the test office, 205669cc), in its personal project. It replaces the
 * `scripts/scratch/kick-probe.ts` that INTEGRATION-HANDOFF item 5 named but that was never committed. Prints created, started
 * and finished times for the job the message raised, so wait (queue) and run (model) are measured separately.
 */
import '../../src/safety/require-production-writes.ts'
import { act, db, ENDPOINT, SECOND_OFFICE, secondSession } from './lib.ts'

const session = await secondSession()
const token = session.access_token
const sent = new Date()
const projectRow = (
  await db.execute(
    `select project_id::text v from public.projects where office_id='${SECOND_OFFICE}' and slug='personal'`,
  )
).rows[0] as { v: string } | undefined
if (projectRow === undefined) throw new Error('the Sample Office has no personal project')

// Default: a one-word reply. `long` sends the co-work brief's five-paragraph prompt, to measure a long answer.
const long = process.argv[2] === 'long'
const text = long
  ? `Latency probe ${sent.toISOString()}: please write a long answer, about five paragraphs, on how a team handles a Monday backlog.`
  : `Latency probe ${sent.toISOString()}: reply with the single word OK.`
const started = Date.now()
const reply = await act(token, 'say', { p_project_id: projectRow.v, p_text: text })
console.log(
  `say accepted in ${String(Date.now() - started)} ms (HTTP ${String(reply.status)}) via ${ENDPOINT}`,
)

// Wait for the job the message raised, then for it to finish. Up to four minutes.
const deadline = Date.now() + 240_000
let row: Record<string, unknown> | undefined
while (Date.now() < deadline) {
  const rows = (
    await db.execute(
      `select kind, state, to_char(created_at,'HH24:MI:SS.MS') created, to_char(started_at,'HH24:MI:SS.MS') picked,
              to_char(finished_at,'HH24:MI:SS.MS') finished,
              round(extract(epoch from (started_at-created_at))::numeric,1) wait_s,
              round(extract(epoch from (finished_at-started_at))::numeric,1) run_s
         from public.jobs
        where office_id='${SECOND_OFFICE}' and kind like 'office.%' and created_at >= '${sent.toISOString()}'::timestamptz - interval '5 seconds'
        order by created_at desc limit 1`,
    )
  ).rows as Record<string, unknown>[]
  row = rows[0]
  if (
    row !== undefined &&
    row.state !== 'queued' &&
    row.state !== 'running' &&
    row.finished !== null
  )
    break
  await new Promise((ok) => setTimeout(ok, 3000))
}
console.log(row === undefined ? 'no job found within four minutes' : JSON.stringify(row, null, 1))
