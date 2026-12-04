/**
 * #386: the three notebook doors - `notebook.generate`, `notebook.add_source`, `notebook.push_document` - each decided by
 * the one boundary (`app.authorize_effect`), driven through the REAL handlers.
 *
 * The database is a stub whose `authorize_effect` and `action_answer` answer what each test says; the notebook service is a
 * counter (`NotebookActions`), so "nothing happened outside the office" is a number. The meter and the step claims are held
 * in memory (a claim that finished is `skip` on the next attempt, which is what makes "once" observable here). For each door:
 *
 *   - a turn that is not his, with no yes: it ASKS, naming exactly what, and writes nothing;
 *   - a No he already gave: it REFUSES, asks nothing and writes nothing;
 *   - his yes to exactly this fingerprint, on the job that asked: it writes ONCE, and a retry writes nothing more;
 *   - his own direct request: the boundary decides - a link or a document he asked for is written without a question; a
 *     generation still asks, because it always waits for his yes (0083).
 *
 * The real SQL is proved on the replica by scripts/isolated/r386-generate-boundary.ts and r386-notebook-writes.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const notebook = { generate: 0, addUrl: 0, addText: 0 }
vi.mock('../../src/notebook/actions.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/notebook/actions.ts')>()
  return {
    ...real,
    NotebookActions: {
      fromVault: async () => ({
        artifacts: async () => [],
        generate: async () => {
          notebook.generate += 1
          return { taskId: `task-${String(notebook.generate)}`, state: 'started' }
        },
        addUrl: async () => {
          notebook.addUrl += 1
          return `src-${String(notebook.addUrl)}`
        },
        addText: async () => {
          notebook.addText += 1
          return `txt-${String(notebook.addText)}`
        },
      }),
    },
  }
})
vi.mock('../../src/handlers/meter.ts', () => ({
  officeOfJob: (id: string) => `app.job_office('${id}'::uuid)`,
  allowance: async () => ({ allowed: true, operationCost: 1 }),
  describe: () => 'Plenty of the allowance is left.',
  deferUntil: () => new Date(),
  record: async () => undefined,
  refused: async () => ({ loweredTo: null }),
}))
/** The step claims, in memory: a claim that finished is `skip` next time; one never finished is `do` again. */
const claims = new Map<string, 'open' | 'done'>()
vi.mock('../../src/jobs/checkpoint.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/jobs/checkpoint.ts')>()
  return {
    ...real,
    claimExternal: async (_db: unknown, jobId: string, base: string, _v: string, on?: string) => {
      const key = `${on ?? jobId}|${base}`
      const was = claims.get(key)
      if (was === 'done') return { name: base, gate: { kind: 'skip', outcome: {} }, claimedOn: on }
      claims.set(key, 'open')
      return { name: base, gate: { kind: 'do' }, claimedOn: on ?? jobId }
    },
    finishStep: async (_db: unknown, on: string, name: string) => {
      claims.set(`${on}|${name}`, 'done')
    },
    failedCleanly: async () => undefined,
  }
})

import type { SqlExecutor } from '../../src/db/executor.ts'
import { notebookHandlers } from '../../src/handlers/notebook.ts'
import { fingerprint } from '../../src/jobs/checkpoint.ts'
import type { Job } from '../../src/jobs/worker.ts'

const PROJECT = '11111111-1111-4111-8111-111111111111'
const DUTY = '22222222-2222-4222-8222-222222222222'
const PERSON = '33333333-3333-4333-8333-333333333333'
const CHILD = '44444444-4444-4444-8444-444444444444'
const NB = 'nb-386'
const NB_NAME = 'Coaching history'
const URL_ = 'https://example.com/history-of-coaching'
const DOC = '55555555-5555-4555-8555-555555555555'
const DOC_TITLE = 'The coaching brief'

type Raw = Record<string, unknown>
const ASK: Raw = { verdict: 'ask', action_level: 2, because: 'It proposes; you decide.' }
const ASKED_FOR: Raw = {
  verdict: 'proceed',
  action_level: 2,
  asked_for: true,
  because: 'You asked for this, so it does not stop to ask you again.',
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

const arg = (sql: string, name: string): string | null =>
  new RegExp(`${name} => '([^']*)'`).exec(sql)?.[1] ?? null

interface World {
  /** The policy's answer about one job, for one fingerprint. */
  readonly decide: (job: string | null, fp: string | null) => Raw
  readonly config: Record<string, Record<string, unknown>>
  readonly parent?: Record<string, string>
  /** What `app.approval_verdict` says about the running job (the witness). */
  readonly verdict?: Raw
}

const office = (w: World) => {
  const questions: string[] = []
  const policy: { job: string | null; fp: string | null }[] = []
  const db: SqlExecutor = {
    kind: 'stub-office-386-doors',
    execute: async (sql: string) => {
      const id = /job_id = '([0-9a-f-]{36})'/.exec(sql)?.[1] ?? ''
      if (sql.includes('app.authorize_effect(')) {
        const job = arg(sql, 'p_job')
        const fp = arg(sql, 'p_fingerprint')
        policy.push({ job, fp })
        return { rows: [{ d: w.decide(job, fp) }] }
      }
      if (sql.includes('app.action_answer(')) return { rows: [{ a: null }] }
      if (sql.includes('job_traces')) return { rows: [{ f: false }] }
      if (sql.includes('app.approval_verdict(')) {
        return { rows: [{ v: w.verdict ?? { state: 'none', why: 'nothing has been approved' } }] }
      }
      if (sql.includes('app.approval_fingerprint(')) {
        const c = w.config[id] ?? {}
        return { rows: [{ fp: `gen|${String(c.kind)}|${String(c.instructions)}|${NB}` }] }
      }
      if (sql.includes('select pinned_config from public.jobs')) {
        return { rows: [{ pinned_config: w.config[id] ?? {} }] }
      }
      if (sql.includes('parent_job_id::text as p')) return { rows: [{ p: w.parent?.[id] ?? null }] }
      if (sql.includes('coalesce(parent_job_id, job_id)::text as j')) {
        return { rows: [{ j: w.parent?.[id] ?? id }] }
      }
      if (sql.includes('from public.project_attachments')) {
        return { rows: [{ external_ref: NB, display_name: NB_NAME }] }
      }
      if (sql.includes('from public.documents')) {
        return { rows: [{ title: DOC_TITLE, content: 'The brief, word for word.' }] }
      }
      if (sql.includes('insert into public.blockers')) {
        questions.push(sql)
        return { rows: [{ blocker_id: '66666666-6666-4666-8666-666666666666' }] }
      }
      if (sql.includes('app.request_generation_approval(')) {
        questions.push(sql)
        return { rows: [{ id: '77777777-7777-4777-8777-777777777777' }] }
      }
      if (sql.includes('insert into public.artifacts')) {
        return { rows: [{ artifact_id: '88888888-8888-4888-8888-888888888888' }] }
      }
      return { rows: [] }
    },
  } as unknown as SqlExecutor
  return { db, questions, policy }
}

const job = (jobId: string, kind: string): Job => ({
  jobId,
  kind,
  correlationId: 'c-386',
  projectId: PROJECT,
  idempotencyKey: `k-386-${jobId.slice(0, 4)}`,
  attempt: 1,
})

const handler = (db: SqlExecutor, kind: string) => {
  const h = notebookHandlers(db).find((x) => x.kind === kind)
  if (h === undefined) throw new Error(`no ${kind}`)
  return h
}

beforeEach(() => {
  notebook.generate = 0
  notebook.addUrl = 0
  notebook.addText = 0
  claims.clear()
})

// ---- the two write doors: one shape, two materials ----------------------------------------------------------------------
const WRITES = [
  {
    kind: 'notebook.add_source',
    config: { url: URL_, kind: 'youtube' },
    material: { what: 'add_source', notebook: NB, url: URL_ },
    count: () => notebook.addUrl,
    names: URL_,
  },
  {
    kind: 'notebook.push_document',
    config: { document_id: DOC },
    material: { what: 'push_document', notebook: NB, document: DOC },
    count: () => notebook.addText,
    names: DOC_TITLE,
  },
] as const

for (const door of WRITES) {
  describe(`R386: ${door.kind} goes through the boundary`, () => {
    const exact = async () =>
      fingerprint({ tool: 'notebook.write', project: PROJECT, material: door.material })

    it(`R386_${door.kind}_asks: a turn that is not his asks, naming exactly what, and writes nothing`, async () => {
      const { db, questions, policy } = office({
        decide: () => ASK,
        config: { [DUTY]: door.config },
      })
      const out = await handler(db, door.kind).handle(job(DUTY, door.kind), db)
      expect(door.count()).toBe(0)
      expect(questions).toHaveLength(1)
      expect(questions[0]).toContain(door.names)
      expect(questions[0]).toContain(NB_NAME)
      expect(questions[0]).toContain(await exact())
      // The boundary was asked about exactly this action, on the running job.
      expect(policy).toContainEqual({ job: DUTY, fp: await exact() })
      expect(out.body).toMatch(/asked you first/)
    })

    it(`R386_${door.kind}_remembered_no: a No he already gave refuses and asks nothing`, async () => {
      const { db, questions } = office({
        decide: () => REMEMBERED_NO,
        config: { [DUTY]: door.config },
      })
      const out = await handler(db, door.kind).handle(job(DUTY, door.kind), db)
      expect(door.count()).toBe(0)
      expect(questions).toHaveLength(0)
      expect(out.body).toMatch(/You said no to this/)
    })

    it(`R386_${door.kind}_approved_once: his yes to exactly this, on the asking job, writes once`, async () => {
      const fp = await exact()
      const { db, questions } = office({
        decide: (j, f) => (j === DUTY && f === fp ? APPROVED : ASK),
        config: { [CHILD]: door.config },
        parent: { [CHILD]: DUTY },
      })
      const h = handler(db, door.kind)
      await h.handle(job(CHILD, door.kind), db)
      await h.handle(job(CHILD, door.kind), db)
      expect(door.count()).toBe(1)
      expect(questions).toHaveLength(0)
    })

    it(`R386_${door.kind}_other_yes: a yes to a different action is not a yes to this one`, async () => {
      const { db } = office({
        decide: (j, f) => (j === DUTY && f === 'some-other-fingerprint' ? APPROVED : ASK),
        config: { [CHILD]: door.config },
        parent: { [CHILD]: DUTY },
      })
      await handler(db, door.kind).handle(job(CHILD, door.kind), db)
      expect(door.count()).toBe(0)
    })

    it(`R386_${door.kind}_person: his own direct request writes, without a question (the boundary proceeds)`, async () => {
      const { db, questions } = office({
        decide: () => ASKED_FOR,
        config: { [PERSON]: door.config },
      })
      await handler(db, door.kind).handle(job(PERSON, door.kind), db)
      expect(door.count()).toBe(1)
      expect(questions).toHaveLength(0)
    })
  })
}

// ---- the generation door ------------------------------------------------------------------------------------------------
describe('R386: notebook.generate goes through the boundary', () => {
  const request = { kind: 'slides', instructions: 'Five slides on the history of coaching' }
  const FP = `gen|slides|${request.instructions}|${NB}`

  it('R386_generate_handler_asks: a turn that is not his asks, naming kind, notebook and instructions', async () => {
    const { db, questions, policy } = office({ decide: () => ASK, config: { [DUTY]: request } })
    const out = await handler(db, 'notebook.generate').handle(job(DUTY, 'notebook.generate'), db)
    expect(notebook.generate).toBe(0)
    expect(questions).toHaveLength(1)
    expect(questions[0]).toContain('slide deck')
    expect(questions[0]).toContain(NB_NAME)
    expect(questions[0]).toContain(request.instructions)
    expect(policy.some((p) => p.fp === FP)).toBe(true)
    expect(out.body).toMatch(/Shall I make it/)
  })

  it('R386_generate_handler_remembered_no: a No he already gave refuses and asks nothing', async () => {
    const { db, questions } = office({ decide: () => REMEMBERED_NO, config: { [DUTY]: request } })
    const out = await handler(db, 'notebook.generate').handle(job(DUTY, 'notebook.generate'), db)
    expect(notebook.generate).toBe(0)
    expect(questions).toHaveLength(0)
    expect(out.body).toMatch(/You said no to this/)
  })

  it('R386_generate_handler_approved_once: his yes to exactly this generates once, and a retry none', async () => {
    const approved = { ...request, notebook: NB, approval: 'b', approved_by: 'grant' }
    const { db, questions } = office({
      decide: (j, f) => (j === DUTY && f === FP ? APPROVED : ASKED_FOR),
      config: { [CHILD]: approved },
      parent: { [CHILD]: DUTY },
      verdict: {
        state: 'approved',
        fingerprint: FP,
        asking_job: DUTY,
        blocker: '77777777-7777-4777-8777-777777777777',
        why: 'you said yes to exactly this',
      },
    })
    const h = handler(db, 'notebook.generate')
    const out = await h.handle(job(CHILD, 'notebook.generate'), db)
    await h.handle(job(CHILD, 'notebook.generate'), db)
    expect(out.body).toMatch(/away/)
    expect(notebook.generate).toBe(1)
    expect(questions).toHaveLength(0)
  })

  it('R386_generate_handler_carried_claim: a job that CARRIES an approval the boundary does not find is refused, never re-asked', async () => {
    const { db, questions } = office({
      decide: () => ASKED_FOR,
      config: { [CHILD]: { ...request, notebook: NB, approval: 'b' } },
      parent: { [CHILD]: DUTY },
      verdict: { state: 'approved', fingerprint: FP, asking_job: DUTY, blocker: 'b', why: 'x' },
    })
    const out = await handler(db, 'notebook.generate').handle(job(CHILD, 'notebook.generate'), db)
    expect(notebook.generate).toBe(0)
    expect(questions).toHaveLength(0)
    expect(out.body).toMatch(/I did not make/)
  })

  it('R386_generate_handler_person: his own direct request still asks (a generation always waits for his yes)', async () => {
    const { db, questions } = office({ decide: () => ASKED_FOR, config: { [PERSON]: request } })
    const out = await handler(db, 'notebook.generate').handle(job(PERSON, 'notebook.generate'), db)
    expect(notebook.generate).toBe(0)
    expect(questions).toHaveLength(1)
    expect(out.body).toMatch(/Shall I make it/)
  })
})
