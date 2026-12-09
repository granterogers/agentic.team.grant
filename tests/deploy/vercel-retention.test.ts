/**
 * #427, item 4: the deletion-candidate rule (live deployment, newest 15 production, anything inside seven days, every
 * deployment docs/ops/deployment-state.json names) and the storage guard. The controls build the lists a bug would produce
 * and require `assertSafe` to refuse them; a check that has only been shown good lists proves nothing.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  assertSafe,
  CSV_HEADER,
  classify,
  DEFAULT_MAX_BUNDLE_BYTES,
  DEFAULT_RULE,
  type DeploymentRow,
  deletionList,
  plan,
  planDigest,
  type Rule,
  STATE_FILE,
  STATE_REASON,
  STORAGE_LIMIT_BYTES,
  stateKeepFrom,
  storageReport,
  toCsv,
  totals,
} from '../../scripts/deploy/lib/vercel-retention.ts'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 9, 15)
const MIB = 2 ** 20

const row = (n: number, over: Partial<DeploymentRow> = {}): DeploymentRow => ({
  id: `dpl_${String(n).padStart(4, '0')}abcdefgh`,
  url: `https://ai-team-n${String(n)}-agentic-team-grant.vercel.app`,
  created: NOW - n * 3_600_000,
  target: 'production',
  state: 'READY',
  bundles: 2,
  bytes: 43 * MIB,
  largestBundle: 21.5 * MIB,
  aliases: [],
  docRefs: [],
  experiment: null,
  ...over,
})
const id = (n: number): string => `dpl_${String(n).padStart(4, '0')}abcdefgh`

// Rows a day apart: 0 is newest; ids 0..7 are inside seven days.
const daily = (n: number, over: Partial<DeploymentRow> = {}): DeploymentRow =>
  row(n, { created: NOW - n * DAY, ...over })

/** A deployment record naming one deployment that is not in any fixture, so the record is "read" but protects nothing. */
const UNRELATED_STATE = JSON.stringify({
  components: { page: { deployment: 'dpl_unrelatedXXXXXXXX' } },
})

const rule = (liveId: string, extra: string[] = [], stateText = UNRELATED_STATE): Rule => ({
  liveId,
  now: NOW,
  ...DEFAULT_RULE,
  extraKeep: new Set(extra),
  stateKeep: stateKeepFrom(stateText),
})

const forty = (): DeploymentRow[] =>
  Array.from({ length: 40 }, (_, i) => daily(i, { aliases: i === 0 ? ['live.example'] : [] }))

describe('deletion candidates', () => {
  const rows = forty()
  const r = rule(id(0))
  const decisions = classify(rows, r)
  const by = (k: number) => decisions.find((d) => d.id === id(k))

  it('keeps the live deployment', () => {
    expect(by(0)?.action).toBe('KEEP')
    expect(by(0)?.keepReasons).toContain('live production deployment')
  })

  it('keeps the newest 15 production deployments whatever their age, and the seven-day window', () => {
    for (let i = 0; i < 15; i += 1) expect(by(i)?.action).toBe('KEEP')
    expect(by(14)?.keepReasons).toContain('newest 15 production')
    expect(by(7)?.keepReasons.join(' ')).toContain('7-day window')
    expect(by(15)?.action).toBe('DELETE')
    expect(decisions.filter((d) => d.action === 'KEEP')).toHaveLength(15)
    expect(decisions.filter((d) => d.action === 'DELETE')).toHaveLength(25)
  })

  it('keeps ANYTHING inside seven days: previews, failed builds and experiments too', () => {
    const recent = [
      ...forty(),
      daily(2, { id: 'dpl_previewRECENTxx', target: 'preview', experiment: 'e1' }),
      daily(6, { id: 'dpl_failedRECENTxxx', state: 'ERROR', bundles: 0, bytes: 0 }),
    ]
    const out = classify(recent, r)
    expect(out.find((d) => d.id === 'dpl_previewRECENTxx')?.action).toBe('KEEP')
    expect(out.find((d) => d.id === 'dpl_failedRECENTxxx')?.action).toBe('KEEP')
  })

  it('keeps a recent production deployment even when it is not among the newest 15', () => {
    const burst = Array.from({ length: 30 }, (_, i) =>
      row(i, { aliases: i === 0 ? ['live.example'] : [] }),
    )
    const out = classify(burst, rule(id(0)))
    expect(out.every((d) => d.action === 'KEEP')).toBe(true)
    expect(out[29]?.keepReasons.join(' ')).toContain('window')
  })

  it('counts the newest 15 over every production deployment AND over the READY ones, keeping both', () => {
    // 15 failed production deployments between 8 and 22 days old, then ready ones: the failed ones are the newest 15
    // production of any state, and the ready ones from 23 days on are the newest 15 READY.
    const rows2 = [
      daily(0, { aliases: ['live.example'] }),
      ...Array.from({ length: 15 }, (_, i) =>
        daily(8 + i, { state: 'ERROR', bundles: 0, bytes: 0 }),
      ),
      ...Array.from({ length: 20 }, (_, i) => daily(23 + i)),
    ]
    const out = classify(rows2, rule(id(0)))
    expect(out.find((d) => d.id === id(8))?.action).toBe('KEEP') // newest production of any state
    expect(out.find((d) => d.id === id(36))?.action).toBe('KEEP') // 14th newest READY (0 is the 1st)
    expect(out.find((d) => d.id === id(37))?.action).toBe('DELETE')
  })

  it('deletes old previews and failed builds unless something keeps them', () => {
    const old = [
      ...forty(),
      daily(50, { id: 'dpl_previewOLDxxxxx', target: 'preview', experiment: 'e1' }),
      daily(51, {
        id: 'dpl_failedOLDxxxxxx',
        target: 'preview',
        state: 'ERROR',
        bundles: 0,
        bytes: 0,
      }),
      daily(52, { id: 'dpl_reviewOLDxxxxxx', target: 'preview', aliases: ['review.example'] }),
    ]
    const out = classify(old, r)
    const of = (k: string) => out.find((d) => d.id === k)
    expect(of('dpl_previewOLDxxxxx')?.action).toBe('DELETE')
    expect(of('dpl_previewOLDxxxxx')?.deleteReasons.join(' ')).toContain('experiment e1')
    expect(of('dpl_failedOLDxxxxxx')?.deleteReasons.join(' ')).toContain('did not build (ERROR)')
    expect(of('dpl_reviewOLDxxxxxx')?.action).toBe('KEEP')
  })

  it('honours a name kept on review', () => {
    const out = classify(rows, rule(id(0), [id(30)]))
    expect(out.find((d) => d.id === id(30))?.action).toBe('KEEP')
  })

  it('totals add up and report the share of bytes', () => {
    const t = totals(decisions)
    expect(t.keep.deployments + t.delete.deployments).toBe(t.total.deployments)
    expect(t.keep.bytes + t.delete.bytes).toBe(t.total.bytes)
    expect(t.deleteShareOfBytes).toBeCloseTo(25 / 40, 5)
  })

  it('names deletion candidates that a document refers to', () => {
    const withRef = rows.map((d, i) => (i === 20 ? { ...d, docRefs: ['docs/x.md'] } : d))
    expect(totals(classify(withRef, r)).deleteWithDocRefs).toEqual([id(20)])
  })

  it('accepts a list built by the rule', () => {
    expect(() => assertSafe(decisions, r)).not.toThrow()
  })

  it('writes one CSV row per deployment, with the documented columns', () => {
    const lines = toCsv(decisions).trim().split('\n')
    expect(lines).toHaveLength(41)
    expect(lines[0]).toBe(CSV_HEADER.join(','))
    expect(lines[1]).toContain(id(0))
  })
})

describe('the deployment record keeps what it names (docs/ops/deployment-state.json)', () => {
  const state = JSON.stringify({
    components: {
      page: {
        deployment: id(30),
        deploymentNote: `deploy:hq from abc (0.1.0): ai-team-n31-agentic-team-grant.vercel.app, build READY`,
      },
      v1Release: { rollback: `page ${id(32)}; promote it to roll back` },
    },
  })

  it('reads every deployment id and deployment hostname in the record', () => {
    const k = stateKeepFrom(state)
    expect([...k.ids].sort()).toEqual([id(30), id(32)])
    expect([...k.hosts]).toEqual(['ai-team-n31-agentic-team-grant.vercel.app'])
  })

  it('keeps a deployment the record names by id, by hostname, or as a rollback point, however old', () => {
    const out = classify(forty(), rule(id(0), [], state))
    for (const k of [30, 31, 32]) {
      const d = out.find((x) => x.id === id(k))
      expect(d?.action, String(k)).toBe('KEEP')
      expect(d?.keepReasons, String(k)).toContain(STATE_REASON)
    }
    expect(out.find((x) => x.id === id(33))?.action).toBe('DELETE')
  })

  it('refuses a plan that deletes a deployment the record names (by id and by hostname)', () => {
    const good = classify(forty(), rule(id(0), [], state))
    for (const k of [30, 31]) {
      const bad = good.map((d) => (d.id === id(k) ? { ...d, action: 'DELETE' as const } : d))
      expect(() => assertSafe(bad, rule(id(0), [], state)), String(k)).toThrow(
        /deployment-state\.json .*marked DELETE/,
      )
    }
  })

  it('refuses a plan made from a list computed WITHOUT the record (a skipped or failed read)', () => {
    const withoutRecord = classify(forty(), rule(id(0)))
    expect(withoutRecord.find((d) => d.id === id(30))?.action).toBe('DELETE')
    expect(() => assertSafe(withoutRecord, rule(id(0), [], state))).toThrow(
      /deployment-state\.json/,
    )
  })

  it('refuses to plan at all when the record named nothing (unreadable or empty)', () => {
    const good = classify(forty(), rule(id(0)))
    expect(() => assertSafe(good, rule(id(0), [], ''))).toThrow(/named no deployment/)
    expect(() => plan({ rows: forty(), liveId: id(0), now: NOW, stateText: '{}' })).toThrow(
      /named no deployment/,
    )
  })

  it('the real record names deployments, including the current page deployment', () => {
    const text = readFileSync(STATE_FILE, 'utf8')
    const k = stateKeepFrom(text)
    expect(k.ids.size).toBeGreaterThan(5)
    expect(k.hosts.size).toBeGreaterThan(5)
    const page = (JSON.parse(text) as { components: { page: { deployment: string } } }).components
      .page.deployment
    expect(k.ids.has(page)).toBe(true)
  })
})

describe('assertSafe can fail (controls)', () => {
  const rows = forty()
  const r = rule(id(0))
  const good = classify(rows, r)
  const flip = (k: number, to: 'KEEP' | 'DELETE') =>
    good.map((d) => (d.id === id(k) ? { ...d, action: to } : d))

  it('refuses a list that deletes the live deployment', () => {
    expect(() => assertSafe(flip(0, 'DELETE'), r)).toThrow(/live deployment is marked DELETE/)
  })

  it('refuses a list that deletes an aliased deployment', () => {
    const aliased = good.map((d) =>
      d.id === id(30) ? { ...d, aliases: ['a.example'], action: 'DELETE' as const } : d,
    )
    expect(() => assertSafe(aliased, r)).toThrow(/holds a live alias/)
  })

  it('refuses a list that deletes one of the newest 15', () => {
    expect(() => assertSafe(flip(10, 'DELETE'), r)).toThrow(/newest 15/)
  })

  it('refuses a list that deletes a deployment inside the window, of any kind', () => {
    const recentPreview = classify(
      [...rows, daily(3, { id: 'dpl_previewRECENTxx', target: 'preview' })],
      r,
    )
    const bad = recentPreview.map((d) =>
      d.id === 'dpl_previewRECENTxx' ? { ...d, action: 'DELETE' as const } : d,
    )
    expect(() => assertSafe(bad, r)).toThrow(/window/)
  })

  it('refuses a list that deletes a name kept on review', () => {
    const named = rule(id(0), [id(30)])
    const bad = classify(rows, rule(id(0))) // computed WITHOUT the override, so 30 is DELETE
    expect(() => assertSafe(bad, named)).toThrow(/named to keep/)
  })

  it('refuses an inventory that does not contain the live deployment', () => {
    expect(() => assertSafe(good.slice(1), r)).toThrow(/not in the inventory/)
  })

  it('refuses a duplicated id', () => {
    expect(() => assertSafe([...good, good[1] as (typeof good)[number]], r)).toThrow(/twice/)
  })
})

describe('the plan digest ties a deletion to the list a person reviewed', () => {
  const r = rule(id(0))
  const decisions = classify(forty(), r)
  it('is the same for the same list in any order, and changes when the list changes', () => {
    expect(planDigest([...decisions].reverse())).toBe(planDigest(decisions))
    const oneMoreKept = classify(forty(), rule(id(0), [id(39)]))
    expect(planDigest(oneMoreKept)).not.toBe(planDigest(decisions))
    expect(planDigest(decisions)).toMatch(/^[0-9a-f]{16}$/)
  })
  it('lists the deletions newest first, and only deletions', () => {
    const list = deletionList(decisions)
    expect(list.every((d) => d.action === 'DELETE')).toBe(true)
    expect(list[0]?.id).toBe(id(15))
  })
})

describe('the storage guard', () => {
  it('reports retained bytes against the 10 GB allowance, and passes under both limits', () => {
    const rows = [row(0, { bytes: 3e9, largestBundle: 17 * MIB }), row(1, { bytes: 1e9 })]
    const rep = storageReport(rows, id(0))
    expect(STORAGE_LIMIT_BYTES).toBe(10e9)
    expect(rep.retainedBytes).toBe(4e9)
    expect(rep.share).toBeCloseTo(0.4, 5)
    expect(rep.live).toEqual({ id: id(0), bundles: 2, largestBundle: 17 * MIB })
    expect(rep.problems).toEqual([])
  })
  it('fails at 75% of the allowance', () => {
    const rep = storageReport([row(0, { bytes: 7.5e9, largestBundle: 17 * MIB })], id(0))
    expect(rep.problems.join(' ')).toMatch(/75\.0% of the allowance/)
  })
  it("fails when the live deployment's largest bundle passes the ceiling (the site back in the bundle)", () => {
    const rep = storageReport([row(0, { bytes: 1e9, largestBundle: 21.49 * MIB })], id(0))
    expect(DEFAULT_MAX_BUNDLE_BYTES).toBe(20 * MIB)
    expect(rep.problems.join(' ')).toMatch(/largest function bundle is 21\.49 MiB/)
  })
  it('fails when the live deployment is not in the inventory', () => {
    expect(storageReport([row(1)], id(0)).problems).toEqual([
      'the live deployment is not in the inventory',
    ])
  })
  it('takes its limits from the caller', () => {
    const rep = storageReport([row(0, { bytes: 1e9, largestBundle: 17 * MIB })], id(0), {
      maxShare: 0.05,
      maxBundleBytes: 10 * MIB,
    })
    expect(rep.problems).toHaveLength(2)
  })
})

// ---- the two commands -------------------------------------------------------------------------------------------------

const read = (p: string): string => readFileSync(p, 'utf8')

describe('check:vercel-storage is read-only; purge:vercel-deployments is gated, checked and confirmed', () => {
  const check = read('scripts/check-vercel-storage.ts')
  const inventory = read('scripts/deploy/lib/vercel-inventory.ts')
  const purge = read('scripts/maintenance/purge-vercel-deployments.ts')
  const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> }

  it('both are npm commands', () => {
    expect(pkg.scripts['check:vercel-storage']).toBe('tsx scripts/check-vercel-storage.ts')
    expect(pkg.scripts['purge:vercel-deployments']).toBe(
      'tsx scripts/maintenance/purge-vercel-deployments.ts',
    )
  })

  it('the check and the inventory it reads never send anything but a GET', () => {
    for (const src of [check, inventory]) {
      expect(src).not.toMatch(/method:\s*'(POST|PUT|PATCH|DELETE)'/)
      expect(src).not.toMatch(/'DELETE'/)
    }
    expect(check.split('\n').find((l) => l.startsWith('import'))).toBe(
      "import '../src/safety/require-production-checks.ts'",
    )
  })

  it('the delete command opens with the write gate, re-runs assertSafe, and refuses without the reviewed digest', () => {
    expect(purge.split('\n').find((l) => l.startsWith('import'))).toBe(
      "import '../../src/safety/require-production-writes.ts'",
    )
    const del = purge.indexOf("method: 'DELETE'")
    expect(del).toBeGreaterThan(0)
    for (const guard of [
      'assertSafe(decisions, rule)',
      'if (!doDelete)',
      'if (confirm !== digest)',
      "current?.action !== 'DELETE' || d.id === inventory.liveId",
    ]) {
      expect(purge.indexOf(guard), guard).toBeGreaterThan(0)
      expect(purge.indexOf(guard), guard).toBeLessThan(del)
    }
    expect(purge).toContain("process.argv.includes('--delete')")
    expect(purge).toContain("if (arg('now') !== undefined)")
  })
})
