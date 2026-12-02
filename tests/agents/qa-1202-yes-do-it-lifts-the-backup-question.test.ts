/**
 * QA round of 2 December 2026, handover §5 item 5: "Yes, do it" did nothing.
 *
 * Production: "write the brief for Grant" was answered "Yes, do it" at 14:45:32 and asked again, same job, same action
 * fingerprint, at 14:45:34. `authorize_effect` reports `approved` only when its own verdict was `ask`; at an autonomy where it
 * says `proceed`, the backup-model downgrade turned the step back into `ask` without looking at the answer already given.
 */
import { describe, expect, it } from 'vitest'
import { mayAct } from '../../src/agents/approval.ts'
import type { SqlExecutor } from '../../src/db/executor.ts'

const JOB = '331f85a0-0af9-427a-bfc1-8ffaf7bcf588'

const fakeDb = (answer: string | null, fallback = true, seen: string[] = []): SqlExecutor =>
  ({
    execute: async (sql: string) => {
      seen.push(sql)
      if (sql.includes('app.authorize_effect'))
        return {
          rows: [
            {
              d: {
                verdict: 'proceed',
                action_level: 1,
                approved: false,
                because: 'autonomy allows it',
              },
            },
          ],
        }
      if (sql.includes('job_traces')) return { rows: [{ f: fallback }] }
      if (sql.includes('app.action_answer')) return { rows: [{ a: answer }] }
      return { rows: [] }
    },
  }) as unknown as SqlExecutor

const where = { tool: 'draft.create', job: JOB, fingerprint: 'a91c', projectId: null }

describe('R-QA1202-5: a yes to this exact action lifts the backup-model question', () => {
  it('proceeds, as approved, when he already answered yes for this job and fingerprint', async () => {
    const d = await mayAct(fakeDb('yes'), where)
    expect(d.verdict).toBe('proceed')
    expect(d.approved).toBe(true)
    expect(d.reason).not.toBe('fallback_model')
  })
  it('still asks when nothing has been answered', async () => {
    const d = await mayAct(fakeDb(null), where)
    expect(d.verdict).toBe('ask')
    expect(d.reason).toBe('fallback_model')
  })
  it('still asks when the answer was no or unclear', async () => {
    expect((await mayAct(fakeDb('no'), where)).verdict).toBe('ask')
    expect((await mayAct(fakeDb('unclear'), where)).verdict).toBe('ask')
  })
  it('still asks when the answer cannot be read (fails closed)', async () => {
    const db = {
      execute: async (sql: string) => {
        if (sql.includes('app.action_answer')) throw new Error('down')
        return fakeDb(null).execute(sql)
      },
    } as unknown as SqlExecutor
    expect((await mayAct(db, where)).verdict).toBe('ask')
  })
  it('does not read the answer at all when no backup model served the turn', async () => {
    const seen: string[] = []
    const d = await mayAct(fakeDb('yes', false, seen), where)
    expect(d.verdict).toBe('proceed')
    expect(seen.some((s) => s.includes('app.action_answer'))).toBe(false)
  })
  it('needs the fingerprint: without one there is no exact action to have said yes to', async () => {
    const d = await mayAct(fakeDb('yes'), { tool: 'draft.create', job: JOB, projectId: null })
    expect(d.verdict).toBe('ask')
  })
})
