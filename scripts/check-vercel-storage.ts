/**
 * READ-ONLY: how much function storage the Team HQ Vercel project retains, against the 10 GB Hobby allowance, and how big
 * the live deployment's function bundles are (#427, item 4).
 *
 *   ALLOW_PRODUCTION_CHECKS=1 npm run check:vercel-storage
 *   ALLOW_PRODUCTION_CHECKS=1 npm run check:vercel-storage -- --plan-deletions
 *   ALLOW_PRODUCTION_CHECKS=1 npm run check:vercel-storage -- --plan-deletions --out=.out/vercel-plan.csv
 *     --keep=dpl_a,dpl_b      ids a reviewer wants kept regardless
 *     --now=<ISO time>        reproduce a past plan (inventory and plan modes only)
 *     --max-share=0.75 --max-bundle-mib=20   the guard's limits
 *     --team=agentic-team-grant --project=ai-team-hq
 *
 * Exit 0 when retained storage is under `--max-share` of the allowance and the live deployment's largest bundle is under
 * `--max-bundle-mib`; exit 1 (with the reason) when either is over; exit 2 when it cannot read. It only issues GET requests:
 * it never deletes, promotes, aliases or deploys, and it has no flag that does.
 *
 * `--plan-deletions` prints the deletion list under the rule in `scripts/deploy/lib/vercel-retention.ts` (keep the live
 * deployment, the newest 15 production, anything inside 7 days, and every deployment `docs/ops/deployment-state.json` names),
 * after `assertSafe` has accepted it, and the plan's digest. Deleting is `npm run purge:vercel-deployments -- --delete
 * --confirm=<digest>`, a separate command that needs the production write flags.
 */
import '../src/safety/require-production-checks.ts'
import { readFileSync, writeFileSync } from 'node:fs'
import { readInventory } from './deploy/lib/vercel-inventory.ts'
import {
  DEFAULT_MAX_BUNDLE_BYTES,
  DEFAULT_MAX_SHARE,
  deletionList,
  plan,
  planDigest,
  STATE_FILE,
  storageReport,
  toCsv,
  totals,
} from './deploy/lib/vercel-retention.ts'

const token = process.env.VERCEL_TOKEN ?? ''
if (token === '') {
  console.error('VERCEL_TOKEN is required')
  process.exit(2)
}
const arg = (name: string): string | undefined =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const now = arg('now') === undefined ? Date.now() : Date.parse(String(arg('now')))
const maxShare = Number(arg('max-share') ?? DEFAULT_MAX_SHARE)
const maxBundleBytes =
  arg('max-bundle-mib') === undefined
    ? DEFAULT_MAX_BUNDLE_BYTES
    : Number(arg('max-bundle-mib')) * 2 ** 20
if (Number.isNaN(now) || Number.isNaN(maxShare) || Number.isNaN(maxBundleBytes)) {
  console.error('--now must be an ISO timestamp; --max-share and --max-bundle-mib must be numbers')
  process.exit(2)
}
const projectName = arg('project') ?? 'ai-team-hq'

let inventory: Awaited<ReturnType<typeof readInventory>>
try {
  inventory = await readInventory({
    token,
    teamSlug: arg('team') ?? 'agentic-team-grant',
    projectName,
  })
} catch (error) {
  console.error(`could not read the inventory: ${String(error).slice(0, 300)}`)
  process.exit(2)
}
const { rows, liveId } = inventory
const gib = (n: number): string => (n / 2 ** 30).toFixed(3)
const mib = (n: number): string => (n / 2 ** 20).toFixed(2)

const report = storageReport(rows, liveId, { maxShare, maxBundleBytes })
console.log(`project ${projectName}; live ${liveId}; read ${new Date().toISOString()}`)
console.log(
  `retained: ${String(rows.length)} deployments, ${String(rows.reduce((n, r) => n + r.bundles, 0))} function bundles, ` +
    `${gib(report.retainedBytes)} GiB (${(report.retainedBytes / 1e9).toFixed(3)} GB)`,
)
console.log(
  `allowance: ${(report.share * 100).toFixed(1)}% of ${(report.limitBytes / 1e9).toFixed(0)} GB ` +
    `(this check fails at ${(maxShare * 100).toFixed(0)}%)`,
)
console.log(
  report.live === null
    ? 'live deployment: not in the inventory'
    : `live deployment: ${String(report.live.bundles)} bundle(s), largest ${mib(report.live.largestBundle)} MiB (ceiling ${mib(maxBundleBytes)} MiB)`,
)

if (process.argv.includes('--plan-deletions')) {
  let stateText = ''
  try {
    stateText = readFileSync(STATE_FILE, 'utf8')
  } catch {
    // assertSafe refuses a plan when the record named nothing, which is what an unreadable record looks like
  }
  const keep = (arg('keep') ?? '').split(',').filter((s) => s !== '')
  let built: ReturnType<typeof plan>
  try {
    built = plan({ rows, liveId, now, stateText, extraKeep: keep })
  } catch (error) {
    console.error(String(error))
    process.exit(2)
  }
  const { rule, decisions } = built
  const t = totals(decisions)
  console.log(
    `\nplan at ${new Date(now).toISOString()}: keep live + newest ${String(rule.keepNewestProduction)} production + ` +
      `anything inside ${String(rule.windowDays)} days + ${String(rule.stateKeep.ids.size + rule.stateKeep.hosts.size)} named in ${STATE_FILE}` +
      `${keep.length > 0 ? ` + ${String(keep.length)} named on review` : ''}`,
  )
  console.log(`KEEP:   ${String(t.keep.deployments)} deployments, ${gib(t.keep.bytes)} GiB`)
  console.log(
    `DELETE: ${String(t.delete.deployments)} candidates, ${gib(t.delete.bytes)} GiB (${(t.deleteShareOfBytes * 100).toFixed(0)}% of retained bytes)`,
  )
  for (const d of deletionList(decisions))
    console.log(
      `  ${d.id}  ${new Date(d.created).toISOString().slice(0, 10)}  ${d.target.padEnd(10)} ${d.state.padEnd(8)} ${mib(d.bytes).padStart(7)} MiB  ${d.deleteReasons.join('; ')}`,
    )
  console.log(
    `candidates a tracked document names (informational): ${String(t.deleteWithDocRefs.length)}`,
  )
  console.log('assertSafe: accepted (no kept deployment is in the deletion list)')
  console.log(`plan digest: ${planDigest(decisions)}`)
  console.log(
    `to delete exactly this list (needs both production flags): npm run purge:vercel-deployments -- --delete --confirm=${planDigest(decisions)}${keep.length > 0 ? ` --keep=${keep.join(',')}` : ''}`,
  )
  const out = arg('out')
  if (out !== undefined) {
    writeFileSync(out, toCsv(decisions))
    console.log(`wrote ${out}`)
  }
}

console.log('read-only: nothing was deleted, promoted, aliased or deployed')
if (report.problems.length > 0) {
  for (const p of report.problems) console.error(`OVER: ${p}`)
  process.exit(1)
}
