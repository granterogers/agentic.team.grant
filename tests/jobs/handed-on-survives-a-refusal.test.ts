/**
 * #441: a turn that handed the work on keeps its composed hand-off sentence when the coherence gate refuses the rest.
 *
 * Live, 4 December (job 68e055aa, the P4 acceptance office): the lead convened a colleague, its own model text then
 * claimed "25 tasks" it never read, the gate refused it (rightly) and the whole turn retried three times ~45 s apart. The
 * colleague had answered in 10 s; the lead's "will come back" landed 0.2 s before the synthesis.
 *
 * The sentences are read from `sayWhatHappened` itself, so a rewording there cannot silently stop this from matching.
 */
import { describe, expect, it } from 'vitest'
import { type CanonicalOutcome, sayWhatHappened } from '../../src/agents/outcome.ts'
import type { SqlExecutor, SqlResult } from '../../src/db/executor.ts'
import { handedOnSentence } from '../../src/jobs/worker.ts'

const JOB = '68e055aa-8c47-4f24-bdbf-654bb83285c3'
const base: CanonicalOutcome = {
  wanted: 1,
  landed: 0,
  pendingActions: 0,
  awaitingApproval: false,
  missing: [],
  capabilityRefused: false,
  attempt: 1,
  maxAttempts: 4,
  settled: false,
  asked: true,
}

/** A database whose only answer is how many live children the job handed on. */
const children = (n: number): SqlExecutor & { readonly asked: string[] } => {
  const asked: string[] = []
  return {
    kind: 'stub',
    asked,
    execute: async (sql: string): Promise<SqlResult> => {
      asked.push(sql)
      return { rows: [{ n }] }
    },
  }
}

const findings1 = sayWhatHappened({ ...base, pendingActions: 1, findingsOnly: true }) ?? ''
const findings2 = sayWhatHappened({ ...base, pendingActions: 2, findingsOnly: true }) ?? ''
const pieces = sayWhatHappened({ ...base, pendingActions: 2 }) ?? ''
const fabricated = 'Risk: you have 25 tasks open and the deposit is overdue.'

describe('R441 — the hand-off sentence survives a refusal of the rest', () => {
  it.each([
    ['one colleague, findings', findings1],
    ['two colleagues, findings', findings2],
    ['handed on in pieces', pieces],
  ])('%s: the composed sentence alone goes out', async (_label, sentence) => {
    expect(sentence).not.toBe('')
    expect(await handedOnSentence(children(1), JOB, `${sentence} ${fabricated}`)).toBe(sentence)
  })

  it('asks about the children of exactly this job, and leaves the synthesis out of the count', async () => {
    const db = children(1)
    await handedOnSentence(db, JOB, `${findings1} ${fabricated}`)
    expect(db.asked.join('\n')).toContain(JOB)
    expect(db.asked.join('\n')).toMatch(/office\.synthesise/)
  })

  it('CONTROL: with nothing actually handed on (or every child failed), there is no sentence to keep — it retries', async () => {
    expect(await handedOnSentence(children(0), JOB, `${findings1} ${fabricated}`)).toBeNull()
  })

  it.each([
    ['a model answer with no hand-off', fabricated],
    ['the hand-off words somewhere other than the start', `${fabricated} ${findings1}`],
    [
      'a sentence waiting on HIM, which is not a hand-off',
      sayWhatHappened({ ...base, pendingActions: 1, awaitingApproval: true }) ?? '',
    ],
    ['the "not done" sentence', sayWhatHappened(base) ?? ''],
  ])('CONTROL: %s keeps nothing', async (_label, body) => {
    expect(await handedOnSentence(children(1), JOB, body)).toBeNull()
  })
})
