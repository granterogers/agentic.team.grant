/**
 * Which superseded Vercel deployments may be PROPOSED for deletion, and how full the storage allowance is (#427, item 4).
 * Pure: no network, no clock, no filesystem.
 *
 * The rule (the 5 October 2026 audit, `docs/performance/vercel-storage-audit-2026-10-05.md`), as applied here:
 *   - keep the live production deployment, and anything holding a live alias;
 *   - keep the newest 15 production deployments (counted both over every production deployment and over the READY ones,
 *     and the union kept, so neither reading of "newest 15" can lose a rollback target);
 *   - keep ANYTHING created inside the seven-day window, whatever its target or state;
 *   - keep every deployment `docs/ops/deployment-state.json` names (by `dpl_` id or by its deployment hostname): the
 *     recorded rollback points and release deployments. Over-inclusion is the safe direction, so every id or deployment
 *     hostname anywhere in that file counts, not only the fields called rollback;
 *   - keep any id a reviewer names (`--keep=`);
 *   - anything else is a deletion CANDIDATE.
 *
 * This module decides nothing on its own authority: it produces a reviewable list and refuses (`assertSafe`) to produce
 * one that deletes something the rule promised to keep. Deleting is a separate command that needs the production write
 * flags, re-runs `assertSafe` on a fresh inventory, and must be handed the digest of the list a person reviewed.
 */
import { createHash } from 'node:crypto'

export interface DeploymentRow {
  id: string
  /** `https://<deployment hostname>`. */
  url: string
  /** Epoch milliseconds. */
  created: number
  target: 'production' | 'preview'
  /** Vercel state: READY, ERROR, CANCELED, ... */
  state: string
  /** Python function bundles in the deployment. */
  bundles: number
  /** Sum of those bundles' sizes, in bytes. */
  bytes: number
  /** The largest single bundle, in bytes (the regression guard on bundle size reads the live deployment's). */
  largestBundle: number
  aliases: string[]
  /** Tracked documents that name this deployment id (informational). */
  docRefs: string[]
  /** Label of the experiment that created it, if one did. */
  experiment: string | null
}

/** What `docs/ops/deployment-state.json` names: deployment ids and deployment hostnames. */
export interface StateKeep {
  ids: ReadonlySet<string>
  hosts: ReadonlySet<string>
}

export interface Rule {
  liveId: string
  /** Epoch milliseconds the list is generated at. The window and the ranking are relative to this. */
  now: number
  keepNewestProduction: number
  windowDays: number
  /** Ids a reviewer wants kept regardless (the override path). */
  extraKeep: ReadonlySet<string>
  /** Deployments the deployment record names. Never empty: an empty one means the record was not read. */
  stateKeep: StateKeep
}

export interface Decision extends DeploymentRow {
  action: 'KEEP' | 'DELETE'
  keepReasons: string[]
  deleteReasons: string[]
  /** What Vercel's own Hobby retention exceptions would also protect today (informational). */
  vercelProtection: string[]
  ageDays: number
}

export interface Totals {
  total: { deployments: number; bytes: number }
  keep: { deployments: number; bytes: number }
  delete: { deployments: number; bytes: number }
  deleteShareOfBytes: number
  /** Deletion candidates that a tracked document names (historic release records). */
  deleteWithDocRefs: string[]
}

const DAY = 86_400_000

export const DEFAULT_RULE = { keepNewestProduction: 15, windowDays: 7 } as const

export const STATE_FILE = 'docs/ops/deployment-state.json'
export const STATE_REASON = `named in ${STATE_FILE}`

/** Vercel's Hobby allowance for function storage: 10 GB. Decimal, the smaller reading, so the share is never understated. */
export const STORAGE_LIMIT_BYTES = 10 * 1000 ** 3
/** Vercel notifies at 75% of an allowance; the guard fails there too. */
export const DEFAULT_MAX_SHARE = 0.75
/** One Python bundle measured 17.16 MiB without the site and 21.49 MiB with it (5 October preview); 20 MiB catches a return. */
export const DEFAULT_MAX_BUNDLE_BYTES = 20 * 2 ** 20

const newestFirst = (a: DeploymentRow, b: DeploymentRow): number =>
  b.created - a.created || a.id.localeCompare(b.id)

const hostOf = (url: string): string =>
  url
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .toLowerCase()

/**
 * Every deployment id and deployment hostname in the deployment record's text. The hostname pattern is written without the
 * literal domain so this pure module does not read as one that contacts the deployed site.
 */
export function stateKeepFrom(text: string): StateKeep {
  const ids = new Set(text.match(/\bdpl_[A-Za-z0-9]{8,}\b/g) ?? [])
  const hosts = new Set(
    (text.match(/\b[a-z0-9][a-z0-9-]*[a-z0-9]\.vercel\.app\b/gi) ?? []).map((h) => h.toLowerCase()),
  )
  return { ids, hosts }
}

const namedInState = (r: DeploymentRow, keep: StateKeep): boolean =>
  keep.ids.has(r.id) || keep.hosts.has(hostOf(r.url))

/** The ids the newest-N rule protects: newest N production of any state, and newest N READY production. */
const newestProductionIds = (rows: readonly DeploymentRow[], n: number): Set<string> => {
  const prod = rows.filter((r) => r.target === 'production').sort(newestFirst)
  return new Set([
    ...prod.slice(0, n).map((r) => r.id),
    ...prod
      .filter((r) => r.state === 'READY')
      .slice(0, n)
      .map((r) => r.id),
  ])
}

export function classify(rows: readonly DeploymentRow[], rule: Rule): Decision[] {
  const newestProd = newestProductionIds(rows, rule.keepNewestProduction)
  const readyProduction = rows
    .filter((r) => r.target === 'production' && r.state === 'READY')
    .sort(newestFirst)
  const lastThreeProd = new Set(readyProduction.slice(0, 3).map((r) => r.id))
  const lastThreeAny = new Set(
    [...rows]
      .sort(newestFirst)
      .slice(0, 3)
      .map((r) => r.id),
  )
  const windowStart = rule.now - rule.windowDays * DAY

  return rows.map((r) => {
    const keepReasons: string[] = []
    if (r.id === rule.liveId) keepReasons.push('live production deployment')
    if (r.aliases.length > 0) keepReasons.push('holds a live alias')
    if (newestProd.has(r.id)) keepReasons.push(`newest ${rule.keepNewestProduction} production`)
    if (r.created >= windowStart) keepReasons.push(`inside the ${rule.windowDays}-day window`)
    if (namedInState(r, rule.stateKeep)) keepReasons.push(STATE_REASON)
    if (rule.extraKeep.has(r.id)) keepReasons.push('kept by name on review')

    const deleteReasons: string[] = []
    if (keepReasons.length === 0) {
      if (r.state !== 'READY') deleteReasons.push(`did not build (${r.state})`)
      else if (r.target === 'preview') deleteReasons.push('preview, not a rollback target')
      else
        deleteReasons.push(
          `superseded production (older than ${rule.windowDays}d, outside newest ${rule.keepNewestProduction})`,
        )
      if (r.experiment !== null) deleteReasons.push(`experiment ${r.experiment}`)
    }

    const vercelProtection: string[] = []
    if (r.id === rule.liveId) vercelProtection.push('current production')
    if (r.aliases.length > 0) vercelProtection.push('alias')
    if (lastThreeProd.has(r.id)) vercelProtection.push('3 newest ready production')
    if (lastThreeAny.has(r.id)) vercelProtection.push('3 newest of any type')

    return {
      ...r,
      action: keepReasons.length > 0 ? 'KEEP' : 'DELETE',
      keepReasons,
      deleteReasons,
      vercelProtection,
      ageDays: Math.floor((rule.now - r.created) / DAY),
    }
  })
}

export function totals(decisions: readonly Decision[]): Totals {
  const sum = (ds: readonly Decision[]) => ({
    deployments: ds.length,
    bytes: ds.reduce((n, d) => n + d.bytes, 0),
  })
  const keep = decisions.filter((d) => d.action === 'KEEP')
  const del = decisions.filter((d) => d.action === 'DELETE')
  const all = sum(decisions)
  return {
    total: all,
    keep: sum(keep),
    delete: sum(del),
    deleteShareOfBytes: all.bytes === 0 ? 0 : sum(del).bytes / all.bytes,
    deleteWithDocRefs: del.filter((d) => d.docRefs.length > 0).map((d) => d.id),
  }
}

/**
 * Refuse a list that breaks the promise. Each clause is exercised by a control that builds the bad list on purpose, so this
 * cannot quietly become a function that accepts everything. The rule is re-derived from the rows here, independently of
 * `classify`, so a bug in `classify` is caught rather than trusted.
 */
export function assertSafe(decisions: readonly Decision[], rule: Rule): void {
  const fail = (m: string): never => {
    throw new Error(`unsafe deletion list: ${m}`)
  }
  if (rule.stateKeep.ids.size + rule.stateKeep.hosts.size === 0)
    fail(`${STATE_FILE} named no deployment, so its rollback points cannot be protected`)
  const byId = new Map(decisions.map((d) => [d.id, d]))
  if (byId.size !== decisions.length) fail('a deployment id appears twice')
  const live = byId.get(rule.liveId)
  if (live === undefined)
    fail('the live deployment is not in the inventory, so nothing can be checked against it')
  else if (live.action !== 'KEEP') fail('the live deployment is marked DELETE')
  const windowStart = rule.now - rule.windowDays * DAY
  for (const d of decisions) {
    if (d.action !== 'DELETE') continue
    if (d.aliases.length > 0) fail(`${d.id} holds a live alias and is marked DELETE`)
    if (rule.extraKeep.has(d.id)) fail(`${d.id} was named to keep and is marked DELETE`)
    if (namedInState(d, rule.stateKeep))
      fail(
        `${d.id} is ${STATE_REASON} (a recorded deployment or rollback point) and is marked DELETE`,
      )
    if (d.created >= windowStart)
      fail(`${d.id} is inside the ${rule.windowDays}-day window and is marked DELETE`)
  }
  for (const id of newestProductionIds(decisions, rule.keepNewestProduction))
    if (byId.get(id)?.action === 'DELETE')
      fail(
        `${id} is one of the newest ${rule.keepNewestProduction} production deployments and is marked DELETE`,
      )
  const t = totals(decisions)
  if (t.keep.deployments + t.delete.deployments !== t.total.deployments)
    fail('keep and delete do not add up to the inventory')
  if (t.keep.bytes + t.delete.bytes !== t.total.bytes)
    fail('keep and delete bytes do not add up to the inventory')
}

/** The rule under the defaults, classified and checked: what both the plan and the delete command build. */
export function plan(args: {
  rows: readonly DeploymentRow[]
  liveId: string
  now: number
  stateText: string
  extraKeep?: readonly string[]
}): { rule: Rule; decisions: Decision[] } {
  const rule: Rule = {
    liveId: args.liveId,
    now: args.now,
    ...DEFAULT_RULE,
    extraKeep: new Set(args.extraKeep ?? []),
    stateKeep: stateKeepFrom(args.stateText),
  }
  const decisions = classify(args.rows, rule)
  assertSafe(decisions, rule)
  return { rule, decisions }
}

/** The deletion list, newest first. */
export const deletionList = (decisions: readonly Decision[]): Decision[] =>
  decisions.filter((d) => d.action === 'DELETE').sort(newestFirst)

/**
 * A short digest of exactly which ids a plan deletes. The delete command must be handed the digest of the plan a person
 * reviewed, and refuses when a fresh inventory produces a different list.
 */
export const planDigest = (decisions: readonly Decision[]): string =>
  createHash('sha256')
    .update(
      deletionList(decisions)
        .map((d) => d.id)
        .sort()
        .join('\n'),
    )
    .digest('hex')
    .slice(0, 16)

export interface StorageReport {
  retainedBytes: number
  limitBytes: number
  share: number
  live: { id: string; bundles: number; largestBundle: number } | null
  problems: string[]
}

/** Retained function bytes against the allowance, and the live deployment's largest bundle against the size ceiling. */
export function storageReport(
  rows: readonly DeploymentRow[],
  liveId: string,
  limits: { limitBytes?: number; maxShare?: number; maxBundleBytes?: number } = {},
): StorageReport {
  const limitBytes = limits.limitBytes ?? STORAGE_LIMIT_BYTES
  const maxShare = limits.maxShare ?? DEFAULT_MAX_SHARE
  const maxBundle = limits.maxBundleBytes ?? DEFAULT_MAX_BUNDLE_BYTES
  const retainedBytes = rows.reduce((n, r) => n + r.bytes, 0)
  const share = retainedBytes / limitBytes
  const liveRow = rows.find((r) => r.id === liveId)
  const problems: string[] = []
  if (share >= maxShare)
    problems.push(
      `retained function storage is ${(share * 100).toFixed(1)}% of the allowance (limit for this check ${(maxShare * 100).toFixed(0)}%)`,
    )
  if (liveRow === undefined) problems.push('the live deployment is not in the inventory')
  else if (liveRow.largestBundle > maxBundle)
    problems.push(
      `the live deployment's largest function bundle is ${(liveRow.largestBundle / 2 ** 20).toFixed(2)} MiB (ceiling ${(maxBundle / 2 ** 20).toFixed(2)} MiB): has the site come back into the bundle?`,
    )
  return {
    retainedBytes,
    limitBytes,
    share,
    live:
      liveRow === undefined
        ? null
        : { id: liveRow.id, bundles: liveRow.bundles, largestBundle: liveRow.largestBundle },
    problems,
  }
}

const iso = (ms: number): string => new Date(ms).toISOString().replace('.000Z', 'Z')
const csvCell = (v: string | number): string => {
  const s = String(v)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export const CSV_HEADER = [
  'deployment_id',
  'created_utc',
  'age_days',
  'target',
  'state',
  'function_bundles',
  'function_bytes',
  'aliases',
  'vercel_retention_protection',
  'doc_references',
  'action',
  'rationale',
] as const

export function toCsv(decisions: readonly Decision[]): string {
  const lines = [CSV_HEADER.join(',')]
  for (const d of [...decisions].sort(newestFirst)) {
    lines.push(
      [
        d.id,
        iso(d.created),
        d.ageDays,
        d.target,
        d.state,
        d.bundles,
        d.bytes,
        d.aliases.join(' '),
        d.vercelProtection.join('; '),
        d.docRefs.join(' '),
        d.action,
        (d.action === 'KEEP' ? d.keepReasons : d.deleteReasons).join('; '),
      ]
        .map(csvCell)
        .join(','),
    )
  }
  return `${lines.join('\n')}\n`
}
