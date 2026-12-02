import { describe, expect, it } from 'vitest'
import { memoDb, type SqlExecutor, type SqlResult } from '../../src/db/executor.ts'

class Fake implements SqlExecutor {
  readonly kind = 'fake'
  readonly singles: string[] = []
  readonly batches: string[][] = []
  constructor(private readonly failBatch = false) {}
  async execute(sql: string): Promise<SqlResult> {
    this.singles.push(sql)
    return { rows: [{ sql }] }
  }
  async executeMany(sqls: readonly string[]): Promise<SqlResult[]> {
    this.batches.push([...sqls])
    if (this.failBatch) throw new Error('boom')
    return sqls.map((sql) => ({ rows: [{ sql }] }))
  }
}

describe('a memo hands a prefetched read back once, and runs everything else as before', () => {
  it('a prefetched read is answered without a second round trip, and only once', async () => {
    const inner = new Fake()
    const db = memoDb(inner)
    await db.prefetch(['select 1', 'select 2'])
    expect((await db.execute('select 1')).rows).toEqual([{ sql: 'select 1' }])
    await db.execute('select 1') // asked again: not kept any more
    expect(inner.singles).toEqual(['select 1'])
    expect(inner.batches).toEqual([['select 1', 'select 2']])
  })
  it('a read that was not prefetched runs alone', async () => {
    const inner = new Fake()
    const db = memoDb(inner)
    await db.prefetch(['select 1'])
    await db.execute('select 9')
    expect(inner.singles).toEqual(['select 9'])
  })
  it('a failed batch keeps nothing, so each read runs alone with its own handling', async () => {
    const inner = new Fake(true)
    const db = memoDb(inner)
    await db.prefetch(['select 1', 'select 2'])
    await db.execute('select 1')
    expect(inner.singles).toEqual(['select 1'])
  })
  it('the same text is not read twice in one batch', async () => {
    const inner = new Fake()
    await memoDb(inner).prefetch(['select 1', 'select 1'])
    expect(inner.batches).toEqual([['select 1']])
  })
})
