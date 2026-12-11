/**
 * Live test of 11 December 2026, bug 5: "Create a NotebookLM notebook for this project from the briefing and generate a
 * briefing doc / audio-free report in it, then bring the result back here." The say-back left out the notebook (and read
 * "audio-free" as audio), and the plan was held for a go-ahead although the project's dial was set to act. The replica
 * proof `live-1211-notebook-plan` holds the database half (the dial, a person's turn, the executor's re-check).
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { describePlan, type Plan, readPlan, runsOnTheDial } from '../../src/agents/plan.ts'

const LIVE =
  'Create a NotebookLM notebook for this project from the briefing and generate a briefing doc / audio-free report in it, then bring the result back here.'
const kinds = (p: Plan | null): string[] => (p?.steps ?? []).map((s) => s.kind)

describe('live 1211 bug 5: the plan makes the notebook it generates into', () => {
  it('the live sentence plans the notebook, the briefing, the report and bringing it back, in that order', () => {
    const plan = readPlan(LIVE)
    expect(kinds(plan)).toEqual(['new_notebook', 'push_document', 'generate', 'bring_back'])
    expect(plan?.steps[0]).toEqual({ kind: 'new_notebook', title: null })
    expect(plan?.steps[1]).toEqual({ kind: 'push_document', phrase: 'briefing' })
    expect(plan?.steps[2]).toEqual({ kind: 'generate', artifact: 'report' })
  })

  it('a name he gives the notebook is kept, and is the notebook’s, not a project’s', () => {
    const plan = readPlan(
      'Create a notebook called Battery research for this project and make a slide deck and an audio overview',
    )
    expect(kinds(plan)).toEqual(['new_notebook', 'generate', 'generate'])
    expect(plan?.steps[0]).toEqual({ kind: 'new_notebook', title: 'Battery research' })
    expect(plan?.project).toBeNull()
  })

  it('the say-back names the notebook first and the result coming back', () => {
    const said = describePlan(readPlan(LIVE) as Plan)
    expect(said).toMatch(/1\. Make a new NotebookLM notebook for this project and attach it here\./)
    expect(said).toMatch(/2\. Put this project’s “briefing” into the notebook/)
    expect(said).toMatch(/3\. Make report from what we put in\. I will ask you before I do\./)
    expect(said).toMatch(/4\. Bring the result back into this project when it is ready/)
    expect(said).not.toMatch(/audio/i)
  })

  it('a project that already has a notebook is told it is used, not doubled', () => {
    const plan = readPlan(LIVE) as Plan
    const resolved: Plan = {
      ...plan,
      steps: plan.steps.map((s) => (s.kind === 'new_notebook' ? { ...s, existing: 'nb-1' } : s)),
    }
    expect(describePlan(resolved)).toMatch(/Use this project’s notebook: it already has one/)
  })

  it('bringing it back is not a step of its own: a notebook alone is still one intention', () => {
    expect(readPlan('Create a notebook for this project, then bring it back here')).toBeNull()
  })

  it('"a new notebook project called X" is still the project step, never a notebook for this project', () => {
    const plan = readPlan(
      'Create a new notebook project called Solar Batteries and make a slide deck and an audio overview',
    )
    expect(kinds(plan)).toEqual(['project', 'generate', 'generate'])
  })
})

describe('live 1211 bug 5: the dial decides whether the plan waits', () => {
  it('a notebook plan for this project may run on the dial', () => {
    expect(runsOnTheDial(readPlan(LIVE) as Plan)).toBe(true)
  })

  it('a plan that decides which project, or attaches something, always waits', () => {
    const named = readPlan(
      'Create a new notebook project called Solar Batteries and make a slide deck and an audio overview',
    ) as Plan
    expect(runsOnTheDial(named)).toBe(false)
    const created: Plan = {
      ...named,
      steps: named.steps.map((s) =>
        s.kind === 'project' ? { kind: 'create_project', name: s.name } : s,
      ),
    }
    expect(runsOnTheDial(created)).toBe(false)
    expect(
      runsOnTheDial({
        steps: [
          {
            kind: 'attach',
            link: { url: 'https://notebooklm.google.com/notebook/x', kind: 'notebooklm', ref: 'x' },
          },
          { kind: 'generate', artifact: 'report' },
        ],
        project: null,
        instruction: 'x',
      } as unknown as Plan),
    ).toBe(false)
  })

  it('started on the dial, the say-back says so and that generating still asks', () => {
    const said = describePlan(readPlan(LIVE) as Plan, { byDial: true })
    expect(said).toMatch(/set to act, so I have started/)
    expect(said).toMatch(/I will ask you before I generate anything/)
    expect(said).not.toMatch(/Go ahead and I will start/)
  })

  const instruction = readFileSync('src/handlers/instruction.ts', 'utf8')
  const executor = readFileSync('src/handlers/plan.ts', 'utf8')
  const planner = readFileSync('src/agents/plan.ts', 'utf8')

  it('the turn asks the database for the dial and whether this is a person’s own turn', () => {
    const at = instruction.indexOf('const byDial =')
    const block = instruction.slice(at, at + 700)
    expect(block).toMatch(/runsOnTheDial\(plan\)/)
    expect(block).toMatch(/app\.autonomy_for_in\(/)
    expect(block).toMatch(/= 'act'/)
    expect(block).toMatch(/app\.person_provenance\(null, /)
    expect(block).toMatch(/!isBranch/)
  })

  it('the executor re-checks the same facts and never trusts the by_dial claim alone', () => {
    const at = executor.indexOf('const dialStarts =')
    const block = executor.slice(at, at + 900)
    expect(block).toMatch(/approval\.state === 'none'/)
    expect(block).toMatch(/payload\.by_dial === true/)
    expect(block).toMatch(/steps\.every\(\(s\) => DIAL_STEPS\.has/)
    expect(block).toMatch(/app\.autonomy_for_in\(j\.office_id, j\.project_id\) = 'act'/)
    expect(block).toMatch(/app\.person_provenance\(null, j\.parent_job_id\) is not null/)
    expect(executor).toMatch(/: await mayStart\(db, job, approval, 'notebook\.write'\)/)
  })

  it('the executor and the planner agree on which steps the dial may start', () => {
    const list = (src: string, from: string): string[] => {
      const at = src.indexOf(from)
      return [
        ...src
          .slice(at, src.indexOf('\n\n', at))
          .matchAll(
            /'(new_notebook|push_document|generate|add_source|ask|bring_back|attach|project|create_project|use_project|ambiguous_project)'/g,
          ),
      ]
        .map((m) => String(m[1]))
        .sort()
    }
    expect(list(executor, 'const DIAL_STEPS')).toEqual(list(planner, 'export const runsOnTheDial'))
  })

  it('generation keeps its own always-ask gate: the plan only queues it', () => {
    expect(executor).toMatch(
      /child\(db, job, acc\.projectId, 'notebook\.generate', \{ kind: step\.artifact \}\)/,
    )
  })
})
