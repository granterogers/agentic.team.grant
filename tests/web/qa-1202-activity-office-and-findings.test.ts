/*
  QA round of 2 December 2026, handover §5 item 14: Activity showed "A former team member" and many "Recorded a finding" rows.
  The actor was "office" (the office acting for itself), and the rows were the worker's commit receipts (finding.committed),
  4,743 of 4,771 action-ledger rows in the owner's office in fourteen days. Migration 1126 makes those receipts diagnostic.
*/
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JavaScript module
import { describe as describeEvent } from '../../web/studio/bc/activity-model.js'

const crew = [{ slug: 'emma', staffSlug: 'research-director', name: 'Emma' }]

describe('the office acting for itself is Team HQ, not a former team member', () => {
  it('names an "office" agent row as Team HQ', () => {
    const d = describeEvent({ actor_kind: 'agent', actor: 'office', summary: 'x' }, { crew })
    expect(d.who).toBe('Team HQ')
    expect(d.tone).toBe('system')
  })
  it('control: a slug the roster does not know is still a former team member', () => {
    expect(describeEvent({ actor_kind: 'agent', actor: 'retired-director' }, { crew }).who).toBe(
      'A former team member',
    )
  })
  it('control: a known specialist keeps their name', () => {
    expect(describeEvent({ actor_kind: 'agent', actor: 'research-director' }, { crew }).who).toBe(
      'Emma',
    )
  })
})

describe('1126: a committed finding is bookkeeping', () => {
  const sql = readFileSync(
    new URL(
      '../../migrations/1126_a_committed_finding_is_bookkeeping_not_activity.sql',
      import.meta.url,
    ),
    'utf8',
  )
  it('lists finding.committed and job.committed as diagnostic, projected, derived', () => {
    for (const t of ['finding.committed', 'job.committed'])
      expect(sql).toMatch(
        new RegExp(
          `\\('${t.replace('.', '\\.')}', '[a-z]+', 'projected', 'diagnostic', 'debug', false,`,
        ),
      )
    expect(sql.match(/'derived'\)/g)?.length).toBe(2)
  })
  it('deletes and rewrites nothing', () => {
    expect(sql).not.toMatch(/\b(delete|truncate|update public\.events)\b/i)
  })
})
