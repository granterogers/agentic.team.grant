/**
 * 1021 asks an assistant's research to be started with the words the instruction handler recognises. The SQL string and
 * the recogniser are two halves; this reads the first out of the migration and feeds it to the second, so changing either
 * alone turns it red (a name appearing in a file is not evidence that anything calls it).
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { researchRequest } from '../../src/agents/actions.ts'

const sql = readFileSync('migrations/1021_the_audit_of_the_candidate_closes_seven_gaps.sql', 'utf8')

describe('mcp_start_research', () => {
  const literal = /v_text := '([^']+)' \|\| btrim\(p_topic\)/.exec(sql)?.[1] ?? ''
  it('opens with words researchRequest turns into a web lookup', () => {
    expect(literal).not.toBe('')
    expect(researchRequest(`${literal}churn benchmarks for SaaS`)).not.toBeNull()
  })
  it('control: research into our own material is not a web lookup', () => {
    /*
      The control used to be the sentence 1021 replaced ("Research this for the project and report what you find, with
      sources: ..."). Since the live test of 11 December 2026 (bug 1, ADR-0106) asking for sources is itself a request for
      the web, so that sentence is now a lookup too; the recogniser still declines research into what we already hold.
    */
    expect(
      researchRequest(
        'Research this for the project and report what you find, with sources: churn benchmarks',
      ),
    ).not.toBeNull()
    expect(
      researchRequest('Research what our documents say about churn benchmarks, with sources'),
    ).toBeNull()
  })
})

describe('the duties that must ship switched off', () => {
  it('1021 switches calendar-event-sync off and asserts drive-index and it stay off', () => {
    expect(sql).toMatch(
      /update public\.responsibilities set enabled = false\s+where slug = 'calendar-event-sync'/,
    )
    expect(sql).toMatch(/slug in \('drive-index', 'calendar-event-sync'\) and enabled/)
  })
})

describe('no window in which a duty is on', () => {
  it('0906 (written as 0897) inserts calendar-event-sync switched off, so migrating in order never leaves it running before 1021', () => {
    const s = readFileSync('migrations/0906_project_calendar_events.sql', 'utf8')
    expect(s).toMatch(
      /insert into public\.responsibilities \(slug, staff_id, description, job_kind, period_minutes, office_id, enabled\)\s+select 'calendar-event-sync'[\s\S]*?'calendar\.sync_events', 15, r\.office_id, false\s+from/,
    )
  })
})
