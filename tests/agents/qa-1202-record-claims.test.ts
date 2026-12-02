import { describe, expect, it } from 'vitest'
import {
  honestAboutRecords,
  type MadeRecord,
  type RecordEvidence,
  recordClaims,
  recordLink,
} from '../../src/agents/record-claims.ts'

/*
  QA round of 2 December 2026 (Team_HQ_QA_report_v0.117.27). The owner's rule: never say "done", "set" or "on your list"
  unless the write returned a record id, and show the link. The wordings below are the round's, quoted.
*/
const NONE: RecordEvidence = { made: [], recent: { task: 0, document: 0, notebook: 0 } }
const CATERERS: MadeRecord = {
  kind: 'task',
  id: '378ae7f0-fca7-454a-a7d5-b2c1b6ac70d8',
  title: 'call the caterers by Friday',
  slug: 'qa-throwaway-7',
}

describe('B5-37: "Reminder set… created as a task" with no record behind it', () => {
  const B5_37 = "Reminder set: 'Venue deposit' on the 15th at 10:00. It's been created as a task."

  it('reads both sentences as task claims', () => {
    expect(recordClaims(B5_37).map((c) => c.kind)).toEqual(['task', 'task'])
  })

  it('takes both out and says plainly that nothing was created', () => {
    const out = honestAboutRecords(B5_37, NONE)
    expect(out).not.toBeNull()
    expect(out).not.toMatch(/Reminder set/)
    expect(out).not.toMatch(/created as a task/)
    expect(out).toMatch(/No to-do or reminder was created/)
  })

  it('with a curly apostrophe, as a model writes it', () => {
    const out = honestAboutRecords(B5_37.replace("It's", 'It’s'), NONE)
    expect(out).toMatch(/No to-do or reminder was created/)
  })

  it('keeps the rest of the answer around the claim', () => {
    const out = honestAboutRecords(
      `The deposit is due on the 15th, according to the venue's terms. ${B5_37} Let me know the amount.`,
      NONE,
    )
    expect(out).toMatch(/^The deposit is due on the 15th/)
    expect(out).toMatch(/Let me know the amount\./)
    expect(out).not.toMatch(/Reminder set/)
  })
})

describe('B4-28: "That is on your list for 2026-12-04" is said only with the task on record', () => {
  const B4_28 = 'That is on your list for 2026-12-04 — "Call the caterers , assigned to Emma".'

  it('is a task claim', () => {
    expect(recordClaims(B4_28)).toHaveLength(1)
  })

  it('with no task, it is replaced', () => {
    expect(honestAboutRecords(B4_28, NONE)).toMatch(/No to-do or reminder was created/)
  })

  it('with the task this turn wrote, it stays and gains the link to the task', () => {
    const out = honestAboutRecords(B4_28, {
      made: [CATERERS],
      recent: { task: 1, document: 0, notebook: 0 },
    })
    expect(out).toContain('That is on your list for 2026-12-04')
    expect(out).toContain(
      'https://ai-team-hq.vercel.app/p/qa-throwaway-7/tasks/378ae7f0-fca7-454a-a7d5-b2c1b6ac70d8',
    )
  })

  it('"already on your list" about a task the same conversation made a moment ago is true and stays', () => {
    const again =
      'That is already on your list from a moment ago — "Call the caterers". I have not added it twice.'
    expect(
      honestAboutRecords(again, { made: [], recent: { task: 1, document: 0, notebook: 0 } }),
    ).toBeNull()
  })
})

describe('the other ways the same claim is made', () => {
  it.each([
    "I've added it to your to-do list.",
    'Task created: chase the printer.',
    'I have set you a reminder for Friday at 9.',
    'Done. It is now in your tasks.',
    'The to-do has been added for Emma.',
    'All five are on your list now.',
  ])('task claim: %s', (s) => {
    expect(recordClaims(s).map((c) => c.kind)).toEqual(['task'])
    expect(honestAboutRecords(s, NONE)).toMatch(/No to-do or reminder was created/)
  })

  it.each([
    "I've created the document 'QA 7 brief' with three sections.",
    'The brief has been saved to Docs & Files.',
    'I saved it as a document in this project.',
  ])('document claim: %s', (s) => {
    expect(recordClaims(s).map((c) => c.kind)).toEqual(['document'])
    expect(honestAboutRecords(s, NONE)).toMatch(/No document was created/)
  })

  it.each([
    "I've created the Google Notebook 'QA 7 research notebook'.",
    'The notebook has been created and linked to this project.',
  ])('notebook claim: %s', (s) => {
    expect(recordClaims(s).map((c) => c.kind)).toEqual(['notebook'])
    expect(honestAboutRecords(s, NONE)).toMatch(/No Google Notebook was created/)
  })

  it('a document written does not license a task claim (each kind needs its own record)', () => {
    const out = honestAboutRecords("I've written the brief and added a to-do to review it.", {
      made: [{ kind: 'document', id: 'd1', title: 'QA 7 brief', slug: 'qa-throwaway-7' }],
      recent: { task: 0, document: 1, notebook: 0 },
    })
    expect(out).toMatch(/No to-do or reminder was created/)
  })
})

describe('controls: what is not a claim is left alone', () => {
  it.each([
    'I will add a to-do once you confirm the date.',
    'Shall I set a reminder for the 15th?',
    'If you want, I can create a task for it.',
    'No task has been created yet, because I need a title.',
    "I haven't added anything to your list.",
    'You said the reminder was set for Friday.',
    'Nothing was created: I need the date first.',
    'The venue deposit is due on the 15th.',
    'I could not create the notebook: Google refused the request.',
  ])('%s', (s) => {
    expect(recordClaims(s)).toEqual([])
    expect(honestAboutRecords(s, NONE)).toBeNull()
  })
})

describe('links', () => {
  it('a personal task with no project links to My Tasks', () => {
    expect(recordLink({ ...CATERERS, slug: null })).toBe('https://ai-team-hq.vercel.app/tasks')
  })

  it('a link the reply already holds is not added twice', () => {
    const said = `That is on your list for 2026-12-04. ${recordLink(CATERERS)}`
    expect(
      honestAboutRecords(said, { made: [CATERERS], recent: { task: 1, document: 0, notebook: 0 } }),
    ).toBeNull()
  })
})
