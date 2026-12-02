import { describe, expect, it } from 'vitest'
import { researchRequest } from '../../src/agents/actions.ts'
import { entitled, noneEntitled } from '../../src/agents/entitled.ts'
import { notebookCreateRequest } from '../../src/agents/notebook-create.ts'
import { readPlan } from '../../src/agents/plan.ts'
import type { HumanWords } from '../../src/agents/turn.ts'
import { makeNotebookForProject, type NotebookMaker } from '../../src/notebook/make-for-project.ts'

/*
  QA round of 2 December 2026, B2-13 (Team_HQ_QA_report_v0.117.27).
  Asked: "Create a Google Notebook called 'QA 7 research notebook' for this project."
  Came back (Team page): "I searched for 'Create a Google Notebook called…'. The search itself did not work (the search
  engine asked me to slow down (http 202))". No notebook made. The retry, "Create a NotebookLM notebook named…", was
  never answered.
*/
const B2_13 = "Create a Google Notebook called 'QA 7 research notebook' for this project."
const RETRY = "Create a NotebookLM notebook named 'QA 7 research notebook'"

describe('B2-13: a notebook for this project is a notebook, not a web search', () => {
  it.each([
    [B2_13, 'QA 7 research notebook'],
    [RETRY, 'QA 7 research notebook'],
    ['Can you make a new notebook called Venue research for the project?', 'Venue research'],
    ['Please set up a notebook named “Supplier notes” in this project', 'Supplier notes'],
    ['create a google notebooklm notebook titled Q1 Planning', 'Q1 Planning'],
  ])('reads: %s', (said, title) => {
    expect(notebookCreateRequest(said)).toEqual({ title })
  })

  it('the exact B2-13 sentence and its retry are no longer web research', () => {
    expect(researchRequest(B2_13)).toBeNull()
    expect(researchRequest(RETRY)).toBeNull()
  })

  it('control: a Google product named in a search request does not stop the search', () => {
    expect(researchRequest('Search the web for how to share a Google Drive folder')).not.toBeNull()
    expect(researchRequest('Google the Employment Rights Act 2025')).not.toBeNull()
  })

  it('control: "my Google Drive" alone is not the web', () => {
    expect(researchRequest('Look into what is in my Google Drive')).toBeNull()
  })

  it.each([
    'Create a new notebook project called AI Learning',
    'Make a new project called Venue with a notebook',
    'Should we create a notebook called Venue research?',
    "Don't create a notebook called Venue research",
    'Emma said to create a notebook called Venue research',
    'If it helps, create a notebook called Venue research',
    'Create a notebook',
    'What is in the notebook called Venue research?',
  ])('control: not this request: %s', (said) => {
    expect(notebookCreateRequest(said)).toBeNull()
  })

  it('control: the planner still owns a new notebook PROJECT', () => {
    expect(
      readPlan(
        'Create a new notebook project called AI Learning and make an audio overview and a slide deck',
      ),
    ).not.toBeNull()
  })

  it('reaches the handler through `entitled`, and a forwarded message makes nothing', () => {
    const words = B2_13 as unknown as HumanWords
    expect(entitled.notebookCreate(words)).toEqual({ title: 'QA 7 research notebook' })
    expect(noneEntitled.notebookCreate(words)).toBeNull()
  })
})

describe('B2-13: making it, and saying only what happened', () => {
  type Row = Record<string, unknown>
  const db = (row: Row | undefined) => {
    const asked: string[] = []
    return {
      asked,
      db: {
        execute: async (sql: string) => {
          asked.push(sql)
          return { rows: row === undefined ? [] : [row] }
        },
      } as never,
    }
  }
  const maker =
    (existing: { id: string; title: string }[], made: string[] = []) =>
    async (): Promise<NotebookMaker> => ({
      createNotebook: async (title) => {
        made.push(title)
        return { id: 'nb-new', title }
      },
      notebooks: async () => existing,
    })
  const JOB = '00000000-0000-4000-8000-000000000001'
  const PROJECT = '00000000-0000-4000-8000-000000000002'
  const attached = {
    first: true,
    name: 'QA throwaway 7',
    r: { attachment_id: 'a' },
    slug: 'qa-throwaway-7',
  }

  it('makes it, attaches it as the project notebook, and gives both links', async () => {
    const made: string[] = []
    const { db: d, asked } = db(attached)
    const said = await makeNotebookForProject(
      d,
      JOB,
      PROJECT,
      'QA 7 research notebook',
      maker([], made),
    )
    expect(made).toEqual(['QA 7 research notebook'])
    expect(said).toContain(
      'I made the notebook “QA 7 research notebook” in NotebookLM: https://notebooklm.google.com/notebook/nb-new',
    )
    expect(said).toContain(
      'attached to “QA throwaway 7” as the project’s notebook: https://ai-team-hq.vercel.app/p/qa-throwaway-7',
    )
    expect(asked[0]).toContain(
      "app.hq_attach(app.job_office('00000000-0000-4000-8000-000000000001'::uuid)",
    )
    expect(asked[0]).toContain("'nb-new'")
  })

  it('a notebook already called that is used, never a second one', async () => {
    const made: string[] = []
    const { db: d } = db({ ...attached, first: false })
    const said = await makeNotebookForProject(
      d,
      JOB,
      PROJECT,
      'QA 7 research notebook',
      maker([{ id: 'nb-old', title: 'qa 7  Research Notebook' }], made),
    )
    expect(made).toEqual([])
    expect(said).toContain('You already have a notebook called')
    expect(said).toContain('https://notebooklm.google.com/notebook/nb-old')
    expect(said).toContain('alongside the notebook it already had')
  })

  it('not connected: says so with the settings link and makes nothing', async () => {
    const { db: d, asked } = db(attached)
    const said = await makeNotebookForProject(d, JOB, PROJECT, 'X', async () => null)
    expect(said).toContain('NotebookLM is not connected')
    expect(said).toContain('https://ai-team-hq.vercel.app/settings/google')
    expect(asked).toHaveLength(0)
  })

  it('a failed listing stops before anything is made', async () => {
    const made: string[] = []
    const { db: d } = db(attached)
    const said = await makeNotebookForProject(d, JOB, PROJECT, 'X', async () => ({
      createNotebook: async (t) => {
        made.push(t)
        return { id: 'n', title: t }
      },
      notebooks: async () => {
        throw new Error('quota')
      },
    }))
    expect(made).toEqual([])
    expect(said).toMatch(/will not risk making a second one\. Nothing was created\./)
  })

  it('made but not attached: says both halves', async () => {
    const { db: d } = db({ ...attached, r: { error: 'no project called x' } })
    const said = await makeNotebookForProject(d, JOB, PROJECT, 'X', maker([]))
    expect(said).toContain('I made the notebook')
    expect(said).toContain('I could not attach it to this project (no project called x)')
  })
})
