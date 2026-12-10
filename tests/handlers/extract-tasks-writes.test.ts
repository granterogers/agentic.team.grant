/**
 * Pulling the to-dos out of a document: what is written, what is said, and what stops it (ADR-0099).
 *
 * `extract-tasks.test.ts` covers what survives the model's answer. This covers the handler around it, with a fake
 * database that answers each read the handler makes and records every statement, and a fake model provider that returns
 * exactly the action items a case is about. The replica proof (scripts/isolated/task-extract.ts) drives the same handler
 * against real tables from a real Telegram turn; these pin the branches and the sentences without a database.
 */
import { describe, expect, it } from 'vitest'
import { honestAboutRecords, recordClaims } from '../../src/agents/record-claims.ts'
import type { SqlExecutor } from '../../src/db/executor.ts'
import {
  dialSentence,
  extractionReply,
  extractTasksHandler,
  pickSources,
  type Stored,
} from '../../src/handlers/extract-tasks.ts'
import type { HandlerOutput, Job } from '../../src/jobs/worker.ts'
import type { ProviderRouter } from '../../src/providers/router.ts'

const JOB = '11111111-1111-4111-8111-111111111111'
const PROJECT = '22222222-2222-4222-8222-222222222222'
const DOC = '33333333-3333-4333-8333-333333333333'

interface World {
  /** What the dial answers for task.extract. */
  verdict?: 'proceed' | 'ask' | 'refuse'
  /** The job's pinned config. */
  payload?: Record<string, unknown>
  /** The project's documents, as the title read and the content read see them. */
  docs?: { id: string; title: string; content: string }[]
  /** Titles already on the project (lower-cased, as the handler reads them). */
  onProject?: string[]
}

const run = async (
  world: World,
  modelSays: unknown,
): Promise<{ out: HandlerOutput; sql: string[]; modelCalls: number }> => {
  const sql: string[] = []
  let modelCalls = 0
  const docs = world.docs ?? []
  const db = {
    kind: 'fake',
    execute: async (q: string) => {
      sql.push(q)
      if (q.includes('app.authorize_effect(')) {
        return {
          rows: [
            {
              d: {
                verdict: world.verdict ?? 'proceed',
                tool: 'task.extract',
                action_level: 1,
                because:
                  world.verdict === 'refuse'
                    ? 'Observing means it does not write, even internally.'
                    : 'Internal office work happens without asking.',
              },
            },
          ],
        }
      }
      if (q.includes('public.job_traces')) return { rows: [{ f: false }] }
      if (q.includes('select pinned_config from public.jobs'))
        return { rows: [{ pinned_config: world.payload ?? {} }] }
      if (q.includes('from public.projects')) return { rows: [{ whole: false }] }
      if (q.includes('select document_id::text as id')) {
        return { rows: docs.map((d) => ({ id: d.id, title: d.title, s: 0.2 })) }
      }
      if (q.includes('from public.documents')) {
        const byId = /document_id = '([0-9a-f-]{36})'::uuid/.exec(q)?.[1]
        const inList = [...q.matchAll(/'([0-9a-f-]{36})'::uuid/g)].map((m) => m[1])
        const picked = byId
          ? docs.filter((d) => d.id === byId)
          : q.includes('document_id in')
            ? docs.filter((d) => inList.includes(d.id))
            : docs.slice(0, 1)
        return {
          rows: picked.map((d) => ({ title: d.title, connector: null, content: d.content })),
        }
      }
      if (q.includes('select lower(btrim(title)) as t from public.tasks')) {
        return { rows: (world.onProject ?? []).map((t) => ({ t })) }
      }
      if (q.includes('app.task_add(')) {
        const title = /p_title\s+=> '((?:[^']|'')*)'/.exec(q)?.[1]?.replace(/''/g, "'") ?? ''
        const due = /p_due_on\s+=> '(\d{4}-\d{2}-\d{2})'::date/.exec(q)?.[1] ?? null
        return { rows: [{ r: { id: `task-${String(sql.length)}`, title, due_on: due } }] }
      }
      if (q.includes('inference_usage')) return { rows: [{ n: modelCalls }] }
      return { rows: [] }
    },
  } as unknown as SqlExecutor
  const router = {
    complete: async () => {
      modelCalls += 1
      return { content: JSON.stringify(modelSays), model: 'test/model' }
    },
  } as unknown as ProviderRouter
  const job: Job = {
    jobId: JOB,
    kind: 'office.extract_tasks',
    correlationId: '44444444-4444-4444-8444-444444444444',
    projectId: PROJECT,
    idempotencyKey: 'k',
    attempt: 1,
  }
  const out = await extractTasksHandler({ db, router }).handle(job, db)
  return { out, sql, modelCalls }
}

const MINUTES = {
  id: DOC,
  title: 'Kickoff minutes',
  content:
    'ACTIONS: Marco to send the signed venue contract by 15 January 2027. Ruby to book the caterer tasting by ' +
    '22 January 2027. Grant to draft the guest list.',
}
const THREE = {
  tasks: [
    { title: 'Send the signed venue contract', due_on: '2027-01-15' },
    { title: 'Book the caterer tasting', due_on: '2027-01-22' },
    { title: 'Draft the guest list' },
  ],
}
const adds = (sql: string[]): string[] => sql.filter((q) => q.includes('app.task_add('))

describe('a document with three clear action items', () => {
  it('writes exactly three to-dos through the task writer, each carrying the job and the project, with their dates', async () => {
    const { out, sql } = await run({ docs: [MINUTES], payload: { from: 'Kickoff minutes' } }, THREE)
    const written = adds(sql)
    expect(written).toHaveLength(3)
    for (const q of written) {
      expect(q).toContain(`p_job     => '${JOB}'::uuid`)
      expect(q).toContain(`p_project => '${PROJECT}'::uuid`)
    }
    expect(written[0]).toContain("p_due_on  => '2027-01-15'::date")
    expect(written[1]).toContain("p_due_on  => '2027-01-22'::date")
    expect(written[2]).toContain('p_due_on  => null')
    expect(out.acted).toBe(3)
    expect(out.shape).toBe('tasks_extracted')
    expect((out.facts as { tasks: Stored[] }).tasks.map((t) => t.id)).toHaveLength(3)
  })

  it('says the three it stored, with the dates the rows hold, and offers one undo for the batch', async () => {
    const { out, sql } = await run({ docs: [MINUTES], payload: { from: 'Kickoff minutes' } }, THREE)
    expect(out.body).toContain('I read Kickoff minutes and added 3 to-dos to the project:')
    expect(out.body).toContain('1. Send the signed venue contract (due Friday 15 January 2027)')
    expect(out.body).toContain('3. Draft the guest list\n')
    expect(sql.some((q) => q.includes('app.undo_offer(') && q.includes("'p_job', '" + JOB))).toBe(
      true,
    )
  })
})

describe('a document with nothing to do', () => {
  it('writes nothing and says so', async () => {
    const { out, sql } = await run(
      { docs: [{ ...MINUTES, title: 'Status note' }], payload: {} },
      { tasks: [] },
    )
    expect(adds(sql)).toHaveLength(0)
    expect(out.body).toBe(
      'I read Status note and could not find anything in it that needs doing, so nothing was added to the project.',
    )
    expect(out.acted).toBe(0)
    expect((out.facts as { tasks: unknown[] }).tasks).toEqual([])
  })
})

describe('the same document twice', () => {
  it('adds nothing already on the project, and says which', async () => {
    const { out, sql } = await run(
      {
        docs: [MINUTES],
        payload: { from: 'Kickoff minutes' },
        onProject: [
          'send the signed venue contract',
          'book the caterer tasting',
          'draft the guest list',
        ],
      },
      THREE,
    )
    expect(adds(sql)).toHaveLength(0)
    expect(out.body).toContain('Everything in it that needs doing is already on the project')
    expect(out.acted).toBe(0)
    expect(sql.some((q) => q.includes('app.undo_offer('))).toBe(false)
  })

  it('adds only the new one when two are already there', async () => {
    const { out, sql } = await run(
      {
        docs: [MINUTES],
        payload: { from: 'Kickoff minutes' },
        onProject: ['send the signed venue contract', 'book the caterer tasting'],
      },
      THREE,
    )
    expect(adds(sql)).toHaveLength(1)
    expect(out.body).toContain('added 1 to-do to the project')
    expect(out.body).toContain(
      'Already on the project, so not added again: Send the signed venue contract; Book the caterer tasting.',
    )
  })

  it('leaves this job’s own rows out of the repeat read, so a retry still reports what it added', async () => {
    const { sql } = await run({ docs: [MINUTES], payload: { from: 'Kickoff minutes' } }, THREE)
    const read = sql.find((q) => q.includes('select lower(btrim(title)) as t from public.tasks'))
    expect(read).toContain(`job_id is distinct from '${JOB}'::uuid`)
    expect(read).toContain("state <> 'cancelled'")
  })
})

describe('the approval rule', () => {
  it('"Watch only" reads nothing, spends no model, writes nothing, and records why', async () => {
    const { out, sql, modelCalls } = await run(
      { verdict: 'refuse', docs: [MINUTES], payload: { from: 'Kickoff minutes' } },
      THREE,
    )
    expect(modelCalls).toBe(0)
    expect(adds(sql)).toHaveLength(0)
    expect(sql.some((q) => q.includes('from public.documents'))).toBe(false)
    expect(sql.some((q) => q.includes('app.cannot(') && q.includes("'needs_permission'"))).toBe(
      true,
    )
    expect(out.body).toContain('nothing was added to the project')
    expect(out.body).toContain('Observing means it does not write, even internally.')
  })

  it('a question the policy raises (a backup model served the turn) also adds nothing', async () => {
    const { out, sql, modelCalls } = await run(
      { verdict: 'ask', docs: [MINUTES], payload: { from: 'Kickoff minutes' } },
      THREE,
    )
    expect(modelCalls).toBe(0)
    expect(adds(sql)).toHaveLength(0)
    expect(out.body).toContain('I have not pulled out any to-dos yet')
  })

  it('asks the one approval function for the tool this job is, before anything else is read', async () => {
    const { sql } = await run({ docs: [MINUTES], payload: {} }, THREE)
    const asked = sql.findIndex((q) => q.includes('app.authorize_effect('))
    expect(asked).toBeGreaterThanOrEqual(0)
    expect(sql[asked]).toContain("p_tool => 'task.extract'")
    expect(sql[asked]).toContain("p_audience => 'office'")
    expect(asked).toBeLessThan(sql.findIndex((q) => q.includes('from public.documents')))
  })
})

describe('which document is read', () => {
  it('the "Extract tasks" action reads exactly the document it carries, inside this office and project', async () => {
    const other = { id: '55555555-5555-4555-8555-555555555555', title: 'Other', content: 'x' }
    const { sql } = await run({ docs: [other, MINUTES], payload: { document_id: DOC } }, THREE)
    const read = sql.find((q) => q.includes(`document_id = '${DOC}'::uuid`)) ?? ''
    expect(read).toContain('office_id = app.job_office(')
    expect(read).toContain(`project_id = '${PROJECT}'::uuid`)
  })

  it('a document id that is not a uuid is ignored rather than cast', async () => {
    const { sql } = await run(
      { docs: [MINUTES], payload: { document_id: "x'; drop table" } },
      THREE,
    )
    expect(sql.some((q) => q.includes('drop table'))).toBe(false)
  })

  it('"this document" reads the newest document on the project', async () => {
    const { sql } = await run({ docs: [MINUTES], payload: { latest: true } }, THREE)
    expect(sql.some((q) => q.includes('order by created_at desc limit 1'))).toBe(true)
  })

  it('a name that matches nothing here reads nothing and says so', async () => {
    const { out, modelCalls } = await run(
      { docs: [MINUTES], payload: { from: 'Rival minutes' } },
      THREE,
    )
    expect(modelCalls).toBe(0)
    expect(out.body).toContain(
      'I could not find anything here called “Rival minutes”, so nothing was added.',
    )
  })
})

describe('pickSources: the document he named, or none', () => {
  const docs = [
    { id: 'kick', title: 'Kickoff minutes', similarity: 0.36 },
    { id: 'price', title: 'WS02 Pricing.pdf', similarity: 0.36 },
    { id: 'supplier', title: 'Supplier call notes', similarity: 0.19 },
    { id: 'status', title: 'Status note', similarity: 0.6 },
  ]
  it('a title containing the name wins', () => {
    expect(pickSources('kickoff', docs)).toEqual(['kick'])
    expect(pickSources('Status note', docs)).toEqual(['status'])
  })
  it('the words that say which document it is must all be in the title', () => {
    expect(pickSources('pricing brief', docs)).toEqual(['price'])
    expect(pickSources('kickoff notes', docs)).toEqual(['kick'])
    expect(pickSources('Kickoff minutes.pdf', docs)).toEqual(['kick'])
  })
  it('a name that shares only a generic word with a title finds nothing', () => {
    expect(pickSources('Rival minutes', docs)).toEqual([])
    expect(pickSources('board notes', docs)).toEqual([])
  })
  it('a name of generic words only falls back to the one closest title, above the old threshold', () => {
    expect(pickSources('the note', docs)).toEqual(['status'])
    expect(pickSources('the agenda', [{ id: 'a', title: 'Zebra', similarity: 0.1 }])).toEqual([])
  })
})

describe('what is said is what was stored, and the record-claims check holds', () => {
  const made: Stored[] = [
    { id: 't1', title: 'Send the contract', detail: null, due_on: '2027-01-15' },
    { id: 't2', title: 'Book the tasting', detail: null, due_on: null },
  ]
  const none = { made: [], recent: { task: 0, document: 0, notebook: 0 } }
  const backed = {
    made: made.map((m) => ({ kind: 'task' as const, id: m.id, title: m.title, slug: 'harbour' })),
    recent: { task: 2, document: 0, notebook: 0 },
  }

  it('counts the stored rows, never the proposals', () => {
    const said = extractionReply({
      from: 'Minutes',
      found: 5,
      made,
      already: ['Pay deposit'],
      refused: ['X (refused)'],
    })
    expect(said).toContain('added 2 to-dos to the project')
    expect(said).toContain('1. Send the contract (due Friday 15 January 2027)')
    expect(said).toContain('Already on the project, so not added again: Pay deposit.')
    expect(said).toContain('I could not add one: X (refused).')
    expect(said).not.toContain('Two of these')
  })

  it('one stored row is "1 to-do"', () => {
    expect(
      extractionReply({
        from: 'Minutes',
        found: 1,
        made: made.slice(0, 1),
        already: [],
        refused: [],
      }),
    ).toContain('added 1 to-do to the project:')
  })

  it('nothing stored because the writer refused is said as nothing added', () => {
    const said = extractionReply({
      from: 'Minutes',
      found: 2,
      made: [],
      already: [],
      refused: ['A (x)', 'B (y)'],
    })
    expect(said).toContain('nothing new was added')
    expect(said).toContain('I could not add 2: A (x); B (y).')
  })

  it('every reply with nothing stored makes no record claim, so the check has nothing to take out', () => {
    for (const said of [
      extractionReply({ from: 'M', found: 0, made: [], already: [], refused: [] }),
      extractionReply({ from: 'M', found: 2, made: [], already: ['A', 'B'], refused: [] }),
      extractionReply({ from: 'M', found: 2, made: [], already: [], refused: ['A (x)'] }),
      dialSentence({
        verdict: 'refuse',
        because: 'Observing means it does not write.',
        declined: false,
      }),
      dialSentence({ verdict: 'ask', because: 'A backup model answered.', declined: false }),
    ]) {
      expect(recordClaims(said), said).toEqual([])
      expect(honestAboutRecords(said, none), said).toBeNull()
    }
  })

  it('a reply with rows stored passes the check unchanged', () => {
    const said = extractionReply({ from: 'M', found: 2, made, already: [], refused: [] })
    expect(honestAboutRecords(said, backed)).toBeNull()
  })

  it('CONTROL: the check is live on this kind of sentence (a claim with nothing behind it is taken out)', () => {
    expect(honestAboutRecords("I've added the two to-dos to your list.", none)).not.toBeNull()
  })

  it('a No he gave is not followed by advice to change the dial', () => {
    expect(
      dialSentence({ verdict: 'refuse', because: 'You said no to this.', declined: true }),
    ).not.toContain('Settings')
  })
})
