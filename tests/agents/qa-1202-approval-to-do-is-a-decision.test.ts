import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/*
  QA round of 2 December 2026 (handover §3 item 10): "write the brief for Grant" was planned by a backup model, stopped
  for his yes, and 0496's trigger put a to-do on his list titled "write the brief for Grant" - work for him, as it read.
  Migration 1125 titles it as the decision it is.
*/
describe('an approval to-do reads as a decision (migration 1125)', () => {
  const sql = readFileSync(
    new URL('../../migrations/1125_an_approval_to_do_reads_as_a_decision.sql', import.meta.url),
    'utf8',
  )
  it('the title is "Say yes or no: <the requested action>"', () => {
    expect(sql).toContain("left('Say yes or no: ' || new.requested_action, 500)")
  })
  it('the trigger condition and the answer it sends are unchanged', () => {
    expect(sql).toContain('if new.work_can_continue then return new; end if;')
    expect(sql).toContain('v_answer := new.approval_options[1];')
    expect(sql).toContain("'todo', true, new.job_id,")
  })
  it('it proves the change inside the migration and refuses otherwise', () => {
    expect(sql).toContain('1125: the approval to-do title was not changed')
  })
})
