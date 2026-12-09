/**
 * DELETE superseded Team HQ Vercel deployments under the retention rule (#427, item 4). DESTRUCTIVE: a deleted deployment
 * cannot be restored or rolled back to. The owner decides whether this runs.
 *
 *   ALLOW_PRODUCTION_CHECKS=1 ALLOW_PRODUCTION_WRITES=1 npm run purge:vercel-deployments
 *       # re-reads the inventory and prints the plan and its digest; deletes nothing
 *   ALLOW_PRODUCTION_CHECKS=1 ALLOW_PRODUCTION_WRITES=1 npm run purge:vercel-deployments -- --delete --confirm=<digest>
 *       # deletes exactly the reviewed list
 *     --keep=dpl_a,dpl_b    ids to keep regardless (only ever adds protection)
 *
 * Review first with the read-only `npm run check:vercel-storage -- --plan-deletions`, which prints the same plan and the
 * digest to pass here. This command:
 *   1. needs both production flags (the write gate below is its first import, before any other module runs);
 *   2. builds the plan from a FRESH inventory at the real time (there is no `--now`: a fake clock could shrink the window);
 *   3. runs `assertSafe` on it (the live deployment, the newest 15 production, anything inside 7 days, every deployment
 *      `docs/ops/deployment-state.json` names, and every alias holder must all be KEEP, or it refuses);
 *   4. refuses unless `--confirm` is the digest of exactly this deletion list, so what is deleted is what was reviewed: a
 *      new deployment, a changed record or a day passing changes the list and the digest;
 *   5. checks each id against the plan again immediately before its DELETE, and stops at the first failure.
 */
import '../../src/safety/require-production-writes.ts'
import { readFileSync } from 'node:fs'
import { readInventory } from '../deploy/lib/vercel-inventory.ts'
import {
  assertSafe,
  deletionList,
  plan,
  planDigest,
  STATE_FILE,
  totals,
} from '../deploy/lib/vercel-retention.ts'

const token = process.env.VERCEL_TOKEN ?? ''
if (token === '') {
  console.error('VERCEL_TOKEN is required')
  process.exit(2)
}
const arg = (name: string): string | undefined =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
if (arg('now') !== undefined) {
  console.error('--now is refused here: the delete command plans at the real time')
  process.exit(2)
}
const doDelete = process.argv.includes('--delete')
const confirm = arg('confirm') ?? ''
const keep = (arg('keep') ?? '').split(',').filter((s) => s !== '')

const inventory = await readInventory({
  token,
  teamSlug: arg('team') ?? 'agentic-team-grant',
  projectName: arg('project') ?? 'ai-team-hq',
})
const stateText = readFileSync(STATE_FILE, 'utf8')
const { rule, decisions } = plan({
  rows: inventory.rows,
  liveId: inventory.liveId,
  now: Date.now(),
  stateText,
  extraKeep: keep,
})
// plan() already asserted; asserted again here, on the exact list about to be acted on, so the safety does not depend on
// what plan() happens to do.
assertSafe(decisions, rule)
const list = deletionList(decisions)
const digest = planDigest(decisions)
const t = totals(decisions)
const gib = (n: number): string => (n / 2 ** 30).toFixed(3)
console.log(
  `live ${inventory.liveId}; ${String(t.total.deployments)} deployments; KEEP ${String(t.keep.deployments)}; ` +
    `DELETE ${String(t.delete.deployments)} (${gib(t.delete.bytes)} GiB); plan digest ${digest}`,
)
if (list.length === 0) {
  console.log('nothing to delete')
  process.exit(0)
}
if (!doDelete) {
  console.log(`nothing deleted. To delete exactly this list: --delete --confirm=${digest}`)
  process.exit(0)
}
if (confirm !== digest) {
  console.error(
    `refused: --confirm=${confirm === '' ? '(missing)' : confirm} is not this plan's digest ${digest}. ` +
      'Re-run npm run check:vercel-storage -- --plan-deletions, review the list, and pass its digest.',
  )
  process.exit(1)
}

const byId = new Map(decisions.map((d) => [d.id, d]))
let deleted = 0
let freed = 0
for (const d of list) {
  const current = byId.get(d.id)
  if (current?.action !== 'DELETE' || d.id === inventory.liveId) {
    console.error(`refused: ${d.id} is not a deletion candidate in this plan; stopping`)
    process.exit(1)
  }
  const res = await fetch(
    `https://api.vercel.com/v13/deployments/${d.id}?teamId=${inventory.teamId}`,
    { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
  )
  if (!res.ok) {
    console.error(
      `DELETE ${d.id} -> http ${String(res.status)}; stopping after ${String(deleted)} deleted`,
    )
    process.exit(1)
  }
  deleted += 1
  freed += d.bytes
  console.log(`  deleted ${d.id} (${(d.bytes / 2 ** 20).toFixed(1)} MiB)`)
}
console.log(
  `deleted ${String(deleted)} deployment(s), ${gib(freed)} GiB of function bundles. Re-run npm run check:vercel-storage to see the new share.`,
)
