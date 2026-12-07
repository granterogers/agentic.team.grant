import { describe, expect, it, vi } from 'vitest'
import type { SqlExecutor } from '../../src/db/executor.ts'
import { drain } from '../../src/jobs/worker.ts'

/*
  Ledger R48. One stranded job made the recovery sweep raise and every tick
  abort before dequeuing, for 87 minutes of production.

  #375 item 5: this used to match the source of `worker.ts` with a regex, so a
  refactor that kept the behaviour went red and one that lost it could stay
  green. It now drives the real `drain` with a database whose recovery sweep
  throws, and asserts on what the worker DID: it still asked the queue for work.

  The SQL half (0599 contains each stalled row and sends a committing job
  somewhere legal) is proved on a replica by `scripts/isolated/recovery-matrix.sh`
  and `scripts/isolated/duplicate-while-stalled.ts`, where it can actually run.
*/

const database = (sweep: 'throws' | 'ok') => {
  const sql: string[] = []
  const db: SqlExecutor = {
    kind: 'stub-sweep-database',
    execute: async (statement: string) => {
      sql.push(statement)
      if (statement.includes('app.recover_stalled_jobs()')) {
        if (sweep === 'throws') throw new Error('recover_stalled_jobs: invalid transition')
        return { rows: [] }
      }
      // The queue is empty: the drain stops after asking once.
      return { rows: [] }
    },
  } as unknown as SqlExecutor
  return { db, sql }
}

const review = async () => ({ verdict: 'pass', notes: '' }) as never

describe('R48 a failing recovery sweep does not stop the queue', () => {
  it('the drain asks the queue for work after the sweep throws', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { db, sql } = database('throws')
    await expect(drain(db, 'worker-test', [], review, 1)).resolves.toBeDefined()
    const swept = sql.findIndex((s) => s.includes('app.recover_stalled_jobs()'))
    const asked = sql.findIndex((s) => s.includes('app.dequeue_job('))
    expect(swept).toBeGreaterThanOrEqual(0)
    expect(asked).toBeGreaterThan(swept)
    expect(quiet).toHaveBeenCalledWith(
      expect.stringMatching(/recovery sweep failed, draining anyway/),
    )
    quiet.mockRestore()
  })

  it('CONTROL: a sweep that succeeds is followed by the same dequeue', async () => {
    const { db, sql } = database('ok')
    await drain(db, 'worker-test', [], review, 1)
    expect(sql.some((s) => s.includes('app.dequeue_job('))).toBe(true)
  })

  it('recover: false skips the sweep and still dequeues', async () => {
    const { db, sql } = database('throws')
    await drain(db, 'worker-test', [], review, 1, { recover: false })
    expect(sql.some((s) => s.includes('app.recover_stalled_jobs()'))).toBe(false)
    expect(sql.some((s) => s.includes('app.dequeue_job('))).toBe(true)
  })
})
