import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { answeringWhich, laterTurnsSql } from '../../src/agents/record-evidence.ts'

/*
  QA round of 2 December 2026, B12-69: five questions in about thirty seconds; four answered within one to three minutes,
  OUT OF ORDER, so each answer sat under a later question and read as its answer. The conversation's question rows carry
  no job, so the page cannot pair them; the office now opens such an answer with the question it answers.
*/
describe('B12-69: an answer says which question it answers when he has asked more since', () => {
  it('opens with the question when later messages exist', () => {
    expect(answeringWhich('Nothing is overdue.', 'What is overdue?', 2)).toBe(
      'On “What is overdue?”:\n\nNothing is overdue.',
    )
  })

  it('a long question is shortened', () => {
    const q = `Summarise ${'the decisions '.repeat(12)}please`
    expect(answeringWhich('Done.', q, 1)).toMatch(/^On “Summarise the decisions .{60,}…”:/)
  })

  it('control: nothing asked since leaves the answer alone', () => {
    expect(answeringWhich('Nothing is overdue.', 'What is overdue?', 0)).toBe('Nothing is overdue.')
    expect(answeringWhich('Nothing is overdue.', 'What is overdue?', null)).toBe(
      'Nothing is overdue.',
    )
  })

  it('control: never prefixed twice', () => {
    const once = answeringWhich('x', 'q?', 1)
    expect(answeringWhich(once, 'q?', 1)).toBe(once)
  })

  it('the count is of his messages in the same conversation after this one, and refuses a non-UUID job', () => {
    const sql = laterTurnsSql('31e2592f-2533-497a-ba00-d40513d62c94')
    expect(sql).toContain('c.received_at > me.received_at')
    expect(sql).toContain("split_part(c.origin_ref, ':', 1) = split_part(me.origin_ref, ':', 1)")
    expect(sql).toContain('coalesce(c.subject, c.actor) = coalesce(me.subject, me.actor)')
    expect(laterTurnsSql("x'; drop table jobs; --")).toBe('null::int as later_turns')
  })

  it('the handler applies it to his own conversation, never to a colleague branch', () => {
    const src = readFileSync(new URL('../../src/handlers/instruction.ts', import.meta.url), 'utf8')
    expect(src).toContain(
      'if (answering && !isBranch) said = answeringWhich(said, turn.said, counted?.later_turns)',
    )
    expect(src).toContain('${laterTurnsSql(job.jobId)}')
  })
})
