/**
 * #292: the offer is asked as a question whose yes is performed in SQL (`todo.offer`), with the plan step's options,
 * and only when it can be: a database that cannot perform the answer, or a question that could not be written, asks
 * nothing.
 */

import { describe, expect, it } from 'vitest'
import { classifyIntent } from '../../src/agents/intent.ts'
import { todoOffer } from '../../src/agents/offer-todo.ts'
import { STEP_OPTIONS } from '../../src/agents/perform.ts'
import type { SqlExecutor } from '../../src/db/executor.ts'
import { askToMakeTodos, TODO_OFFER_KIND } from '../../src/handlers/todo-offer.ts'
import type { BlockerDraft } from '../../src/inference/policy.ts'

const JOB = '11111111-1111-4111-8111-111111111111'
const PROJECT = '44444444-4444-4444-8444-444444444444'
const SAID = 'the funding officer is going to want that paperwork before the tenth'

const fake = (performs: boolean) => {
  const sent: string[] = []
  const db = {
    execute: async (sql: string) => {
      sent.push(sql)
      if (sql.includes('to_regprocedure')) return { rows: [{ ok: performs }] }
      return { rows: [] }
    },
  } as unknown as SqlExecutor
  return { db, sent }
}

const offer = () => {
  const got = todoOffer(
    SAID,
    classifyIntent(SAID),
    new Date('2026-12-09T12:00:00Z'),
    'Europe/London',
  )
  if (got === null) throw new Error('setup: the sentence should be offered')
  return got
}

describe('askToMakeTodos', () => {
  it('R292_asks: raises one question with Yes/No, whose yes files the offered to-do (todo.offer)', async () => {
    const { db } = fake(true)
    const drafts: BlockerDraft[] = []
    const got = await askToMakeTodos(
      db,
      { jobId: JOB, projectId: PROJECT, offer: offer(), staffSlug: 'chief-of-staff' },
      async (_db, draft) => {
        drafts.push(draft)
        return 'b-1'
      },
    )
    expect(got).toEqual({
      sentence: 'Shall I make that a to-do: send the funding officer the paperwork, due the 10th?',
      blockerId: 'b-1',
    })
    expect(drafts).toHaveLength(1)
    const d = drafts[0]
    expect(d?.approvalOptions).toEqual([...STEP_OPTIONS])
    expect(d?.declineOption).toBe(STEP_OPTIONS[1])
    expect(d?.workCanContinue).toBe(true)
    expect(d?.actionFingerprint).toBe(TODO_OFFER_KIND)
    expect(d?.projectId).toBe(PROJECT)
    expect(d?.onAnswer).toEqual({
      option: STEP_OPTIONS[0],
      kind: 'todo.offer',
      payloads: [{ title: 'Send the funding officer the paperwork', due_on: '2026-12-10' }],
    })
  })

  it('R292_cannot_perform: a database without app.answer_todo_offer is never asked a question it cannot answer', async () => {
    const { db } = fake(false)
    let raised = 0
    const got = await askToMakeTodos(
      db,
      { jobId: JOB, projectId: null, offer: offer(), staffSlug: 'chief-of-staff' },
      async () => {
        raised++
        return 'b-1'
      },
    )
    expect(got).toBeNull()
    expect(raised).toBe(0)
  })

  it('R292_not_written: a question that could not be written is not asked, and the failure is recorded', async () => {
    const { db, sent } = fake(true)
    const got = await askToMakeTodos(
      db,
      { jobId: JOB, projectId: null, offer: offer(), staffSlug: 'chief-of-staff' },
      async () => {
        throw new Error('insert refused')
      },
    )
    expect(got).toBeNull()
    expect(sent.some((s) => s.includes('app.cannot(') && s.includes('insert refused'))).toBe(true)
  })
})
