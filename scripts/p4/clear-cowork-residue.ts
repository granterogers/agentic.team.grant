/**
 * Clears the test rows the cowork session of 7 December 2026 found in the owner's own My Tasks (#509, findings F10 and
 * F11), on his instruction of 7 December ("yes, remove them").
 *
 * Reversible: each row is CANCELLED through the gateway's task_state, the writer the page's own tick uses, so it leaves
 * My Tasks and the office keeps it (and offers its undo). Nothing is deleted. Signed in as the owner, as the page is.
 *
 * Only the exact shapes the finding named are matched, so a real task can never be caught by a loose pattern. Without
 * --go it only lists what it would cancel.
 *
 *   ALLOW_PRODUCTION_CHECKS=1 npx tsx scripts/p4/clear-cowork-residue.ts                              (list only)
 *   ALLOW_PRODUCTION_CHECKS=1 ALLOW_PRODUCTION_WRITES=1 npx tsx scripts/p4/clear-cowork-residue.ts --go
 */
import '../../src/safety/require-production-checks.ts'
import { act, grantSession, read } from './lib.ts'

const GO = process.argv.includes('--go')
if (GO && process.env.ALLOW_PRODUCTION_WRITES !== '1') {
  console.error('--go writes to production: ALLOW_PRODUCTION_WRITES=1 is needed as well.')
  process.exit(2)
}

/* The finding's rows, and nothing wider. */
const RESIDUE: { what: string; test: (title: string, project?: string) => boolean }[] = [
  {
    what: 'suite plumbing "Chase the printers <suffix>"',
    test: (t) => /^Chase the printers [a-z0-9]{8}$/.test(t),
  },
  {
    what: 'suite plumbing "Projected <suffix> edited"',
    test: (t) => /^Projected [a-z0-9]{8} edited$/.test(t),
  },
  { what: 'the cowork session’s own test item', test: (t) => t === 'Cowork test: My Tasks item' },
  /* "QA throwaway 7" is the label of the archived 2 December QA project, shown beside this finished to-do of it. */
  {
    what: 'the QA throwaway 7 to-do',
    test: (t, p) => t === 'write the brief for Grant' && p === 'QA throwaway 7',
  },
  { what: 'the malformed #339-era task', test: (t) => t.startsWith('For me and the um') },
  { what: 'the pre-B4-28 title (F11)', test: (t) => t === 'Call the caterers , assigned to Emma' },
]

type Task = {
  id?: string
  title?: string
  state?: string
  due_on?: string | null
  project?: string | { name?: string } | null
}
const projectOf = (t: Task): string =>
  typeof t.project === 'string' ? t.project : (t.project?.name ?? '')
const token = (await grantSession()).access_token
const seen = new Map<string, Task>()
/* The Done list too: a finished test row is still drawn under My Tasks' "Done" heading. */
for (const bucket of ['all', 'overdue', 'today', 'inbox', 'unscheduled', 'upcoming', 'done']) {
  const r = await read(token, 'my_tasks', `&id=${bucket}`)
  const rows = (r.json as { data?: Task[] } | null)?.data
  if (r.status !== 200 || !Array.isArray(rows)) {
    console.error(`could not read my_tasks (${bucket}): HTTP ${String(r.status)}`)
    process.exit(1)
  }
  for (const t of rows) if (typeof t.id === 'string') seen.set(t.id, t)
}

const hits = [...seen.values()].flatMap((t) => {
  const title = String(t.title ?? '')
  const rule = RESIDUE.find((r) => r.test(title, projectOf(t)))
  return rule === undefined || t.state === 'cancelled' ? [] : [{ t, why: rule.what }]
})
console.log(
  `My Tasks rows read: ${String(seen.size)}. Matching the finding: ${String(hits.length)}.`,
)
for (const { t, why } of hits)
  console.log(
    `  - "${String(t.title)}" (${String(t.state)}${t.due_on ? `, due ${t.due_on}` : ''}) — ${why}`,
  )
const missing = RESIDUE.filter(
  (r) => !hits.some((h) => r.test(String(h.t.title ?? ''), projectOf(h.t))),
)
for (const m of missing) console.log(`  (none found now: ${m.what})`)

if (!GO) {
  console.log('\nList only. Run with --go and both production flags to cancel exactly these rows.')
  process.exit(0)
}
let failed = 0
for (const { t } of hits) {
  const r = await act(token, 'task_state', { p_task_id: t.id, p_state: 'cancelled' })
  const ok =
    r.status === 200 && (r.json as { result?: { ok?: boolean } } | null)?.result?.ok !== false
  if (!ok) failed += 1
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} cancelled "${String(t.title)}": HTTP ${String(r.status)} ${JSON.stringify(r.json ?? r.text).slice(0, 140)}`,
  )
}
process.exitCode = failed > 0 ? 1 : 0
