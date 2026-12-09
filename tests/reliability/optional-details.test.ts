/**
 * Forensic F5 (COS-121, COS-123): an optional detail does not hold up work that can start.
 *
 * The Canary Coworking incident, 15 October 2026, 15:45: the office answered a request it could act on by asking for "a
 * precise Gmail search term", "the Notion workspace" and "the preferred assignee for any follow-up tasks". None of the
 * three is Grant's to supply (registry 1079; DEC-012). These pin the planner's half: when a plan has runnable steps, such
 * an entry is moved out of `unreachable` (what he is told the office cannot do) into `refused` (kept, auditable), and
 * everything else stays exactly as it was.
 */
import { describe, expect, it } from 'vitest'
import {
  type Capability,
  type GoalPlan,
  isOptionalDetail,
  planFor,
  withoutOptionalAsks,
} from '../../src/agents/goal.ts'

const CANARY_ASKS = [
  'a precise Gmail search term',
  'which Notion workspace to put the summaries in',
  'the preferred assignee for any follow-up tasks',
]

const step = (id: string, capability: string) => ({
  id,
  capability,
  why: 'x',
  needs: [] as string[],
  specialist: null,
  audience: 'office' as const,
})
const planOf = (steps: ReturnType<typeof step>[], unreachable: string[]): GoalPlan => ({
  goal: 'g',
  steps,
  unreachable,
  refused: [],
  how: 'model',
  why: null,
  model: null,
})

describe('F5: the three Canary details are the office’s to settle', () => {
  it.each(CANARY_ASKS)('R_F5 "%s" is recognised as an optional detail', (ask) => {
    expect(isOptionalDetail(ask)).toBe(true)
  })

  it('R_F5 a plan that can start keeps every step and no longer tells him it needs them', () => {
    const plan = planOf([step('s1', 'gmail.search'), step('s2', 'task.create')], CANARY_ASKS)
    const got = withoutOptionalAsks(plan)
    expect(got.steps.map((s) => s.capability)).toEqual(['gmail.search', 'task.create'])
    expect(got.unreachable).toEqual([])
    // Kept, not lost: each is recorded as refused with the reason.
    expect(got.refused).toHaveLength(3)
    expect(got.refused.every((r) => r.includes('settles itself'))).toBe(true)
  })

  it('R_F5 through the planner: a model plan that lists them beside runnable steps runs, and they are not said', async () => {
    const catalogue: readonly Capability[] = [
      { tool: 'db.read', level: 0, enabled: true, inReply: true, purpose: 'Read.', verbs: [] },
      { tool: 'task.create', level: 1, enabled: true, inReply: true, purpose: 'Task.', verbs: [] },
    ]
    const said =
      'Scan my Gmail for the co-living replies and then create tasks for anything that needs a reply, ' +
      'so that I have something concrete to pick up later.'
    const content = JSON.stringify({
      goal: 'Follow up the co-living replies',
      steps: [
        {
          id: 's1',
          capability: 'db.read',
          why: 'find the replies',
          needs: [],
          specialist: null,
          audience: 'office',
        },
        {
          id: 's2',
          capability: 'task.create',
          why: 'note what needs a reply',
          needs: ['s1'],
          specialist: null,
          audience: 'grant',
        },
      ],
      unreachable: [...CANARY_ASKS, 'book the flights'],
    })
    const got = await planFor(
      said,
      catalogue,
      [{ slug: 'chief-of-staff', title: 'Chief of Staff' }],
      {
        complete: async () => ({ content, model: 'test/model' }),
      } as never,
    )
    expect(got.how).toBe('model')
    expect(got.steps.map((s) => s.id)).toEqual(['s1', 's2'])
    // Real unreachable work is still named (#60); only the optional details went.
    expect(got.unreachable).toEqual(['book the flights'])
  })
})

describe('controls: nothing else changes', () => {
  it('a plan with NO steps keeps the question: nothing can start without it, so asking is right', () => {
    const plan = planOf([], ['a precise Gmail search term'])
    expect(withoutOptionalAsks(plan)).toBe(plan)
  })

  it('real unreachable work beside runnable steps is still named to him', () => {
    const plan = planOf(
      [step('s1', 'db.read')],
      ['send a WhatsApp message to the landlord', 'book the flights'],
    )
    expect(withoutOptionalAsks(plan)).toBe(plan)
  })

  it.each([
    'send a WhatsApp message to the landlord',
    'book the flights',
    'pay the deposit',
    'read the PDF attached to the letter',
  ])('"%s" is not an optional detail', (entry) => {
    expect(isOptionalDetail(entry)).toBe(false)
  })

  it('a fallback plan is returned untouched', () => {
    const fb: GoalPlan = { ...planOf([], CANARY_ASKS), how: 'fallback', why: 'x' }
    expect(withoutOptionalAsks(fb)).toBe(fb)
  })
})
