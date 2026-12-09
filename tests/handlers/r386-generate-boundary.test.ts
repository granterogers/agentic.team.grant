/**
 * #386: a notebook generation is decided by the one boundary, `app.authorize_effect`, not by a third "approved?" test.
 *
 * `mayGenerate` (src/handlers/generate-gate.ts) asks `mayAct` about exactly this generation - the tool `notebook.write`
 * and the fingerprint of the project, notebook, kind and instructions - with `alwaysAsk`, because a generation always
 * waits for his yes to exactly that request (0083). Driven here against a stub database whose `authorize_effect` and
 * `action_answer` answer what each test says, so the properties are about the code on this side of the boundary:
 *
 *   - a turn nobody asked for, with no yes, ASKS (and so generates nothing);
 *   - a No he already gave REFUSES and asks nothing;
 *   - his yes to exactly this fingerprint, on the job that asked, PROCEEDS - and a yes to a different request does not;
 *   - his own direct request still asks (a request is not a yes to spend the allowance), and a No he gave on an earlier
 *     turn does not silence a request he has just made himself;
 *   - a dial that says act, or a standing yes, does not skip the question (`alwaysAsk` only narrows);
 *   - `alwaysAsk` never turns an `ask` or a `refuse` into a `proceed`.
 *
 * The SQL policy itself (the dial, "a person asked", the remembered No) is proved on the replica by
 * scripts/isolated/r386-generate-boundary.ts, which drives the real handler.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { mayAct } from '../../src/agents/approval.ts'
import type { SqlExecutor } from '../../src/db/executor.ts'
import { GENERATE_TOOL, GENERATION_WAITS, mayGenerate } from '../../src/handlers/generate-gate.ts'
import type { Job } from '../../src/jobs/worker.ts'

const PROJECT = '11111111-1111-4111-8111-111111111111'
const CHILD = '44444444-4444-4444-8444-444444444444'
const ASKING = '33333333-3333-4333-8333-333333333333'
const FP = 'a'.repeat(64)
const OTHER_FP = 'b'.repeat(64)

const job: Job = {
  jobId: CHILD,
  kind: 'notebook.generate',
  correlationId: 'c-386',
  projectId: PROJECT,
  idempotencyKey: 'k-386-000',
  attempt: 1,
}

type Raw = Record<string, unknown>
const ASK: Raw = { verdict: 'ask', action_level: 2, because: 'It proposes; you decide.' }
const ASKED_FOR: Raw = {
  verdict: 'proceed',
  action_level: 2,
  asked_for: true,
  because: 'You asked for this, so it does not stop to ask you again.',
}
const DIAL_ACT: Raw = {
  verdict: 'proceed',
  action_level: 2,
  because: 'It acts, including outward.',
}
const STANDING: Raw = {
  verdict: 'proceed',
  action_level: 2,
  standing: { id: 's-1', scope: 'everywhere', reason: 'from now on', since: '', until: null },
  because: 'You said not to ask again about notebook.write: from now on',
}
const APPROVED: Raw = {
  verdict: 'proceed',
  approved: true,
  action_level: 2,
  because: 'You said yes to exactly this.',
}
const REMEMBERED_NO: Raw = {
  verdict: 'refuse',
  declined: true,
  remembered: true,
  reason: 'declined_before',
  because: 'You said no to this on 3 Dec, so it stays no until 2 Jan unless you say otherwise.',
}
const OBSERVE: Raw = {
  verdict: 'refuse',
  action_level: 2,
  because: 'Nothing leaves the building.',
}

const arg = (sql: string, name: string): string | null =>
  new RegExp(`${name} => '([^']*)'`).exec(sql)?.[1] ?? null

interface Asked {
  readonly tool: string | null
  readonly job: string | null
  readonly asked: string | null
  readonly fingerprint: string | null
}

/**
 * The stub office. `decide` is the policy's answer about one job; `yes` names the (job, fingerprint) pairs he has said
 * yes to, which is what `app.action_answer` reads.
 */
const office = (
  decide: (a: Asked) => Raw,
  opts: { parent?: string | null; yes?: readonly (readonly [string, string])[] } = {},
) => {
  const policy: Asked[] = []
  const answersRead: string[] = []
  const db: SqlExecutor = {
    kind: 'stub-office-386',
    execute: async (sql: string) => {
      if (sql.includes('app.authorize_effect(')) {
        const a: Asked = {
          tool: arg(sql, 'p_tool'),
          job: arg(sql, 'p_job'),
          asked: arg(sql, 'p_asked_job'),
          fingerprint: arg(sql, 'p_fingerprint'),
        }
        policy.push(a)
        return { rows: [{ d: decide(a) }] }
      }
      if (sql.includes('app.action_answer(')) {
        const m = /app\.action_answer\('([^']+)'::uuid, '([^']+)'/.exec(sql)
        answersRead.push(sql)
        const said = (opts.yes ?? []).some(([j, f]) => j === m?.[1] && f === m?.[2])
        return { rows: [{ a: said ? 'yes' : null }] }
      }
      if (sql.includes('parent_job_id::text as p')) {
        return { rows: [{ p: opts.parent === undefined ? ASKING : opts.parent }] }
      }
      // The backup-model trace: no fallback served this turn.
      if (sql.includes('job_traces')) return { rows: [{ f: false }] }
      return { rows: [] }
    },
  } as unknown as SqlExecutor
  return { db, policy, answersRead }
}

describe('R386: notebook.generate is decided by app.authorize_effect', () => {
  it('R386_generate_a: a turn nobody asked for, with no yes, asks - and the question is about exactly this', async () => {
    const { db, policy } = office(() => ASK)
    const gate = await mayGenerate(db, job, FP)
    expect(gate).toMatchObject({ go: false, ask: true })
    // The boundary was asked about the tool and THIS fingerprint, on the running job and the job that asked.
    expect(policy.every((p) => p.tool === GENERATE_TOOL && p.fingerprint === FP)).toBe(true)
    expect(policy.map((p) => p.job)).toEqual([CHILD, ASKING])
  })

  it('R386_generate_b: a No he already gave refuses, and nothing is asked again', async () => {
    const { db, policy } = office((a) => (a.job === CHILD ? REMEMBERED_NO : APPROVED))
    const gate = await mayGenerate(db, job, FP)
    expect(gate).toMatchObject({ go: false, ask: false, remembered: true })
    if (!gate.go) expect(gate.because).toContain('You said no to this')
    // Refused on the running job's own decision: no parent yes is looked for that could outvote it.
    expect(policy).toHaveLength(1)
  })

  it('R386_generate_b2: a dial set to observe refuses before anything is asked', async () => {
    const { db } = office(() => OBSERVE)
    expect(await mayGenerate(db, job, FP)).toMatchObject({ go: false, ask: false })
  })

  it('R386_generate_c: his yes to exactly this fingerprint, on the job that asked, proceeds', async () => {
    const { db } = office((a) =>
      a.job === ASKING && a.fingerprint === FP ? APPROVED : a.job === CHILD ? ASKED_FOR : ASK,
    )
    const gate = await mayGenerate(db, job, FP)
    expect(gate).toEqual({ go: true, askingJob: ASKING, because: 'You said yes to exactly this.' })
  })

  it('R386_generate_c2: a yes to a DIFFERENT request is not a yes to this one', async () => {
    const { db } = office((a) =>
      a.job === ASKING && a.fingerprint === OTHER_FP ? APPROVED : a.job === CHILD ? ASKED_FOR : ASK,
    )
    expect(await mayGenerate(db, job, FP)).toMatchObject({ go: false, ask: true })
  })

  it('R386_generate_d: his own direct request still asks: a request is not a yes to spend the allowance', async () => {
    const { db, answersRead } = office(() => ASKED_FOR, { parent: null })
    const gate = await mayGenerate(db, job, FP)
    expect(gate).toMatchObject({ go: false, ask: true, because: GENERATION_WAITS })
    // The narrowing read his answer to exactly this action before asking: a yes already given would have been honoured.
    expect(answersRead.some((s) => s.includes(FP))).toBe(true)
  })

  it('R386_generate_d2: a No on an earlier turn does not silence a request he has just made himself', async () => {
    // His own turn reads as asked for (the policy skips the remembered No); the parent's view would refuse it.
    const { db } = office((a) => (a.job === CHILD ? ASKED_FOR : REMEMBERED_NO))
    expect(await mayGenerate(db, job, FP)).toMatchObject({ go: false, ask: true })
  })

  it('R386_generate_d3: his own request with his yes already given proceeds, without asking twice', async () => {
    const { db } = office(() => ASKED_FOR, { parent: null, yes: [[CHILD, FP]] })
    expect(await mayGenerate(db, job, FP)).toMatchObject({ go: true, askingJob: CHILD })
  })

  for (const [what, raw] of [
    ['a dial set to act', DIAL_ACT],
    ['a standing yes for notebook.write', STANDING],
  ] as const) {
    it(`R386_generate_e: ${what} does not skip the question`, async () => {
      const { db } = office(() => raw)
      expect(await mayGenerate(db, job, FP)).toMatchObject({ go: false, ask: true })
    })

    it(`R386_generate_e2: ${what}, with his yes to exactly this on the asking job, proceeds once asked`, async () => {
      const { db } = office(() => raw, { yes: [[ASKING, FP]] })
      expect(await mayGenerate(db, job, FP)).toMatchObject({ go: true, askingJob: ASKING })
    })
  }
})

describe('R386: alwaysAsk only ever narrows the policy', () => {
  const ask = async (raw: Raw, yes: readonly (readonly [string, string])[] = []) => {
    const { db } = office(() => raw, { yes })
    return mayAct(db, {
      projectId: PROJECT,
      tool: GENERATE_TOOL,
      job: CHILD,
      fingerprint: FP,
      alwaysAsk: GENERATION_WAITS,
    })
  }

  it('R386_always_a: an ask stays an ask and a refuse stays a refuse, even with a yes on record', async () => {
    expect((await ask(ASK, [[CHILD, FP]])).verdict).toBe('ask')
    expect((await ask(REMEMBERED_NO, [[CHILD, FP]])).verdict).toBe('refuse')
    expect((await ask(OBSERVE, [[CHILD, FP]])).verdict).toBe('refuse')
  })

  it('R386_always_b: a proceed that is not his yes becomes an ask, with the sentence the caller gave', async () => {
    const d = await ask(DIAL_ACT)
    expect(d).toMatchObject({ verdict: 'ask', reason: 'always_asks', because: GENERATION_WAITS })
  })

  it('R386_always_c: CONTROL - his yes from the policy itself proceeds untouched', async () => {
    expect(await ask(APPROVED)).toMatchObject({ verdict: 'proceed', approved: true })
  })

  it('R386_always_d: without a fingerprint there is nothing a yes could be about, so it asks', async () => {
    const { db } = office(() => DIAL_ACT, { yes: [[CHILD, FP]] })
    const d = await mayAct(db, {
      projectId: PROJECT,
      tool: GENERATE_TOOL,
      job: CHILD,
      alwaysAsk: 'x',
    })
    expect(d.verdict).toBe('ask')
  })

  it('R386_always_e: CONTROL - a caller that does not ask for it is unchanged', async () => {
    const { db } = office(() => DIAL_ACT)
    expect(
      (await mayAct(db, { projectId: PROJECT, tool: GENERATE_TOOL, job: CHILD })).verdict,
    ).toBe('proceed')
  })
})

describe('R386: the handler consumes the boundary before anything reaches the notebook', () => {
  const strip = (t: string): string =>
    t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const source = strip(
    readFileSync(new URL('../../src/handlers/notebook.ts', import.meta.url), 'utf8'),
  )
  const start = source.indexOf("kind: 'notebook.generate'")
  const block = source.slice(start, source.indexOf("kind: 'notebook.add_source'"))

  it('R386_generate_wired: the decision is mayGenerate, consumed, before the claim and the generation', () => {
    // The notebook is named as the generation's destination (#514), so its audience is read from where it goes.
    const decided = block.search(/const gate = await mayGenerate\(db, job, fp, notebook\.id\)/)
    const consumed = block.search(/if \(!gate\.go/)
    const claimed = block.search(/claimExternal\(/)
    const generated = block.search(/actions\.generate\(/)
    expect(start).toBeGreaterThan(-1)
    expect(decided).toBeGreaterThan(-1)
    expect(consumed).toBeGreaterThan(decided)
    expect(claimed).toBeGreaterThan(consumed)
    expect(generated).toBeGreaterThan(claimed)
  })

  it('R386_generate_witness: the old verdict only refuses, and approves nothing but a pre-fingerprint question', () => {
    // `mayStart` (which treats the verdict as the yes) is reached only inside the approved_legacy branch.
    const legacy = block.indexOf("if (approval.state === 'approved_legacy')")
    const mayStartAt = block.indexOf('mayStart(')
    const elseAt = block.indexOf('} else {', legacy)
    expect(legacy).toBeGreaterThan(-1)
    expect(mayStartAt).toBeGreaterThan(legacy)
    expect(mayStartAt).toBeLessThan(elseAt)
    expect(block.match(/mayStart\(/g)).toHaveLength(1)
  })
})
