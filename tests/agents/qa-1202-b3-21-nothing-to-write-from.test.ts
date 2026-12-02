import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { nothingToWriteFromReply } from '../../src/agents/nothing-to-write-from.ts'

/*
  QA round of 2 December 2026, B3-21 (Team_HQ_QA_report_v0.117.27), read on production (outputs):
  "Create a document called 'QA 7 brief' with a heading and three sections about the project's goals." in a project with
  no documents got, 14 s apart, "Writing that up as a PDF from what this project holds - I will send you the file when it
  is done." and "I have nothing read in on this project to write a report FROM ... I have not made a file."
*/
describe('B3-21: nothing to write from is said once, before anything is promised', () => {
  const said = nothingToWriteFromReply('QA throwaway 7', 'qa-throwaway-7')

  it('says no file was made, why, and where to add a document', () => {
    expect(said).toMatch(
      /^I have not made a file: “QA throwaway 7” holds no documents or filed mail yet/,
    )
    expect(said).toContain('https://ai-team-hq.vercel.app/p/qa-throwaway-7/documents')
  })

  it('promises nothing the report writer will not do', () => {
    expect(said).not.toMatch(/I will send you|tell me what it should say/i)
  })

  it('the handler checks the material before it promises, and the promise is only sent when there is some', () => {
    const src = readFileSync(new URL('../../src/handlers/instruction.ts', import.meta.url), 'utf8')
    const at = src.indexOf('const nothingToWriteFrom =')
    const writing = src.indexOf('const writingFile =')
    expect(at).toBeGreaterThan(0)
    expect(at).toBeLessThan(writing)
    expect(src.slice(at, writing)).toContain('app.document_in_play(')
    expect(src.slice(at, writing)).toContain('app.mail_for_project(')
    expect(src.slice(writing, writing + 400)).toContain(': nothingToWriteFrom !== null')
  })
})
