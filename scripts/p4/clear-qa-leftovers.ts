/**
 * Resolves the items the 2 December QA round left in the owner's office, on his instruction of 2 December ("fix 1 to 7
 * without me": recommendation 5, confirm or clear the QA leftovers). Reversible where the product allows: requests are
 * declined (never accepted), to-dos cancelled, the suggestion declined, the lesson retracted, the project archived (not
 * purged, so its evidence stays recoverable). Through the same gateway actions the page uses, signed in as the owner.
 *
 *   ALLOW_PRODUCTION_CHECKS=1 ALLOW_PRODUCTION_WRITES=1 npx tsx scripts/p4/clear-qa-leftovers.ts
 */
import '../../src/safety/require-production-writes.ts'
import { act, grantSession } from './lib.ts'

const token = (await grantSession()).access_token
const steps: [string, string, Record<string, unknown>][] = [
  [
    'decline the Slack channel request',
    'answer_blocker',
    { p_blocker_id: '8cefabec-8941-4499-a5eb-65190f1c83f4', p_answer: 'No, not now' },
  ],
  [
    'decline "write the brief for Grant"',
    'answer_blocker',
    { p_blocker_id: '45a03af0-c3c6-4edf-aa9d-e6a7854b42fe', p_answer: 'No, leave it' },
  ],
  [
    'cancel the to-do "QA 7 list B"',
    'task_state',
    { p_task_id: 'ec84d3e6-75a4-4558-a2b6-23031f8149d5', p_state: 'cancelled' },
  ],
  [
    'cancel the to-do "write the brief for Grant"',
    'task_state',
    { p_task_id: '2dd0bddc-5641-4f3a-a631-ca6d2d3b02da', p_state: 'cancelled' },
  ],
  [
    'decline the suggestion "Forget that I prefer short answers."',
    'suggestion_decide',
    { p_suggestion_id: '0e1d4472-775a-4eb1-9e88-fbcd24b4db2b', p_accept: false },
  ],
  [
    'retract the lesson "Remember that I prefer short answers."',
    'lesson_retract',
    { p_lesson_id: '12df5c4c-4f8c-4f03-ac3b-0f3feed7292b' },
  ],
  ['archive the project "QA throwaway 7"', 'project_archive', { p_slug: 'qa-throwaway-7' }],
]
for (const [what, action, args] of steps) {
  const r = await act(token, action, args)
  console.log(
    `${r.status === 200 ? 'ok  ' : 'FAIL'} ${what}: HTTP ${String(r.status)} ${JSON.stringify(r.json ?? r.text).slice(0, 160)}`,
  )
}
