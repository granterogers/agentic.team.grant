import { describe, expect, it } from 'vitest'
import { recordsetInsert, rowJson } from '../../src/backup/rehearsal-sql.ts'

describe('the restore rehearsal loads through one statement shape (1146)', () => {
  const columns = ['id', 'body', 'meta', 'n']

  it('turns each value into the same string the old literal insert wrote', () => {
    const row = {
      id: 'a',
      body: 'it\'s a \\ "quote"\nline',
      meta: { k: [1, 2] },
      n: 3,
      extra: 'ignored',
    }
    expect(JSON.parse(rowJson(row, columns))).toEqual({
      id: 'a',
      body: 'it\'s a \\ "quote"\nline',
      meta: '{"k":[1,2]}',
      n: '3',
    })
  })

  it('writes null for null, undefined and a missing column', () => {
    expect(JSON.parse(rowJson({ id: null, body: undefined }, columns))).toEqual({
      id: null,
      body: null,
      meta: null,
      n: null,
    })
  })

  it('normalises to the same text for any batch size, so the statement record keeps one entry', () => {
    const one = recordsetInsert('s."t"', columns, [rowJson({ id: 'x' }, columns)])
    const many = recordsetInsert(
      's."t"',
      columns,
      Array.from({ length: 50 }, (_, i) => rowJson({ id: String(i) }, columns)),
    )
    const normalise = (sql: string): string => sql.replace(/'(?:[^']|'')*'/g, '$1')
    expect(normalise(one)).toBe(normalise(many))
    expect(normalise(many).length).toBeLessThan(300)
  })

  it('doubles a single quote inside the literal and quotes column names', () => {
    const sql = recordsetInsert('s."t"', ['we"ird'], [rowJson({ 'we"ird': "o'k" }, ['we"ird'])])
    expect(sql).toContain("o''k")
    expect(sql).toContain('"we""ird" text')
  })
})
