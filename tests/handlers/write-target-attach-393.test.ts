/**
 * #393: attaching a WRITE-CAPABLE target goes through the office's authority boundary, at all three doors.
 *
 * The doors are a pasted link (`handleLinks` in office.instruction, and the child his yes starts, `attachAfterYes`),
 * `office.notion_adopt`, and the plan's `attach` step (office.execute_plan). Each is driven against a stub database whose
 * `app.authorize_effect` answers what the test says, so the properties are about the code on this side of the boundary:
 *
 *   - not yet approved (`ask`): nothing is attached, and a question is raised that names the target and the project,
 *     bound to the fingerprint {tool, project, connector, ref};
 *   - a No he already gave (`refuse`, remembered): nothing is attached and nothing is asked again;
 *   - a read-only attachment (a Notion page as a `source`) is attached exactly as before, without asking the policy;
 *   - CONTROL: a `proceed` attaches, so the refusals above are the gate's doing and not a broken stub.
 *
 * The real policy (`app.authorize_effect`: the dial, "a person asked", the destination scope, the remembered No) is the
 * existing SQL, proved by the critical gate's replica suites; nothing here re-implements it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/notion/structure.ts', () => ({
  listDataSources: async () => [
    { id: 'db-tasks-1', title: 'Tasks', databaseId: null, url: null },
    { id: 'db-other-1', title: 'Reading list', databaseId: null, url: null },
  ],
  schemaOf: async () => ({
    id: 'db-tasks-1',
    title: 'Tasks',
    properties: [],
    titleProperty: 'Name',
  }),
}))

import type { SqlExecutor } from '../../src/db/executor.ts'
import { attachAction, attachFingerprint, attachWriteTool } from '../../src/handlers/attach-gate.ts'
import { attachAfterYes, handleLinks } from '../../src/handlers/instruction.ts'
import { notionAdoptHandler } from '../../src/handlers/notion-adopt.ts'
import { planHandler } from '../../src/handlers/plan.ts'
import { fingerprint } from '../../src/jobs/checkpoint.ts'
import type { Job } from '../../src/jobs/worker.ts'

const PROJECT = '11111111-1111-4111-8111-111111111111'
const INBOUND_PROJECT = '22222222-2222-4222-8222-222222222222'
const PARENT = '33333333-3333-4333-8333-333333333333'
const NOTEBOOK_REF = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const NOTEBOOK_URL = `https://notebooklm.google.com/notebook/${NOTEBOOK_REF}`

const job = (kind: string, projectId: string | null = INBOUND_PROJECT): Job => ({
  jobId: '44444444-4444-4444-8444-444444444444',
  kind,
  correlationId: 'c-393',
  projectId,
  idempotencyKey: 'k-393-000',
  attempt: 1,
})

type Verdict = Record<string, unknown>
const ASK: Verdict = {
  verdict: 'ask',
  action_level: 2,
  because: 'Writing there is a level 2 action, so it asks.',
}
const REMEMBERED_NO: Verdict = {
  verdict: 'refuse',
  declined: true,
  remembered: true,
  reason: 'declined_before',
  because: 'You said no to this on 3 Dec, so it stays no until 2 Jan unless you say otherwise.',
}
const PROCEED: Verdict = {
  verdict: 'proceed',
  action_level: 2,
  asked_for: true,
  because: 'You asked for this, so it does not stop to ask you again.',
}
const APPROVED: Verdict = {
  verdict: 'proceed',
  approved: true,
  action_level: 2,
  because: 'You said yes to exactly this.',
}

const arg = (sql: string, name: string): string | null =>
  new RegExp(`${name} => '([^']*)'`).exec(sql)?.[1] ?? null

interface Policy {
  readonly tool: string | null
  readonly project: string | null
  readonly fingerprint: string | null
  readonly job: string | null
  readonly asked: string | null
  readonly scope: string | null
}

/**
 * The stub office. `decide` is the boundary's answer for an attach; the plan's own approval (a different fingerprint)
 * always proceeds, because what is under test is the attach step, not the plan's approval.
 */
const office = (
  decide: (p: Policy) => Verdict,
  extra: { parent?: string; payload?: unknown } = {},
) => {
  const policy: Policy[] = []
  const attached: string[] = []
  const inserted: string[] = []
  const blockers: string[] = []
  const paused: string[] = []
  const cannot: string[] = []
  const db: SqlExecutor = {
    kind: 'stub-office-393',
    execute: async (sql: string) => {
      if (sql.includes('app.authorize_effect(')) {
        const p: Policy = {
          tool: arg(sql, 'p_tool'),
          project: arg(sql, 'p_project'),
          fingerprint: arg(sql, 'p_fingerprint'),
          job: arg(sql, 'p_job'),
          asked: arg(sql, 'p_asked_job'),
          scope: arg(sql, 'p_scope'),
        }
        if (p.fingerprint === 'plan-fp') return { rows: [{ d: APPROVED }] }
        policy.push(p)
        return { rows: [{ d: decide(p) }] }
      }
      if (sql.includes('job_traces')) return { rows: [{ f: false }] }
      if (sql.includes('app.cannot(')) {
        cannot.push(sql)
        return { rows: [] }
      }
      if (sql.includes('insert into public.blockers')) {
        blockers.push(sql)
        return { rows: [{ blocker_id: `b-${String(blockers.length)}` }] }
      }
      if (sql.includes('from public.blockers')) return { rows: [] }
      if (sql.includes('parent_job_id::text as p')) return { rows: [{ p: extra.parent ?? null }] }
      if (sql.includes('app.hq_attach(')) {
        attached.push(sql)
        return { rows: [{ r: { attachment_id: 'att-1', connector: 'x', role: 'y' } }] }
      }
      if (sql.includes('insert into public.project_attachments')) {
        inserted.push(sql)
        return { rows: [] }
      }
      if (sql.includes("status = 'active'")) {
        return { rows: [{ project_id: PROJECT, slug: 'atlas', name: 'Atlas' }] }
      }
      if (sql.includes('select slug, name from public.projects')) {
        return { rows: [{ slug: 'atlas', name: 'Atlas' }] }
      }
      if (sql.includes('as project_name')) return { rows: [{ token: 't', project_name: 'Atlas' }] }
      if (sql.includes('select name from public.projects')) return { rows: [{ name: 'Atlas' }] }
      if (sql.includes('select pinned_config from public.jobs')) {
        return { rows: [{ pinned_config: extra.payload ?? {} }] }
      }
      if (sql.includes('app.approval_verdict(')) {
        return {
          rows: [
            {
              v: {
                state: 'approved',
                fingerprint: 'plan-fp',
                asking_job: PARENT,
                blocker: 'plan-q',
                why: 'you said yes to exactly this',
              },
            },
          ],
        }
      }
      if (sql.includes('app.stop_requested(')) return { rows: [{ r: false }] }
      if (sql.includes('app.step_begin(')) return { rows: [{ r: {} }] }
      if (sql.includes('app.pause_job(')) {
        paused.push(sql)
        return { rows: [] }
      }
      if (sql.includes('inference_usage')) return { rows: [{ n: 0 }] }
      return { rows: [] }
    },
  } as unknown as SqlExecutor
  return { db, policy, attached, inserted, blockers, paused, cannot }
}

const notebookLink = { url: NOTEBOOK_URL, kind: 'notebooklm' as const, ref: NOTEBOOK_REF }
const notionLink = {
  url: 'https://www.notion.so/Reading-0123456789abcdef0123456789abcdef',
  kind: 'notion' as const,
  ref: '0123456789abcdef0123456789abcdef',
}
const linkRequest = (link: typeof notebookLink | typeof notionLink) =>
  ({ intent: 'act', namedProject: null, links: [link] }) as never

const notebookTarget = {
  projectId: PROJECT,
  projectName: 'Atlas',
  connector: 'notebooklm',
  ref: NOTEBOOK_REF,
  role: 'home',
  label: `the NotebookLM notebook ${NOTEBOOK_URL}`,
}

let expectedNotebookFp = ''
beforeEach(async () => {
  expectedNotebookFp = await attachFingerprint(notebookTarget, 'notebook.write')
})

describe('#393 which attachments are write-capable', () => {
  it('a notebook in any role and a home Notion database are; a Notion source is not', () => {
    expect(attachWriteTool('notebooklm', 'home')).toBe('notebook.write')
    expect(attachWriteTool('notebooklm', 'source')).toBe('notebook.write')
    expect(attachWriteTool('notion', 'home')).toBe('notion.write')
    expect(attachWriteTool('notion', 'source')).toBeNull()
    expect(attachWriteTool('drive', 'source')).toBeNull()
  })

  it('the fingerprint is {tool, project, connector, ref}: another project or another notebook is another action', async () => {
    const other = await attachFingerprint(
      { ...notebookTarget, projectId: INBOUND_PROJECT },
      'notebook.write',
    )
    const otherRef = await attachFingerprint({ ...notebookTarget, ref: 'zzz' }, 'notebook.write')
    expect(new Set([expectedNotebookFp, other, otherRef]).size).toBe(3)
    expect(expectedNotebookFp).toBe(
      await fingerprint({
        tool: 'notebook.write',
        project: PROJECT,
        material: { op: 'attach', connector: 'notebooklm', ref: NOTEBOOK_REF },
      }),
    )
    expect(attachAction(notebookTarget, 'notebook.write').project).toBe(PROJECT)
  })
})

describe('#393 door 1: a pasted link (office.instruction)', () => {
  it('R393 not yet approved: asks, names the notebook and the project, and attaches nothing', async () => {
    const o = office(() => ASK)
    const said = await handleLinks(o.db, job('office.instruction'), linkRequest(notebookLink))
    expect(o.attached).toEqual([])
    expect(o.blockers).toHaveLength(1)
    const q = o.blockers[0] as string
    expect(q).toContain(NOTEBOOK_URL)
    expect(q).toContain('Atlas')
    expect(q).toContain(expectedNotebookFp)
    // His yes starts the child that attaches it; the payload names the target, and the option is the one offered.
    expect(q).toContain('"kind":"office.instruction"')
    expect(q).toContain('"option":"Yes, attach it"')
    expect(q).toContain(`"ref":"${NOTEBOOK_REF}"`)
    expect(said).toContain('asked you first')
    // The policy was asked about the LINK's project, not the inbound job's, with this job as the one that asked.
    expect(o.policy[0]).toMatchObject({
      tool: 'notebook.write',
      project: PROJECT,
      fingerprint: expectedNotebookFp,
      asked: job('office.instruction').jobId,
    })
  })

  it('R393 a remembered No refuses: nothing attached, nothing asked again, and he is told why', async () => {
    const o = office(() => REMEMBERED_NO)
    const said = await handleLinks(o.db, job('office.instruction'), linkRequest(notebookLink))
    expect(o.attached).toEqual([])
    expect(o.blockers).toEqual([])
    expect(o.cannot).toEqual([])
    expect(said).toContain('I did not attach')
    expect(said).toContain('You said no to this on 3 Dec')
  })

  it('R393 a read-only attachment (a Notion page, as a source) is unchanged: attached without asking the policy', async () => {
    const o = office(() => ASK)
    const said = await handleLinks(o.db, job('office.instruction'), linkRequest(notionLink))
    expect(o.policy).toEqual([])
    expect(o.blockers).toEqual([])
    expect(o.attached).toHaveLength(1)
    expect(o.attached[0]).toContain("'notion'")
    expect(o.attached[0]).toContain("'source'")
    expect(said).toContain('Attached the Notion page')
  })

  it('R393 CONTROL: his own turn (proceed) attaches the notebook as home', async () => {
    const o = office(() => PROCEED)
    const said = await handleLinks(o.db, job('office.instruction'), linkRequest(notebookLink))
    expect(o.blockers).toEqual([])
    expect(o.attached).toHaveLength(1)
    expect(o.attached[0]).toContain("'home'")
    expect(said).toContain('Attached the NotebookLM notebook')
  })

  const asked = {
    project_id: PROJECT,
    connector: 'notebooklm',
    ref: NOTEBOOK_REF,
    role: 'home',
    url: NOTEBOOK_URL,
  }

  it('R393 the child his yes started attaches only when the boundary finds the yes on the parent', async () => {
    const o = office((p) => (p.job === PARENT ? APPROVED : ASK), { parent: PARENT })
    const out = await attachAfterYes(o.db, job('office.instruction'), asked)
    expect(o.attached).toHaveLength(1)
    expect(o.policy.map((p) => p.fingerprint)).toEqual([expectedNotebookFp, expectedNotebookFp])
    expect(out.body).toContain('Attached the NotebookLM notebook')
  })

  it('R393 the child attaches nothing, and asks nothing, when the parent holds no yes for exactly this', async () => {
    const o = office(() => ASK, { parent: PARENT })
    const out = await attachAfterYes(o.db, job('office.instruction'), asked)
    expect(o.attached).toEqual([])
    expect(o.blockers).toEqual([])
    expect(out.body).toContain('did not attach')
  })
})

describe('#393 door 2: office.notion_adopt', () => {
  const adopt = (o: ReturnType<typeof office>) =>
    notionAdoptHandler({ db: o.db }).handle(job('office.notion_adopt', PROJECT), o.db)

  it('R393 not yet approved: asks about the named database (scoped to it) and attaches nothing', async () => {
    const o = office(() => ASK)
    const out = await adopt(o)
    expect(o.inserted).toEqual([])
    expect(o.blockers).toHaveLength(1)
    expect(o.blockers[0]).toContain('the Notion database “Tasks”')
    expect(o.blockers[0]).toContain('"kind":"office.notion_adopt"')
    expect(o.policy[0]).toMatchObject({
      tool: 'notion.write',
      project: PROJECT,
      scope: 'notion:db-tasks-1',
    })
    expect(o.policy[0]?.fingerprint).toBe(
      await attachFingerprint(
        {
          projectId: PROJECT,
          projectName: 'Atlas',
          connector: 'notion',
          ref: 'db-tasks-1',
          role: 'home',
          label: 'x',
        },
        'notion.write',
      ),
    )
    expect(out.body).toContain('asked you first')
    expect(out.announce).toBe(true)
  })

  it('R393 a remembered No refuses: nothing attached and nothing asked again', async () => {
    const o = office(() => REMEMBERED_NO)
    const out = await adopt(o)
    expect(o.inserted).toEqual([])
    expect(o.blockers).toEqual([])
    expect(out.body).toContain('You said no to this on 3 Dec')
  })

  it('R393 CONTROL: a yes the boundary finds (proceed) attaches the database as home', async () => {
    const o = office(() => PROCEED)
    const out = await adopt(o)
    expect(o.blockers).toEqual([])
    expect(o.inserted).toHaveLength(1)
    expect(o.inserted[0]).toContain("'db-tasks-1'")
    expect(out.body).toContain('is now wired to')
  })
})

describe('#393 door 3: the plan attach step (office.execute_plan)', () => {
  const run = (o: ReturnType<typeof office>) =>
    planHandler(o.db).handle(job('office.execute_plan', PROJECT), o.db)
  const plan = (link: typeof notebookLink | typeof notionLink) => ({
    payload: { plan_steps: [{ kind: 'attach', link }] },
  })

  it('R393 not yet approved: the plan pauses on a question naming the notebook, and attaches nothing', async () => {
    const o = office(() => ASK, plan(notebookLink))
    const out = await run(o)
    expect(o.attached).toEqual([])
    expect(o.blockers).toHaveLength(1)
    expect(o.blockers[0]).toContain(NOTEBOOK_URL)
    expect(o.blockers[0]).toContain(expectedNotebookFp)
    expect(o.paused).toHaveLength(1)
    expect(o.paused[0]).toContain("'awaiting_approval'")
    expect(out.body).toContain('I stopped part way through')
    // The same action as at the pasted-link door, so a No given at one is the same No at the other.
    expect(o.policy[0]).toMatchObject({ tool: 'notebook.write', fingerprint: expectedNotebookFp })
  })

  it('R393 a remembered No refuses: nothing attached, no question, and the plan says so', async () => {
    const o = office(() => REMEMBERED_NO, plan(notebookLink))
    const out = await run(o)
    expect(o.attached).toEqual([])
    expect(o.blockers).toEqual([])
    expect(o.paused).toEqual([])
    expect(out.body).toContain('did not attach')
  })

  it('R393 a read-only attachment (a Notion page) is unchanged: attached without asking about it', async () => {
    const o = office(() => ASK, plan(notionLink))
    const out = await run(o)
    expect(o.policy).toEqual([])
    expect(o.attached).toHaveLength(1)
    expect(o.attached[0]).toContain("'source'")
    expect(out.body).toContain('attached it')
  })

  it('R393 CONTROL: his yes to exactly this attach (approved) attaches it', async () => {
    const o = office(
      (p) => (p.fingerprint === expectedNotebookFp ? APPROVED : ASK),
      plan(notebookLink),
    )
    const out = await run(o)
    expect(o.blockers).toEqual([])
    expect(o.attached).toHaveLength(1)
    expect(o.attached[0]).toContain("'home'")
    expect(out.body).toContain('attached it')
  })
})
