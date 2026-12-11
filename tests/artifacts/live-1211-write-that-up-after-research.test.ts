/**
 * Live test of 11 December 2026, bug 6: "Write that up as a two-page briefing document for this project", right after a
 * web search, was refused ("anything I wrote now would be invented"). The pages a search keeps are documents of the
 * project with their addresses, so the brief that leans back on the search is handed that search's pages. Unsourced
 * chat is still not material (the replica proof `live-1211-research-door` holds both halves against the database).
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RESEARCH_WINDOW, refersToEarlierWork } from '../../src/artifacts/research-material.ts'

describe('live 1211 bug 6: a brief that leans back on earlier work is recognised', () => {
  it.each([
    'Write that up as a two-page briefing document for this project.',
    'Turn it into a report',
    'Make those into a PDF',
    'Write up the research as a briefing',
    'Turn your findings into a two-page PDF',
    'Put the search results into a document',
    'Write up what you found as a PDF',
    'Make a report of what you looked up',
  ])('leans back: %s', (said) => {
    expect(refersToEarlierWork(said)).toBe(true)
  })

  it.each([
    'Write a briefing document about home battery storage for this project',
    'Make a PDF report on the venue options',
    'Write up this project as a two-page summary',
    'Draft a report of this week',
  ])('stands alone: %s', (said) => {
    expect(refersToEarlierWork(said)).toBe(false)
  })

  it('looks back a day, the conversation window', () => {
    expect(RESEARCH_WINDOW).toBe('24 hours')
  })
})

describe('live 1211 bug 6: the wiring', () => {
  const instruction = readFileSync('src/handlers/instruction.ts', 'utf8')
  const artifact = readFileSync('src/handlers/artifact.ts', 'utf8')
  const material = readFileSync('src/artifacts/research-material.ts', 'utf8')

  it('the turn hands the latest search to the report job only when the brief leans back on it', () => {
    expect(instruction).toMatch(
      /!refersToEarlierWork\(turn\.kept\)\s*\?\s*null\s*:\s*await latestResearch\(/,
    )
    expect(instruction).toMatch(
      /'research_job', \$\{researched === null \? 'null::text' : lit\(researched\.jobId\)\}/,
    )
  })

  it('a file refused for lack of material is still refused: the search is looked up only when there is material', () => {
    expect(instruction).toMatch(/nothingToWriteFrom !== null \|\|\s*!refersToEarlierWork/)
  })

  it("the report gathers that search's pages by id, alongside its own retrieval", () => {
    expect(artifact).toMatch(/researchPages\(db, job\.jobId, projectId, researchJob\)/)
    expect(artifact).toMatch(/\.\.\.priorIds, \.\.\.researchIds/)
  })

  it('only browser pages of that search, in this office and project, still in play', () => {
    expect(material).toMatch(/d\.produced_by_job = /)
    expect(material).toMatch(/connector = 'browser'/)
    expect(material).toMatch(/app\.document_in_play\(/)
    expect(material).toMatch(/app\.job_office\(/)
  })
})
