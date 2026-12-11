/**
 * 1192 (ADR-0105): the TEST office has full abilities while the owner's switch is on; no other office ever does.
 *
 * The code-side decision (`fullAbilitiesLet`) and its three call sites: the worker's containment for outward job kinds
 * (NotebookLM, mail, Slack, Drive, calendar ...), web.research and the plan's web.search. The database's answer
 * (`app.job_has_full_abilities`) is necessary and NOT sufficient: the job's own office must be the TEST office, read in
 * the same statement. The real SQL is proved on the replica by scripts/isolated/test-office-full-abilities-1192.ts.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { SqlExecutor } from '../../src/db/executor.ts'
import { containmentRefusal } from '../../src/jobs/containment.ts'
import {
  fullAbilitiesLet,
  fullAbilitiesSql,
  hasFullAbilities,
} from '../../src/jobs/full-abilities.ts'

const TEST = '11111111-1111-4111-8111-111111111111'
const GRANT = '22222222-2222-4222-8222-222222222222'
const JOB = '00000000-0000-0000-0000-0000000000aa'

describe('fullAbilitiesLet: the decision', () => {
  it('yes only for a plain true AND a job whose office is the TEST office', () => {
    expect(fullAbilitiesLet({ full: true, testOffice: TEST, office: TEST })).toBe(true)
    expect(fullAbilitiesLet({ full: true, testOffice: TEST, office: TEST.toUpperCase() })).toBe(
      true,
    )
  })
  it("never for another office's job, even when the database says true", () => {
    expect(fullAbilitiesLet({ full: true, testOffice: TEST, office: GRANT })).toBe(false)
  })
  it('never with the switch off, or an answer that is not a plain true', () => {
    for (const full of [false, null, undefined, 'true', 1, {}]) {
      expect(fullAbilitiesLet({ full, testOffice: TEST, office: TEST })).toBe(false)
    }
  })
  it('never without a TEST office, a job office, or with ids that are not ids', () => {
    expect(fullAbilitiesLet({ full: true, testOffice: null, office: TEST })).toBe(false)
    expect(fullAbilitiesLet({ full: true, testOffice: TEST, office: null })).toBe(false)
    expect(fullAbilitiesLet({ full: true, testOffice: 'x', office: 'x' })).toBe(false)
    expect(fullAbilitiesLet({ full: true, testOffice: '', office: '' })).toBe(false)
    expect(fullAbilitiesLet(undefined)).toBe(false)
  })
  it('reads the switch, the TEST office and the job office in one statement, keyed by the job', () => {
    const sql = fullAbilitiesSql(JOB)
    expect(sql).toMatch(/app\.job_has_full_abilities\('0{8}-0{4}-0{4}-0{4}-0{10}aa'::uuid\)/)
    expect(sql).toMatch(/app\.test_office\(\)::text/)
    expect(sql).toMatch(/select j\.office_id::text from public\.jobs j where j\.job_id = /)
    expect(fullAbilitiesSql("x'; drop table t; --")).not.toMatch(/'x'; drop/)
  })
})

describe('hasFullAbilities: anything unreadable is a no', () => {
  const db = (rows: unknown[] | Error): SqlExecutor =>
    ({
      execute: async () => {
        if (rows instanceof Error) throw rows
        return { rows }
      },
    }) as unknown as SqlExecutor
  it('true only from the full answer', async () => {
    expect(await hasFullAbilities(db([{ full: true, testOffice: TEST, office: TEST }]), JOB)).toBe(
      true,
    )
  })
  it('false on an error (a database without 1192), no row, or a job id that is not an id', async () => {
    expect(
      await hasFullAbilities(
        db(new Error('function app.job_has_full_abilities(uuid) does not exist')),
        JOB,
      ),
    ).toBe(false)
    expect(await hasFullAbilities(db([]), JOB)).toBe(false)
    expect(await hasFullAbilities(db([{ full: true, testOffice: TEST, office: TEST }]), 'j1')).toBe(
      false,
    )
  })
})

/*
  A database for the worker's containment: the first statement is the origin question, the second the full-abilities
  one (asked only when the origin would be refused).
*/
const containmentDb = (
  origin: unknown,
  full: { full?: unknown; testOffice?: unknown; office?: unknown } | Error,
  seen: string[] = [],
): SqlExecutor =>
  ({
    execute: async (sql: string) => {
      seen.push(sql)
      if (/app\.job_origin/.test(sql)) return { rows: [{ o: origin, known: true }] }
      if (/app\.job_has_full_abilities/.test(sql)) {
        if (full instanceof Error) throw full
        return { rows: [full] }
      }
      return { rows: [] }
    },
  }) as unknown as SqlExecutor

const job = (kind: string) => ({ jobId: JOB, kind })
const OUTWARD = [
  'notebook.push_document',
  'notebook.add_source',
  'notebook.generate',
  'office.execute_plan',
  'office.provision_channels',
  'office.offsite_backup',
  'google.write_calendar_tasks',
  'office.vault_export',
]

describe('the worker: outward kinds in the TEST office, while the switch is on', () => {
  it('harness and unattributed work of the TEST office passes, for every outward kind', async () => {
    for (const kind of OUTWARD) {
      for (const origin of ['harness', 'unknown']) {
        expect(
          await containmentRefusal(
            containmentDb(origin, { full: true, testOffice: TEST, office: TEST }),
            job(kind),
          ),
        ).toBeNull()
      }
    }
  })
  it("Grant's office stays contained even if the database said true", async () => {
    expect(
      await containmentRefusal(
        containmentDb('harness', { full: true, testOffice: TEST, office: GRANT }),
        job('notebook.push_document'),
      ),
    ).toBe('contained: harness work may not write to NotebookLM')
  })
  it('the switch off restores containment exactly', async () => {
    expect(
      await containmentRefusal(
        containmentDb('harness', { full: false, testOffice: TEST, office: TEST }),
        job('notebook.push_document'),
      ),
    ).toBe('contained: harness work may not write to NotebookLM')
    expect(
      await containmentRefusal(
        containmentDb('unknown', { full: false, testOffice: TEST, office: TEST }),
        job('office.provision_channels'),
      ),
    ).toMatch(
      /^contained: no production door or office process made this work, so it may not write to Slack$/,
    )
  })
  it('an error asking the switch is a refusal, not a yes', async () => {
    expect(
      await containmentRefusal(
        containmentDb('harness', new Error('down')),
        job('notebook.generate'),
      ),
    ).toMatch(/^contained: harness work/)
  })
  it('an origin that cannot be established is still refused, and the switch is not even asked', async () => {
    const seen: string[] = []
    expect(
      await containmentRefusal(
        containmentDb('a word nobody knows', { full: true, testOffice: TEST, office: TEST }, seen),
        job('notebook.generate'),
      ),
    ).toMatch(/could not establish/)
    expect(seen.some((s) => /job_has_full_abilities/.test(s))).toBe(false)
  })
  it('trusted work never asks the switch (nothing changes for real work)', async () => {
    const seen: string[] = []
    expect(
      await containmentRefusal(
        containmentDb('trusted', { full: false, testOffice: TEST, office: GRANT }, seen),
        job('notebook.generate'),
      ),
    ).toBeNull()
    expect(seen.some((s) => /job_has_full_abilities/.test(s))).toBe(false)
  })
})

describe('the two web-search doors ask the same decision, after the harness predicate and before the search', () => {
  for (const [file, search] of [
    ['src/handlers/web-research.ts', 'provider.search('],
    ['src/agents/perform.ts', 'provider.search(question, WEB_RESULTS)'],
  ] as const) {
    it(file, () => {
      const src = readFileSync(file, 'utf8')
      const harness = src.indexOf('app.harness_browsing(')
      const full = src.indexOf('hasFullAbilities(db, ')
      expect(harness).toBeGreaterThan(0)
      expect(full).toBeGreaterThan(harness)
      expect(full).toBeLessThan(src.indexOf(search))
    })
  }
})
