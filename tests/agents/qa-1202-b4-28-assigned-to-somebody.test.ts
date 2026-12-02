import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { namesAnOwner, withoutTheOwner } from '../../src/agents/due.ts'
import { classifyIntent } from '../../src/agents/intent.ts'
import { personalTaskRequest } from '../../src/agents/mine.ts'
import { taskRequest } from '../../src/agents/tasks.ts'

/*
  QA round of 2 December 2026, B4-28 (Team_HQ_QA_report_v0.117.27).

  Asked: "Add a to-do: call the caterers by Friday, assigned to Emma."
  Came back: "That is on your list for 2026-12-04 — 'Call the caterers , assigned to Emma'".
  On record (read on production): a task on HIS OWN list, titled "Call the caterers , assigned to Emma", nobody assigned,
  and no project, so the QA project's To-dos page and search never showed it.

  Three defects, each fixed and pinned here:
   1. the personal reader took a to-do with a named owner (it is Emma's, not his);
   2. the project reader's title kept the colon ("…: call the caterers");
   3. app.my_task_add dropped the project in its duplicate check (migration 1124).
*/
const SAID = 'Add a to-do: call the caterers by Friday, assigned to Emma.'
const NOW = new Date('2026-12-02T14:48:44Z')

describe('B4-28: a to-do assigned to a colleague is a project task, not his own', () => {
  it('the personal reader declines it, so it does not go on his own list', () => {
    expect(personalTaskRequest(SAID, NOW, 'Europe/London')).toBeNull()
  })

  it('the project reader takes it, and the title has no colon on the front', () => {
    const asked = taskRequest(SAID, classifyIntent(SAID))
    expect(asked).not.toBeNull()
    expect(asked?.title).toBe('call the caterers by Friday')
  })

  it('the owner words come out of the title once the owner is in the assignee column', () => {
    expect(withoutTheOwner('call the caterers, assigned to Emma')).toBe('call the caterers')
    expect(withoutTheOwner('Chase the quote and assign it to Marcus.')).toBe('Chase the quote')
    expect(withoutTheOwner('owner: Daniel')).toBe('owner: Daniel')
  })

  it.each([
    'Add a to-do: call the caterers by Friday, assigned to Emma.',
    'Add a task to chase the printer, assign it to Marcus',
    'New to-do, owner: Daniel, send the invoice',
    'Put the venue walkthrough on the list, owned by Grace',
  ])('an owner named outright is read: %s', (s) => {
    expect(namesAnOwner(s)).toBe(true)
  })

  it.each([
    'Remind me to ask Emma for the figures on Friday',
    'I need to call the caterers by Friday',
    'Add a to-do: check what Emma said about the venue',
  ])('control: a mention is not an owner, and his own to-do stays his: %s', (s) => {
    expect(namesAnOwner(s)).toBe(false)
  })

  it('control: a reminder that mentions a colleague stays on his own list', () => {
    const r = personalTaskRequest(
      'Remind me on Friday to ask Emma for the figures',
      NOW,
      'Europe/London',
    )
    expect(r).not.toBeNull()
  })
})

describe('B4-28: the writer keeps the project it resolved (migration 1124)', () => {
  const sql = readFileSync(
    new URL(
      '../../migrations/1124_a_personal_task_keeps_the_project_it_was_asked_in.sql',
      import.meta.url,
    ),
    'utf8',
  )

  it('rewrites the duplicate check so it no longer selects into v_project', () => {
    expect(sql).toMatch(/into\\s\+v_id\\s\*,\\s\*v_project/)
    expect(sql).toContain("'select t.task_id into v_id from public.tasks t'")
  })

  it('refuses to run when the line it repairs is not there, and proves the repair inside the migration', () => {
    expect(sql).toContain('does not hold the duplicate check 1124 repairs')
    expect(sql).toContain('1124-proof-ok')
  })
})
