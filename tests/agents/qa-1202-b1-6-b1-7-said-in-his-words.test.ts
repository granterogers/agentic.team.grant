import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { inventedMentionFor } from '../../src/agents/honest-replies.ts'
import { capabilityInWords, RECONSIDERED } from '../../src/agents/satisfied.ts'

/*
  QA round of 2 December 2026 (Team_HQ_QA_report_v0.117.27), read on production (outputs):
  B1-6: "I could not notebook.read: nothing in the project's material matches ... I could not draft.create: ... It tried
        another route: db.read → draft.create." and "Open tasks: QA 7 list B; QA 7 UI test task renamed" (a milestone
        and a cancelled task).
  B1-7: "To fetch the Copify guide you mentioned, I'll need the exact URL" - asked "Research the going rate for a
        freelance copywriter in the UK and cite where the figure comes from." Nothing was mentioned.
*/
describe('B1-6: step names are never said to him', () => {
  it.each([
    ['notebook.read', "read the project's notebook and documents"],
    ['draft.create', 'write it up'],
    ['db.read', "read the project's records"],
    ['task.create', 'add the to-dos'],
  ])('%s is said as "%s"', (cap, words) => {
    expect(capabilityInWords(cap)).toBe(words)
  })

  it('an unknown step is "one of the steps", never its name', () => {
    expect(capabilityInWords('something.new')).toBe('carry out one of the steps')
  })

  it('"It tried another route: db.read → draft.create" is said in words', () => {
    const said = RECONSIDERED.tookAnother('db.read → draft.create')
    expect(said).toBe("It tried another route: read the project's records, then write it up.")
    expect(said).not.toMatch(/[a-z]\.[a-z]/)
  })

  it('the pursue reply names the step through capabilityInWords', () => {
    const src = readFileSync(new URL('../../src/handlers/pursue.ts', import.meta.url), 'utf8')
    expect(src).toContain('`I could not ${capabilityInWords(s.o.capability)}:')
    expect(src).not.toContain('`I could not ${s.o.capability}:')
  })

  it('"open tasks" are what the To-dos page shows: not cancelled, not a milestone, not an approval step', () => {
    const src = readFileSync(new URL('../../src/agents/perform.ts', import.meta.url), 'utf8')
    const read = src.slice(src.indexOf("'db.read': {"), src.indexOf("'notebook.read'"))
    expect(read.match(/state not in \('done', 'cancelled'\)/g)).toHaveLength(2)
    expect(
      read.match(/not coalesce\(is_milestone, false\) and satisfies_blocker is null/g),
    ).toHaveLength(2)
    expect(read).not.toContain("state <> 'done'")
  })
})

describe('B1-7: "the X you mentioned" only when he did', () => {
  const HIS =
    'Research the going rate for a freelance copywriter in the UK and cite where the figure comes from.'
  const B1_7 =
    'To fetch the Copify guide you mentioned, I’ll need the exact URL (or the specific project name/identifier) you want me to read. Please provide that link or reference, and I’ll retrieve the information for you.'

  it('the exact reply: the invented attribution is replaced, and says so', () => {
    const out = inventedMentionFor(B1_7, HIS)
    expect(out).toContain(
      'You did not mention any “Copify guide”, and I have no source of that name, so I have not read one.',
    )
    expect(out).not.toContain('Copify guide you mentioned')
  })

  it('control: something he did mention is left alone', () => {
    expect(
      inventedMentionFor('The copywriter rate you mentioned is about £300 a day.', HIS),
    ).toBeNull()
  })

  it('control: an earlier turn of his counts', () => {
    expect(
      inventedMentionFor(
        'I read the Copify guide you shared.',
        `${HIS}\nHere is the Copify guide: it is in Drive.`,
      ),
    ).toBeNull()
  })

  it('control: a vague "the link you sent" with no distinctive words is not judged', () => {
    expect(inventedMentionFor('I could not open the link you sent.', HIS)).toBeNull()
  })
})
