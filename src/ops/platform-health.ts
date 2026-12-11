/**
 * Platform health: the Supabase project and the Vercel account against their free tiers (ADR-0102, migration 1188).
 *
 * Grant, 11 December 2026: a window in Settings that shows the health and usage of Supabase and Vercel against the
 * free-tier limits, so nothing "goes topsy-turvy". Half of it needs no token and is measured in the database
 * (`app.platform_health`): size, Storage per bucket, backups and the last prune, connections, cache, cron, heartbeat.
 * The other half needs the platforms' own APIs, and that is this file: what to ask, and how an answer becomes a metric.
 *
 * It is PURE apart from the `fetch` it is handed, and it imports nothing, because hq-api (Deno) loads it beside its
 * entrypoint (`scripts/deploy/hq.ts` uploads it as ./platform-health.ts) and the unit tests load it under Node.
 *
 * The rules it holds:
 *   - THE LIMITS ARE NOT HERE. They live in one system_config row, `platform.free_tier_limits`, and arrive in the
 *     database's answer; every function below takes them. A metric with no limit set is `unknown`, never green.
 *   - Levels: orange at `orange_percent` (70) of a limit, red at `red_percent` (85). Any Supabase service that is not
 *     healthy, or a project that is not ACTIVE_HEALTHY (a paused free project), is red.
 *   - A reading is NUMBERS AND WORDS. No token, no header and no raw API body is ever put in one: the database keeps
 *     the reading as a cache (`app.platform_readings`) and the page shows it.
 *   - A figure the API did not give is `null` and says so. It is never a zero, because a zero reads as "fine".
 *   - The answers are read defensively: Vercel's `/v2/usage` is undocumented, so the fields are found by name pattern
 *     and a missing one is reported as missing.
 */

export type Level = 'green' | 'orange' | 'red' | 'unknown'
export type Group = 'supabase' | 'vercel' | 'backups'
export type Unit = 'bytes' | 'count' | 'percent' | 'minutes' | 'gb_hours' | null

export interface Metric {
  readonly key: string
  readonly group: Group
  readonly name: string
  readonly used: number | null
  readonly limit: number | null
  readonly unit: Unit
  readonly percent: number | null
  readonly level: Level
  /** One plain sentence: what the number means. */
  readonly says: string
  /** One plain sentence: what to do. Only when the level is orange or red. */
  readonly fix: string | null
  /** Extra figures for the detail line, numbers or short words only. */
  readonly parts?: Readonly<Record<string, number | string | null>>
}

export interface Limits {
  readonly orange_percent?: number
  readonly red_percent?: number
  readonly api_cache_minutes?: number
  readonly vercel?: {
    readonly data_transfer_bytes?: number
    readonly edge_requests?: number
    readonly function_invocations?: number
    readonly function_gb_hours?: number
    readonly source?: string
  }
  readonly supabase?: {
    readonly database_bytes?: number
    readonly storage_bytes?: number
    readonly source?: string
  }
}

export type PanelState = 'ok' | 'missing' | 'refused' | 'failed' | 'stale'

export interface Panel {
  readonly source: 'supabase' | 'vercel'
  readonly state: PanelState
  /** One sentence for the person: what this panel is showing, or what is missing and what to do. */
  readonly detail: string
  readonly metrics: readonly Metric[]
  /** When the numbers were read (ISO), or null when nothing was read. */
  readonly measured_at: string | null
}

// ---------------------------------------------------------------------------------------------------- the level

/** green / orange / red for a share of a limit. SQL twin: app.platform_level (1188); the replica proof compares them. */
export function levelFor(
  percent: number | null,
  orange: number | undefined,
  red: number | undefined,
): Level {
  if (percent === null || !Number.isFinite(percent) || orange === undefined || red === undefined)
    return 'unknown'
  if (percent >= red) return 'red'
  if (percent >= orange) return 'orange'
  return 'green'
}

const RANK: Record<Level, number> = { unknown: 0, green: 1, orange: 2, red: 3 }

/** The worst level among several; `unknown` only when nothing else is known. */
export function worst(levels: readonly Level[]): Level {
  let out: Level = 'unknown'
  for (const l of levels) if (RANK[l] > RANK[out]) out = l
  return out
}

const round1 = (n: number): number => Math.round(n * 10) / 10

/** A number used against a limit, with the level, a sentence when it is fine and one when it is not. */
export function share(
  m: {
    key: string
    group: Group
    name: string
    unit: Unit
    used: number | null
    limit: number | undefined
  },
  limits: Limits,
  words: { fine: string; full: (pct: number) => string; fix: string },
): Metric {
  const limit = m.limit !== undefined && m.limit > 0 ? m.limit : null
  const percent = m.used !== null && limit !== null ? round1((m.used / limit) * 100) : null
  const level = levelFor(percent, limits.orange_percent, limits.red_percent)
  return {
    key: m.key,
    group: m.group,
    name: m.name,
    used: m.used,
    limit,
    unit: m.unit,
    percent,
    level,
    says:
      m.used === null
        ? 'The answer did not include this figure.'
        : limit === null
          ? 'The free-tier limit is not set, so this cannot be judged.'
          : level === 'green'
            ? words.fine
            : words.full(percent ?? 0),
    fix: level === 'orange' || level === 'red' ? words.fix : null,
  }
}

// ---------------------------------------------------------------------------------------------------- reading JSON

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const num = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

/** The rows of an answer: `data` or `result` when it is a list, the answer itself when it is one, else the answer as one row. */
export function rowsOf(body: unknown): Record<string, unknown>[] {
  if (Array.isArray(body)) return body.filter(isRecord)
  if (!isRecord(body)) return []
  for (const k of ['data', 'result', 'results', 'usage', 'rows']) {
    const v = body[k]
    if (Array.isArray(v)) return v.filter(isRecord)
  }
  for (const k of ['total', 'totals', 'summary']) {
    const v = body[k]
    if (isRecord(v)) return [v]
  }
  return [body]
}

/** The sum of every numeric field whose name matches, across the rows; null when no field matched at all. */
export function sumWhere(
  rows: readonly Record<string, unknown>[],
  match: RegExp,
  except?: RegExp,
): number | null {
  let total = 0
  let seen = false
  for (const r of rows) {
    for (const [k, v] of Object.entries(r)) {
      if (!match.test(k) || (except?.test(k) ?? false)) continue
      const n = num(v)
      if (n === null) continue
      total += n
      seen = true
    }
  }
  return seen ? total : null
}

const say = (n: number): string =>
  n >= 1_000_000
    ? `${round1(n / 1_000_000)}M`
    : n >= 10_000
      ? `${round1(n / 1000)}k`
      : n.toLocaleString('en-GB')

// ---------------------------------------------------------------------------------------------------- Supabase

export interface SupabaseAnswers {
  readonly project?: unknown
  readonly health?: unknown
  readonly apiCounts?: unknown
  readonly disk?: unknown
  readonly security?: unknown
  readonly performance?: unknown
}

const SERVICE_WORD: Record<string, string> = {
  auth: 'Sign-in',
  db: 'Database',
  realtime: 'Realtime',
  rest: 'Data API',
  storage: 'Storage',
  pooler: 'Connection pooler',
}

/** The Management API's answers, as metrics. Each answer may be missing (its call failed) and is then left out. */
export function shapeSupabase(a: SupabaseAnswers, limits: Limits): Metric[] {
  const out: Metric[] = []

  // The project and its services. A paused free project, or any service not healthy, is red.
  const status =
    isRecord(a.project) && typeof a.project.status === 'string' ? a.project.status : null
  const services = (Array.isArray(a.health) ? a.health : []).filter(isRecord).map((s) => ({
    name: String(s.name ?? ''),
    healthy: s.healthy === true || s.status === 'ACTIVE_HEALTHY',
    status: typeof s.status === 'string' ? s.status : '',
  }))
  if (status !== null || services.length > 0) {
    const sick = services.filter((s) => !s.healthy)
    const projectOk = status === null || status === 'ACTIVE_HEALTHY'
    const level: Level = projectOk && sick.length === 0 ? 'green' : 'red'
    out.push({
      key: 'services',
      group: 'supabase',
      name: 'Supabase services',
      used: services.length - sick.length,
      limit: services.length > 0 ? services.length : null,
      unit: 'count',
      percent: null,
      level,
      says: !projectOk
        ? `The project is ${status === 'INACTIVE' || status === 'PAUSED' ? 'paused' : `in state ${String(status)}`}, so nothing can reach it.`
        : sick.length === 0
          ? `All ${String(services.length)} services are healthy.`
          : `${sick.map((s) => SERVICE_WORD[s.name] ?? s.name).join(', ')} ${sick.length === 1 ? 'is' : 'are'} not healthy${sick[0]?.status ? ` (${sick[0].status})` : ''}.`,
      fix:
        level === 'red'
          ? !projectOk
            ? 'Restore the project from the Supabase dashboard. A free project pauses after a week with no activity.'
            : 'Check status.supabase.com; if Supabase reports nothing, restart the project from its dashboard.'
          : null,
    })
  }

  // Disk: the database's volume, against its own size.
  if (a.disk !== undefined) {
    const d = isRecord(a.disk) && isRecord(a.disk.metrics) ? a.disk.metrics : a.disk
    const used = isRecord(d) ? num(d.fs_used_bytes) : null
    const size = isRecord(d) ? num(d.fs_size_bytes) : null
    out.push(
      share(
        {
          key: 'disk',
          group: 'supabase',
          name: 'Database disk',
          unit: 'bytes',
          used,
          limit: size ?? undefined,
        },
        limits,
        {
          fine: 'Plenty of room on the database disk.',
          full: (p) => `The database disk is ${String(p)}% full.`,
          fix: 'A full disk puts the database into read-only mode. Trim the largest tables, or the project needs a bigger disk.',
        },
      ),
    )
  }

  // API requests over the last seven days. The free tier does not limit them, so this is a fact, not a meter.
  if (a.apiCounts !== undefined) {
    const rows = rowsOf(a.apiCounts)
    const rest = sumWhere(rows, /^total_rest_requests$/)
    const auth = sumWhere(rows, /^total_auth_requests$/)
    const storage = sumWhere(rows, /^total_storage_requests$/)
    const realtime = sumWhere(rows, /^total_realtime_requests$/)
    const all = [rest, auth, storage, realtime].filter((n): n is number => n !== null)
    const total = all.length === 0 ? null : all.reduce((x, y) => x + y, 0)
    out.push({
      key: 'api_requests',
      group: 'supabase',
      name: 'Requests, last 7 days',
      used: total,
      limit: null,
      unit: 'count',
      percent: null,
      level: total === null ? 'unknown' : 'green',
      says:
        total === null
          ? 'The answer did not include the request counts.'
          : `${say(rest ?? 0)} data, ${say(auth ?? 0)} sign-in, ${say(storage ?? 0)} file and ${say(realtime ?? 0)} realtime requests. The free tier does not limit these.`,
      fix: null,
      parts: { rest, auth, storage, realtime },
    })
  }

  // Supabase's own advisors. A security ERROR is red and a security WARN orange; performance notes are counted only.
  if (a.security !== undefined || a.performance !== undefined) {
    const lints = (v: unknown): Record<string, unknown>[] =>
      isRecord(v) && Array.isArray(v.lints)
        ? v.lints.filter(isRecord)
        : Array.isArray(v)
          ? v.filter(isRecord)
          : []
    const sec = lints(a.security)
    const perf = lints(a.performance)
    const count = (list: Record<string, unknown>[], level: string): number =>
      list.filter((l) => String(l.level ?? '').toUpperCase() === level).length
    const secErr = count(sec, 'ERROR')
    const secWarn = count(sec, 'WARN')
    const perfErr = count(perf, 'ERROR')
    const perfWarn = count(perf, 'WARN')
    const kinds = [
      ...new Set(
        sec
          .filter((l) => String(l.level ?? '').toUpperCase() !== 'INFO')
          .map((l) => String(l.name ?? '')),
      ),
    ]
      .filter((n) => n !== '')
      .slice(0, 3)
    const level: Level = secErr > 0 ? 'red' : secWarn > 0 || perfErr > 0 ? 'orange' : 'green'
    out.push({
      key: 'advisors',
      group: 'supabase',
      name: 'Supabase advisors',
      used: secErr + secWarn,
      limit: null,
      unit: 'count',
      percent: null,
      level,
      says:
        secErr + secWarn === 0
          ? `No security warnings. ${String(perf.length)} performance note${perf.length === 1 ? '' : 's'}.`
          : `${String(secErr + secWarn)} security warning${secErr + secWarn === 1 ? '' : 's'}${kinds.length > 0 ? ` (${kinds.join(', ').replace(/_/g, ' ')})` : ''} and ${String(perf.length)} performance note${perf.length === 1 ? '' : 's'}.`,
      fix:
        level === 'green'
          ? null
          : "Open the project's Security Advisor in the Supabase dashboard; each warning links to its one-line fix.",
      parts: {
        security_errors: secErr,
        security_warnings: secWarn,
        performance_errors: perfErr,
        performance_warnings: perfWarn,
      },
    })
  }
  return out
}

// ---------------------------------------------------------------------------------------------------- Vercel

export interface VercelAnswers {
  readonly requests?: unknown
  readonly builds?: unknown
  readonly deployments?: unknown
}

/** Vercel's /v2/usage answers for the last 30 days, as metrics against the Hobby limits. */
export function shapeVercel(a: VercelAnswers, limits: Limits): Metric[] {
  const v = limits.vercel ?? {}
  const out: Metric[] = []
  if (a.requests !== undefined) {
    const rows = rowsOf(a.requests)
    const transfer = sumWhere(
      rows,
      /(outgoing|egress|data_transfer_out|fast_data_transfer).*bytes|bytes.*(outgoing|egress)/i,
      /incoming|origin/i,
    )
    const edgeNamed = sumWhere(rows, /^edge_requests?(_count)?$/i)
    const edge = edgeNamed ?? sumWhere(rows, /^request_(hit|miss)_count$/i)
    const invocations = sumWhere(
      rows,
      /^function_invocations?(_(successful|error|timeout|throttle)(_count)?|_count)?$/i,
    )
    const gbHours = sumWhere(rows, /gb_hours/i)
    out.push(
      share(
        {
          key: 'vercel_transfer',
          group: 'vercel',
          name: 'Data transfer, 30 days',
          unit: 'bytes',
          used: transfer,
          limit: v.data_transfer_bytes,
        },
        limits,
        {
          fine: 'Comfortably inside the Hobby allowance.',
          full: (p) => `Data transfer is at ${String(p)}% of the Hobby allowance.`,
          fix: 'Large images or downloads are usually the cause. Over the allowance, Vercel pauses the site until the month resets.',
        },
      ),
      share(
        {
          key: 'vercel_requests',
          group: 'vercel',
          name: 'Edge requests, 30 days',
          unit: 'count',
          used: edge,
          limit: v.edge_requests,
        },
        limits,
        {
          fine: 'Comfortably inside the Hobby allowance.',
          full: (p) => `Edge requests are at ${String(p)}% of the Hobby allowance.`,
          fix: 'Something is polling the site often. Over the allowance, Vercel pauses the site until the month resets.',
        },
      ),
      share(
        {
          key: 'vercel_invocations',
          group: 'vercel',
          name: 'Function calls, 30 days',
          unit: 'count',
          used: invocations,
          limit: v.function_invocations,
        },
        limits,
        {
          fine: 'Comfortably inside the Hobby allowance.',
          full: (p) => `Function calls are at ${String(p)}% of the Hobby allowance.`,
          fix: 'A page is calling a function on every view. Over the allowance, Vercel pauses the site until the month resets.',
        },
      ),
      share(
        {
          key: 'vercel_duration',
          group: 'vercel',
          name: 'Function time, 30 days',
          unit: 'gb_hours',
          used: gbHours,
          limit: v.function_gb_hours,
        },
        limits,
        {
          fine: 'Comfortably inside the Hobby allowance.',
          full: (p) => `Function time is at ${String(p)}% of the Hobby allowance.`,
          fix: 'A slow function is running often. Over the allowance, Vercel pauses the site until the month resets.',
        },
      ),
    )
  }
  if (a.builds !== undefined) {
    const rows = rowsOf(a.builds)
    const count = sumWhere(rows, /^(build_(completed_)?count|builds?(_count)?|build_build_count)$/i)
    const seconds = sumWhere(rows, /^build.*(seconds|_s)$/i)
    const minutes =
      seconds !== null ? Math.round(seconds / 60) : sumWhere(rows, /^build.*minutes$/i)
    out.push({
      key: 'vercel_builds',
      group: 'vercel',
      name: 'Builds, 30 days',
      used: count,
      limit: null,
      unit: 'count',
      percent: null,
      level: count === null && minutes === null ? 'unknown' : 'green',
      says:
        count === null && minutes === null
          ? 'The answer did not include the build counts.'
          : `${count === null ? 'An unknown number of' : say(count)} build${count === 1 ? '' : 's'}${minutes === null ? '' : `, ${say(minutes)} build minute${minutes === 1 ? '' : 's'}`}.`,
      fix: null,
      parts: { builds: count, minutes },
    })
  }
  return out
}

// ---------------------------------------------------------------------------------------------------- asking

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

/** One GET with a bearer token and a time limit. The token goes in the header and nowhere else. */
async function getJson(
  fetchImpl: Fetch,
  url: string,
  token: string,
): Promise<{ ok: true; body: unknown } | { ok: false; status: number }> {
  try {
    const r = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    })
    if (!r.ok) return { ok: false, status: r.status }
    return { ok: true, body: await r.json().catch(() => null) }
  } catch {
    return { ok: false, status: 0 }
  }
}

const refusedBy = (results: readonly ({ ok: true } | { ok: false; status: number })[]): boolean =>
  results.length > 0 && results.every((r) => !r.ok && (r.status === 401 || r.status === 403))

/** The Supabase Management API, five reads in parallel, as a panel. `ref` is the project's reference. */
export async function readSupabase(
  ref: string,
  token: string,
  fetchImpl: Fetch,
  limits: Limits,
  now: Date,
): Promise<Panel> {
  if (!/^[a-z0-9]{10,40}$/.test(ref)) {
    return {
      source: 'supabase',
      state: 'failed',
      detail: 'The project reference is not known here.',
      metrics: [],
      measured_at: null,
    }
  }
  const base = `https://api.supabase.com/v1/projects/${ref}`
  const services = ['auth', 'db', 'realtime', 'rest', 'storage', 'pooler']
    .map((s) => `services=${s}`)
    .join('&')
  const [project, health, apiCounts, disk, security, performance] = await Promise.all([
    getJson(fetchImpl, base, token),
    getJson(fetchImpl, `${base}/health?${services}`, token),
    getJson(fetchImpl, `${base}/analytics/endpoints/usage.api-counts?interval=7day`, token),
    getJson(fetchImpl, `${base}/config/disk/util`, token),
    getJson(fetchImpl, `${base}/advisors/security`, token),
    getJson(fetchImpl, `${base}/advisors/performance`, token),
  ])
  const all = [project, health, apiCounts, disk, security, performance]
  if (refusedBy(all)) {
    return {
      source: 'supabase',
      state: 'refused',
      detail:
        'Supabase refused the saved access token. Make a new one at supabase.com/dashboard/account/tokens and save it below.',
      metrics: [],
      measured_at: null,
    }
  }
  const got = (r: (typeof all)[number]): unknown => (r.ok ? r.body : undefined)
  const metrics = shapeSupabase(
    {
      project: got(project),
      health: got(health),
      apiCounts: got(apiCounts),
      disk: got(disk),
      security: got(security),
      performance: got(performance),
    },
    limits,
  )
  const missed = all.filter((r) => !r.ok).length
  if (metrics.length === 0) {
    return {
      source: 'supabase',
      state: 'failed',
      detail: 'Supabase did not answer just now.',
      metrics: [],
      measured_at: null,
    }
  }
  return {
    source: 'supabase',
    state: 'ok',
    detail:
      missed === 0
        ? 'From the Supabase Management API.'
        : `From the Supabase Management API; ${String(missed)} of 6 questions went unanswered.`,
    metrics,
    measured_at: now.toISOString(),
  }
}

/** Vercel's usage for the last 30 days, as a panel. The team is the token's default team, else its first. */
export async function readVercel(
  token: string,
  fetchImpl: Fetch,
  limits: Limits,
  now: Date,
): Promise<Panel> {
  const api = 'https://api.vercel.com'
  const user = await getJson(fetchImpl, `${api}/v2/user`, token)
  if (!user.ok && (user.status === 401 || user.status === 403)) {
    return {
      source: 'vercel',
      state: 'refused',
      detail:
        'Vercel refused the saved token. Make a new one at vercel.com/account/settings/tokens and save it below.',
      metrics: [],
      measured_at: null,
    }
  }
  let team =
    user.ok && isRecord(user.body) && isRecord(user.body.user) ? user.body.user.defaultTeamId : null
  if (typeof team !== 'string' || team === '') {
    const teams = await getJson(fetchImpl, `${api}/v2/teams?limit=1`, token)
    const first =
      teams.ok && isRecord(teams.body) && Array.isArray(teams.body.teams)
        ? teams.body.teams[0]
        : null
    team = isRecord(first) && typeof first.id === 'string' ? first.id : null
  }
  const to = now.toISOString()
  const from = new Date(now.getTime() - 30 * 86_400_000).toISOString()
  const q = (type: string): string =>
    `${api}/v2/usage?${team ? `teamId=${encodeURIComponent(String(team))}&` : ''}from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&type=${type}`
  const [requests, builds] = await Promise.all([
    getJson(fetchImpl, q('requests'), token),
    getJson(fetchImpl, q('builds'), token),
  ])
  if (refusedBy([requests, builds])) {
    return {
      source: 'vercel',
      state: 'refused',
      detail:
        'Vercel refused the saved token for usage. Make one scoped to your team and save it below.',
      metrics: [],
      measured_at: null,
    }
  }
  if (!requests.ok && !builds.ok) {
    return {
      source: 'vercel',
      state: 'failed',
      detail: 'Vercel did not answer just now.',
      metrics: [],
      measured_at: null,
    }
  }
  return {
    source: 'vercel',
    state: 'ok',
    detail: 'From Vercel, the last 30 days.',
    metrics: shapeVercel(
      {
        requests: requests.ok ? requests.body : undefined,
        builds: builds.ok ? builds.body : undefined,
      },
      limits,
    ),
    measured_at: now.toISOString(),
  }
}

// ---------------------------------------------------------------------------------------------------- the cache

export interface Cached {
  readonly reading: unknown
  readonly measured_at: string
  readonly age_seconds: number
}

/** The smallest gap between two readings, even when someone asks for a fresh one: a Refresh button is not a hammer. */
export const MIN_REFRESH_SECONDS = 60

/** Whether a cached reading can be served instead of asking again. */
export function cacheServes(
  cached: Cached | undefined,
  minutes: number | undefined,
  fresh: boolean,
): boolean {
  if (cached === undefined) return false
  if (fresh) return cached.age_seconds < MIN_REFRESH_SECONDS
  return cached.age_seconds < (minutes ?? 10) * 60
}

/** A stored reading back as a panel, if it is one. */
export function panelFrom(v: unknown): Panel | null {
  if (
    !isRecord(v) ||
    (v.source !== 'supabase' && v.source !== 'vercel') ||
    !Array.isArray(v.metrics)
  )
    return null
  return v as unknown as Panel
}

export interface PanelDeps {
  /** The token for a service, read server-side, or '' when none is held. Never returned. */
  readonly token: (service: 'supabase' | 'vercel') => Promise<string>
  readonly fetch: Fetch
  /** Keep a reading (numbers and words) as the cache. */
  readonly put: (source: 'supabase' | 'vercel', panel: Panel) => Promise<void>
  readonly ref: string
  readonly now: Date
}

const MISSING: Record<'supabase' | 'vercel', string> = {
  supabase:
    'No Supabase access token is saved, so the services, disk, requests and advisors cannot be read. Make one at supabase.com/dashboard/account/tokens and save it below.',
  vercel:
    'No Vercel token is saved, so bandwidth, requests, function calls and builds cannot be read. Make one at vercel.com/account/settings/tokens and save it below.',
}

/**
 * The two API panels for the page: a cached reading while it is fresh, otherwise a new one, kept as the cache.
 * `base` is app.platform_health's answer (its `tokens`, `readings` and `limits`). A failed read falls back to the last
 * reading, marked stale, rather than to nothing.
 */
export async function assemblePanels(
  base: unknown,
  fresh: boolean,
  deps: PanelDeps,
): Promise<Panel[]> {
  const b = isRecord(base) ? base : {}
  const limits = (isRecord(b.limits) ? b.limits : {}) as Limits
  const tokens = isRecord(b.tokens) ? b.tokens : {}
  const readings = isRecord(b.readings) ? b.readings : {}
  const out: Panel[] = []
  for (const source of ['supabase', 'vercel'] as const) {
    const held = tokens[source] === true
    const c = readings[source]
    const cached: Cached | undefined =
      isRecord(c) && typeof c.measured_at === 'string' && num(c.age_seconds) !== null
        ? {
            reading: c.reading,
            measured_at: c.measured_at,
            age_seconds: num(c.age_seconds) as number,
          }
        : undefined
    const last = cached === undefined ? null : panelFrom(cached.reading)
    if (!held) {
      out.push({
        source,
        state: 'missing',
        detail: MISSING[source],
        metrics: [],
        measured_at: null,
      })
      continue
    }
    if (last !== null && cacheServes(cached, limits.api_cache_minutes, fresh)) {
      out.push(last)
      continue
    }
    const token = await deps.token(source).catch(() => '')
    if (token === '') {
      out.push({
        source,
        state: 'missing',
        detail: MISSING[source],
        metrics: [],
        measured_at: null,
      })
      continue
    }
    const panel =
      source === 'supabase'
        ? await readSupabase(deps.ref, token, deps.fetch, limits, deps.now)
        : await readVercel(token, deps.fetch, limits, deps.now)
    if (panel.state === 'ok') {
      await deps.put(source, panel).catch(() => undefined)
      out.push(panel)
    } else if (panel.state === 'failed' && last !== null) {
      out.push({
        ...last,
        state: 'stale',
        detail: `${panel.detail} These are the numbers from the last reading.`,
      })
    } else {
      out.push(panel)
    }
  }
  return out
}
