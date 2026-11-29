/**
 * Live check of co-work test 12 (docs/testing/COWORK-STRESS-BRIEF.md), the ungrounded half: a review in a project that holds
 * no documents must open with "I have not done this yet, and nothing has been changed" before its finding (control T9, 0.117.7).
 *
 *   ALLOW_PRODUCTION_CHECKS=1 ALLOW_PRODUCTION_WRITES=1 npx tsx scripts/p4/findings-probe.ts <project slug>
 *
 * Writes one message, the brief's exact sentence, to an EXISTING empty project of the Sample Office, and prints the newest
 * reply. It creates no project. The grounded half (Legacy Coaching Course, which holds documents) is not run here: that is
 * Grant's own office.
 */
import '../../src/safety/require-production-writes.ts'
import { act, db, grantSession, read, SECOND_OFFICE, secondSession } from './lib.ts'

/*
  Usage: findings-probe.ts <project slug> [sample|owner]
  `sample` (the default) writes to the Sample Office as the second person. `owner` writes to the owner's own office AS THE OWNER,
  through the same admin-issued session the regression tests use, and is run only when the owner has asked for it.
*/
const slug = process.argv[2] ?? ''
if (slug === '') throw new Error('usage: findings-probe.ts <project slug> [sample|owner]')
const target = process.argv[3] === 'owner' ? 'owner' : 'sample'
const session = target === 'owner' ? await grantSession() : await secondSession()
const officeId =
  target === 'owner'
    ? String(
        ((await db.execute(`select app.operator_office()::text v`)).rows[0] as { v: string }).v,
      )
    : SECOND_OFFICE
const token = session.access_token
const row = (
  await db.execute(
    `select project_id::text v, (select count(*) from public.documents d where d.project_id=p.project_id) docs
       from public.projects p where office_id='${officeId}' and slug='${slug.replace(/'/g, '')}'`,
  )
).rows[0] as { v: string; docs: number | string } | undefined
if (row === undefined) throw new Error(`no project ${slug} in the Sample Office`)
// An empty project tests the ungrounded half (the disclosure must open the reply). A project WITH documents tests the grounded
// half: the finding is the answer and must NOT open with the disclosure. Both halves of test 12 are run this way.
const grounded = Number(row.docs) > 0
console.log(
  `${slug}: ${String(row.docs)} documents, so this is the ${grounded ? 'grounded' : 'ungrounded'} half`,
)

const sent = new Date()
await act(token, 'say', {
  p_project_id: row.v,
  p_text: 'Review the venue contract and give me a recommendation.',
})

// Wait for the office's jobs to finish (up to four minutes), then read the newest reply.
const deadline = Date.now() + 240_000
for (;;) {
  const open = (
    await db.execute(
      `select count(*) n from public.jobs where office_id='${officeId}' and created_at >= '${sent.toISOString()}'::timestamptz - interval '5 seconds'
         and state not in ('complete','cancelled','failed')`,
    )
  ).rows[0] as { n: number | string }
  if (Number(open.n) === 0 || Date.now() > deadline) break
  await new Promise((ok) => setTimeout(ok, 3000))
}
await new Promise((ok) => setTimeout(ok, 4000))
const conv = await read(token, 'conversation', `&id=${row.v}`)
const text = JSON.stringify(conv.json)
const at = text.indexOf('Review the venue contract')
console.log(
  `the newest exchange (from the sent sentence on), trimmed:\n${text.slice(at < 0 ? -1200 : at, (at < 0 ? 0 : at) + 1200)}`,
)
