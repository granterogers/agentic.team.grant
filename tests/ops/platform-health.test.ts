/**
 * Platform health's API half (src/ops/platform-health.ts, ADR-0102): the levels, the shaping of each provider's answer,
 * the cache rule, and that no token ever reaches a reading.
 */
import { describe, expect, it } from 'vitest'
import {
  assemblePanels,
  cacheServes,
  type Limits,
  levelFor,
  MIN_REFRESH_SECONDS,
  type Panel,
  readSupabase,
  readVercel,
  rowsOf,
  shapeSupabase,
  shapeVercel,
  share,
  sumWhere,
  worst,
} from '../../src/ops/platform-health.ts'

/** The shape of platform.free_tier_limits as migration 1188 writes it. */
const LIMITS: Limits = {
  orange_percent: 70,
  red_percent: 85,
  api_cache_minutes: 10,
  vercel: {
    data_transfer_bytes: 100e9,
    edge_requests: 1e6,
    function_invocations: 1e6,
    function_gb_hours: 100,
  },
  supabase: { database_bytes: 500e6, storage_bytes: 1e9 },
}
const NOW = new Date('2026-12-11T12:00:00Z')
// A fabricated token of the right shape, built at run time so no token-shaped literal is ever committed (GitHub's push
// protection refuses one, fabricated or not).
const SECRET = ['sbp', '0123456789abcdef'.repeat(2) + '01234567'].join('_')
const VSECRET = 'vercelTokenValue0123456789'

describe('the level', () => {
  it('draws its lines at 70 and 85, inclusive', () => {
    expect(levelFor(69.9, 70, 85)).toBe('green')
    expect(levelFor(70, 70, 85)).toBe('orange')
    expect(levelFor(84.9, 70, 85)).toBe('orange')
    expect(levelFor(85, 70, 85)).toBe('red')
    expect(levelFor(120, 70, 85)).toBe('red')
  })
  it('is unknown, never green, without a number or a threshold', () => {
    expect(levelFor(null, 70, 85)).toBe('unknown')
    expect(levelFor(Number.NaN, 70, 85)).toBe('unknown')
    expect(levelFor(10, undefined, 85)).toBe('unknown')
  })
  it('takes the worst of several, unknown only when nothing is known', () => {
    expect(worst(['green', 'orange', 'unknown'])).toBe('orange')
    expect(worst(['green', 'red', 'orange'])).toBe('red')
    expect(worst(['unknown'])).toBe('unknown')
    expect(worst([])).toBe('unknown')
  })
  it('share: 856 MB of 1 GB is red with what to do; with no limit it cannot be judged', () => {
    const words = { fine: 'fine', full: (p: number) => `at ${String(p)}%`, fix: 'do this' }
    const m = share(
      { key: 's', group: 'supabase', name: 'S', unit: 'bytes', used: 856e6, limit: 1e9 },
      LIMITS,
      words,
    )
    expect([m.percent, m.level, m.says, m.fix]).toEqual([85.6, 'red', 'at 85.6%', 'do this'])
    const n = share(
      { key: 's', group: 'supabase', name: 'S', unit: 'bytes', used: 856e6, limit: undefined },
      LIMITS,
      words,
    )
    expect([n.level, n.fix]).toEqual(['unknown', null])
    const missing = share(
      { key: 's', group: 'supabase', name: 'S', unit: 'bytes', used: null, limit: 1e9 },
      LIMITS,
      words,
    )
    expect(missing.level).toBe('unknown')
    expect(missing.says).toMatch(/did not include/)
  })
})

describe('reading an answer', () => {
  it('finds the rows of a list, a data array, a total, or the answer itself', () => {
    expect(rowsOf([{ a: 1 }, 2])).toEqual([{ a: 1 }])
    expect(rowsOf({ data: [{ a: 1 }, { a: 2 }] })).toHaveLength(2)
    expect(rowsOf({ result: [{ a: 1 }] })).toHaveLength(1)
    expect(rowsOf({ total: { a: 3 } })).toEqual([{ a: 3 }])
    expect(rowsOf({ a: 4 })).toEqual([{ a: 4 }])
    expect(rowsOf(null)).toEqual([])
  })
  it('sums matching numeric fields and says null, not zero, when none matched', () => {
    const rows = [
      { x_count: 2, y: 5 },
      { x_count: '3', x_other: 'n/a' },
    ]
    expect(sumWhere(rows, /^x_count$/)).toBe(5)
    expect(sumWhere(rows, /^z$/)).toBeNull()
    expect(sumWhere([{ in_bytes: 1, out_bytes: 2 }], /bytes/, /^in/)).toBe(2)
  })
})

describe('Supabase', () => {
  const healthy = ['auth', 'db', 'realtime', 'rest', 'storage', 'pooler'].map((name) => ({
    name,
    healthy: true,
    status: 'ACTIVE_HEALTHY',
  }))
  it('shapes the five answers into services, disk, requests and advisors', () => {
    const ms = shapeSupabase(
      {
        project: { status: 'ACTIVE_HEALTHY' },
        health: healthy,
        disk: {
          timestamp: 'x',
          metrics: { fs_used_bytes: 666e6, fs_size_bytes: 2e9, fs_avail_bytes: 1.33e9 },
        },
        apiCounts: {
          result: [
            {
              timestamp: 'a',
              total_rest_requests: 10_000,
              total_auth_requests: 1000,
              total_storage_requests: 5000,
              total_realtime_requests: 0,
            },
            {
              timestamp: 'b',
              total_rest_requests: 4700,
              total_auth_requests: 700,
              total_storage_requests: 800,
              total_realtime_requests: 0,
            },
          ],
        },
        security: {
          lints: [
            ...Array.from({ length: 18 }, () => ({
              name: 'function_search_path_mutable',
              level: 'WARN',
            })),
            { name: 'extension_in_public', level: 'WARN' },
            { name: 'auth_leaked_password_protection', level: 'WARN' },
          ],
        },
        performance: {
          lints: Array.from({ length: 164 }, () => ({
            name: 'unindexed_foreign_keys',
            level: 'INFO',
          })),
        },
      },
      LIMITS,
    )
    const by = Object.fromEntries(ms.map((m) => [m.key, m]))
    expect(by.services?.level).toBe('green')
    expect(by.services?.says).toBe('All 6 services are healthy.')
    expect([by.disk?.used, by.disk?.limit, by.disk?.percent, by.disk?.level]).toEqual([
      666e6,
      2e9,
      33.3,
      'green',
    ])
    expect(by.api_requests?.used).toBe(22_200)
    expect(by.api_requests?.says).toMatch(/14\.7k data, 1,700 sign-in, 5,800 file/)
    expect(by.advisors?.level).toBe('orange')
    expect(by.advisors?.used).toBe(20)
    expect(by.advisors?.says).toMatch(/164 performance notes/)
  })
  it('a paused project, or one service not healthy, is red with what to do', () => {
    const paused = shapeSupabase({ project: { status: 'INACTIVE' }, health: healthy }, LIMITS)[0]
    expect([paused?.level, paused?.says]).toEqual([
      'red',
      'The project is paused, so nothing can reach it.',
    ])
    expect(paused?.fix).toMatch(/Restore the project/)
    const sick = shapeSupabase(
      {
        project: { status: 'ACTIVE_HEALTHY' },
        health: [...healthy.slice(1), { name: 'auth', healthy: false, status: 'UNHEALTHY' }],
      },
      LIMITS,
    )[0]
    expect(sick?.level).toBe('red')
    expect(sick?.says).toBe('Sign-in is not healthy (UNHEALTHY).')
  })
  it('a disk at 90% is red; a security ERROR is red', () => {
    const [disk] = shapeSupabase({ disk: { fs_used_bytes: 9e8, fs_size_bytes: 1e9 } }, LIMITS)
    expect(disk?.level).toBe('red')
    const [adv] = shapeSupabase(
      { security: { lints: [{ name: 'rls_disabled_in_public', level: 'ERROR' }] } },
      LIMITS,
    )
    expect(adv?.level).toBe('red')
  })
  it('an answer that is missing leaves its metric out rather than inventing one', () => {
    expect(shapeSupabase({}, LIMITS)).toEqual([])
  })
})

describe('Vercel', () => {
  it('sums 30 daily rows against the Hobby limits', () => {
    const day = {
      bandwidth_outgoing_bytes: 1.18e9 / 30,
      bandwidth_incoming_bytes: 5e9,
      request_hit_count: 2000,
      request_miss_count: 2433.33,
      function_invocation_successful_count: 120,
      function_invocation_error_count: 7.27,
      function_execution_successful_gb_hours: 0.13,
    }
    const ms = shapeVercel(
      {
        requests: { data: Array.from({ length: 30 }, () => day) },
        builds: { data: [{ build_completed_count: 116, build_build_seconds: 2040 }] },
      },
      LIMITS,
    )
    const by = Object.fromEntries(ms.map((m) => [m.key, m]))
    expect(Math.round((by.vercel_transfer?.used ?? 0) / 1e6)).toBe(1180)
    expect(by.vercel_transfer?.percent).toBe(1.2)
    expect(Math.round(by.vercel_requests?.used ?? 0)).toBe(133_000)
    expect(Math.round(by.vercel_invocations?.used ?? 0)).toBe(3818)
    expect(by.vercel_duration?.used).toBeCloseTo(3.9, 5)
    expect(ms.every((m) => m.level === 'green')).toBe(true)
    expect(by.vercel_builds?.says).toBe('116 builds, 34 build minutes.')
  })
  it('a named edge-request total wins over hit plus miss; 900k of 1M is red', () => {
    const [, req] = shapeVercel(
      { requests: { total: { edge_requests: 900_000, request_hit_count: 1 } } },
      LIMITS,
    )
    expect([req?.used, req?.level]).toEqual([900_000, 'red'])
  })
  it('a field Vercel did not give is unknown and says so, never zero', () => {
    const [transfer] = shapeVercel({ requests: { data: [{ something_else: 1 }] } }, LIMITS)
    expect([transfer?.used, transfer?.level]).toEqual([null, 'unknown'])
  })
})

/** A fetch that answers by URL and records what it was asked, with which header. */
function fakeFetch(answer: (url: string) => { status: number; body?: unknown }) {
  const asked: { url: string; auth: string }[] = []
  const f = async (url: string, init?: RequestInit): Promise<Response> => {
    asked.push({
      url,
      auth: String((init?.headers as Record<string, string> | undefined)?.Authorization ?? ''),
    })
    const a = answer(url)
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status })
  }
  return { f, asked }
}

describe('asking the APIs', () => {
  it('Supabase: six questions with the token in the header only; a refused token says to make a new one', async () => {
    const ok = fakeFetch((u) =>
      u.endsWith(
        '/health?services=auth&services=db&services=realtime&services=rest&services=storage&services=pooler',
      )
        ? { status: 200, body: [{ name: 'db', healthy: true }] }
        : { status: 200, body: { status: 'ACTIVE_HEALTHY' } },
    )
    const p = await readSupabase('abcdefghijklmnopqrst', SECRET, ok.f, LIMITS, NOW)
    expect(p.state).toBe('ok')
    expect(ok.asked).toHaveLength(6)
    expect(ok.asked.every((a) => a.auth === `Bearer ${SECRET}` && !a.url.includes(SECRET))).toBe(
      true,
    )
    expect(JSON.stringify(p)).not.toContain(SECRET)
    const no = fakeFetch(() => ({ status: 401 }))
    const r = await readSupabase('abcdefghijklmnopqrst', SECRET, no.f, LIMITS, NOW)
    expect(r.state).toBe('refused')
    expect(r.detail).toMatch(/supabase\.com\/dashboard\/account\/tokens/)
    const bad = await readSupabase('../x', SECRET, no.f, LIMITS, NOW)
    expect(bad.state).toBe('failed')
  })
  it('Vercel: finds the default team, asks for 30 days of requests and builds', async () => {
    const v = fakeFetch((u) =>
      u.endsWith('/v2/user')
        ? { status: 200, body: { user: { defaultTeamId: 'team_abc' } } }
        : { status: 200, body: { data: [{ request_hit_count: 10, build_completed_count: 2 }] } },
    )
    const p = await readVercel(VSECRET, v.f, LIMITS, NOW)
    expect(p.state).toBe('ok')
    const usage = v.asked.filter((a) => a.url.includes('/v2/usage'))
    expect(usage.map((a) => new URL(a.url).searchParams.get('type')).sort()).toEqual([
      'builds',
      'requests',
    ])
    expect(usage.every((a) => new URL(a.url).searchParams.get('teamId') === 'team_abc')).toBe(true)
    expect(new URL(usage[0]?.url ?? '').searchParams.get('from')).toBe('2026-11-11T12:00:00.000Z')
    expect(JSON.stringify(p)).not.toContain(VSECRET)
    const refused = await readVercel(VSECRET, fakeFetch(() => ({ status: 403 })).f, LIMITS, NOW)
    expect(refused.state).toBe('refused')
  })
})

describe('the cache', () => {
  it('serves a reading for ten minutes; a fresh request still waits a minute', () => {
    const c = (age: number) => ({ reading: {}, measured_at: 'x', age_seconds: age })
    expect(cacheServes(c(599), 10, false)).toBe(true)
    expect(cacheServes(c(600), 10, false)).toBe(false)
    expect(cacheServes(c(MIN_REFRESH_SECONDS - 1), 10, true)).toBe(true)
    expect(cacheServes(c(MIN_REFRESH_SECONDS), 10, true)).toBe(false)
    expect(cacheServes(undefined, 10, false)).toBe(false)
  })

  const panel = (source: 'supabase' | 'vercel'): Panel => ({
    source,
    state: 'ok',
    detail: 'cached',
    metrics: [],
    measured_at: 'then',
  })
  const deps = (over: Partial<Parameters<typeof assemblePanels>[2]> = {}) => {
    const put: string[] = []
    const tokenAsked: string[] = []
    return {
      put,
      tokenAsked,
      deps: {
        token: async (s: 'supabase' | 'vercel') => {
          tokenAsked.push(s)
          return s === 'supabase' ? SECRET : VSECRET
        },
        fetch: fakeFetch(() => ({
          status: 200,
          body: { status: 'ACTIVE_HEALTHY', data: [{ request_hit_count: 1 }] },
        })).f,
        put: async (s: 'supabase' | 'vercel', p: Panel) => {
          put.push(`${s}:${JSON.stringify(p)}`)
        },
        ref: 'abcdefghijklmnopqrst',
        now: NOW,
        ...over,
      },
    }
  }

  it('a fresh cached reading is served and no token is read', async () => {
    const d = deps()
    const base = {
      limits: LIMITS,
      tokens: { supabase: true, vercel: true },
      readings: {
        supabase: { reading: panel('supabase'), measured_at: 'then', age_seconds: 30 },
        vercel: { reading: panel('vercel'), measured_at: 'then', age_seconds: 30 },
      },
    }
    const out = await assemblePanels(base, false, d.deps)
    expect(out.map((p) => p.detail)).toEqual(['cached', 'cached'])
    expect(d.tokenAsked).toEqual([])
  })
  it('an old reading is replaced and the new one kept, without the token in it', async () => {
    const d = deps()
    const base = {
      limits: LIMITS,
      tokens: { supabase: true, vercel: true },
      readings: { supabase: { reading: panel('supabase'), measured_at: 'then', age_seconds: 900 } },
    }
    const out = await assemblePanels(base, false, d.deps)
    expect(out.map((p) => p.state)).toEqual(['ok', 'ok'])
    expect(d.put).toHaveLength(2)
    expect(d.put.join('')).not.toContain(SECRET)
    expect(d.put.join('')).not.toContain(VSECRET)
  })
  it('a missing token says what is missing and asks nothing', async () => {
    const d = deps()
    const out = await assemblePanels(
      { limits: LIMITS, tokens: { supabase: false, vercel: false }, readings: {} },
      false,
      d.deps,
    )
    expect(out.map((p) => p.state)).toEqual(['missing', 'missing'])
    expect(out[1]?.detail).toMatch(/No Vercel token is saved/)
    expect(d.tokenAsked).toEqual([])
  })
  it('a failed read falls back to the last reading, marked stale', async () => {
    const d = deps({ fetch: fakeFetch(() => ({ status: 500 })).f })
    const base = {
      limits: LIMITS,
      tokens: { supabase: true, vercel: false },
      readings: {
        supabase: {
          reading: { ...panel('supabase'), metrics: [{ key: 'disk' }] },
          measured_at: 'then',
          age_seconds: 9000,
        },
      },
    }
    const [s] = await assemblePanels(base, false, d.deps)
    expect(s?.state).toBe('stale')
    expect(s?.detail).toMatch(/last reading/)
    expect(d.put).toEqual([])
  })
})
