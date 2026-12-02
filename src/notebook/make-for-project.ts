/**
 * A NEW NOTEBOOK FOR THE PROJECT THE CONVERSATION IS IN (QA round of 2 December 2026, B2-13).
 *
 * Asked: "Create a Google Notebook called 'QA 7 research notebook' for this project." Nothing could do it: the planner's
 * only notebook step makes a PROJECT around a new notebook, so the sentence fell through to web search.
 *
 * What this does, in order, and what each step refuses:
 *   1. NotebookLM must be connected (a credential in the Vault). If not, it says so and gives the settings link.
 *   2. His notebooks are listed FIRST. A notebook already called that is used, never a second one beside it (the
 *      duplicate "AI learning" / "AI Learning" is why plan.ts reads before it creates). A failed listing stops here: an
 *      unknown answer must not become "so I will make a new one".
 *   3. Otherwise the notebook is made.
 *   4. It is attached to the project through `app.hq_attach`: as the project's home notebook when it has none, as a
 *      source when it already has one.
 * Every sentence it returns is written in code from what happened, with the link, so nothing is claimed that was not done.
 */
import type { SqlExecutor } from '../db/executor.ts'
import { NotebookActions } from './actions.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
const notebookUrl = (id: string): string => `https://notebooklm.google.com/notebook/${id}`
const normalise = (v: string): string => v.toLowerCase().replace(/\s+/g, ' ').trim()

/** The seam the tests use; production passes `NotebookActions.fromVault`. */
export interface NotebookMaker {
  notebooks(): Promise<readonly { id: string; title: string }[]>
  createNotebook(title: string): Promise<{ id: string; title: string }>
}

export async function makeNotebookForProject(
  db: SqlExecutor,
  jobId: string,
  projectId: string,
  title: string,
  maker: () => Promise<NotebookMaker | null> = () => NotebookActions.fromVault(db),
): Promise<string> {
  const actions = await maker()
  if (actions === null) {
    return (
      `I have not made the notebook “${title}”: NotebookLM is not connected to the office, so there is nothing I can make it with. ` +
      'Connect Google at https://ai-team-hq.vercel.app/settings/google and ask again.'
    )
  }

  let theirs: readonly { id: string; title: string }[]
  try {
    theirs = await actions.notebooks()
  } catch (error) {
    return (
      `I have not made the notebook “${title}”: I could not read your existing notebooks to check it is not already there ` +
      `(${String((error as Error).message).slice(0, 160)}), and I will not risk making a second one. Nothing was created.`
    )
  }

  const same = theirs.find((n) => normalise(n.title) === normalise(title))
  let notebook: { id: string; title: string }
  let madeNow = false
  if (same !== undefined) {
    notebook = same
  } else {
    try {
      notebook = await actions.createNotebook(title)
      madeNow = true
    } catch (error) {
      return (
        `I could not make the notebook “${title}”: NotebookLM said ${String((error as Error).message).slice(0, 200)}. ` +
        'Nothing was created.'
      )
    }
  }

  const { rows } = await db.execute(`
    with p as (
      select p.slug, p.name,
             not exists (select 1 from public.project_attachments a
                          where a.project_id = p.project_id and a.connector = 'notebooklm' and a.enabled) as first
        from public.projects p
       where p.project_id = ${lit(projectId)}::uuid and p.office_id = app.job_office(${lit(jobId)}::uuid)
    )
    select p.slug, p.name, p.first,
           app.hq_attach(app.job_office(${lit(jobId)}::uuid), p.slug, 'notebooklm', ${lit(notebook.id)},
                         case when p.first then 'home' else 'source' end,
                         case when p.first then 'artifact' else null end,
                         ${lit(notebook.title)}) as r
      from p
  `)
  const row = rows[0] as
    | { slug: string; name: string; first: boolean; r: { error?: string } | null }
    | undefined
  const link = notebookUrl(notebook.id)
  const opening = madeNow
    ? `I made the notebook “${notebook.title}” in NotebookLM: ${link}`
    : `You already have a notebook called “${notebook.title}”, so I used it rather than make a second one: ${link}`
  if (row === undefined || row.r === null || row.r?.error !== undefined) {
    return `${opening}\n\nI could not attach it to this project${
      row?.r?.error === undefined ? '' : ` (${String(row.r.error).slice(0, 160)})`
    }, so it is not linked here yet.`
  }
  return `${opening}\n\nIt is attached to “${row.name}”${
    row.first ? ' as the project’s notebook' : ' alongside the notebook it already had'
  }: https://ai-team-hq.vercel.app/p/${row.slug}`
}
