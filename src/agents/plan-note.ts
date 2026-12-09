/**
 * A plan step that writes to NotebookLM (#515, ADR-0093): which notebook, and the one kind of change it makes.
 *
 * It lives with the plan executors, not in `src/notebook/`, because it claims the write in `job_steps`: the Notebook
 * module must never reach into the job engine (§7, `tests/notebook/isolation.test.ts`). It only USES the Notebook
 * module's writer.
 *
 * WHICH NOTEBOOK is the dashboard project's own: its `project_attachments` row with `connector = 'notebooklm'`, of a
 * project in the claimed job's office. The home when there is one; otherwise the one notebook the project reads from;
 * and a project with several and no home is told so rather than written into whichever was found first.
 *
 * THE CHANGE is always one NEW note in that notebook (`create_note`). A plan step never adds a source, generates an
 * artifact, edits or deletes anything there, so what he approves is the whole of what happens. It is undone by deleting
 * the note in NotebookLM; the office never deletes.
 *
 * AT MOST ONCE: the write is claimed in `job_steps` under a name made of the step and the exact content
 * (`claimExternal`) before NotebookLM is called, and the claim is finished only when NotebookLM answered. A second run
 * finds it done and writes nothing; a run that may or may not have reached NotebookLM is parked for a person, never
 * repeated (§7: never blindly retry an ambiguous Notebook write).
 *
 * Credentials are read on the CLAIMED job's authority (`withJobScope`), never as the deployment acting for itself.
 */
import { withJobScope } from '../credentials/deployment.ts'
import type { SqlExecutor } from '../db/executor.ts'
import { claimExternal, failedCleanly, finishStep, type Paused } from '../jobs/checkpoint.ts'
import type { Claimed } from '../jobs/fence.ts'
import { NotebookActionError, NotebookActions } from '../notebook/actions.ts'
import { AmbiguousWriteError } from '../notebook/adapter.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`

/** The project's own NotebookLM notebook. */
export interface ProjectNotebook {
  readonly id: string
  readonly name: string
}

/** The dashboard project's own notebook, or why there is none. */
export const projectNotebook = async (
  db: SqlExecutor,
  jobId: string,
  projectId: string,
): Promise<ProjectNotebook | { readonly why: string }> => {
  const { rows } = await db.execute(`
    select a.external_ref, a.display_name, a.role
      from public.project_attachments a
      join public.projects p on p.project_id = a.project_id
     where a.project_id = ${lit(projectId)}::uuid
       and p.office_id = app.job_office(${lit(jobId)}::uuid)
       and a.connector = 'notebooklm' and a.enabled
     order by case when a.role = 'home' then 0 else 1 end, a.created_at
     limit 3`)
  const found = rows as { external_ref?: string; display_name?: string; role?: string }[]
  if (found.length === 0) {
    return {
      why: 'this dashboard project has no NotebookLM notebook attached, so there is nowhere to write it',
    }
  }
  const home = found.filter((r) => r.role === 'home')
  const chosen = home.length >= 1 ? home[0] : found.length === 1 ? found[0] : undefined
  if (chosen === undefined) {
    return {
      why: 'this dashboard project reads from more than one notebook and none is its home, so which one to write in could not be told',
    }
  }
  if (typeof chosen.external_ref !== 'string' || chosen.external_ref === '') {
    return { why: 'the project’s notebook could not be read' }
  }
  return { id: chosen.external_ref, name: String(chosen.display_name ?? 'its notebook') }
}

export interface PlanNote {
  readonly jobId: string
  readonly held?: Claimed
  readonly notebook: ProjectNotebook
  readonly title: string
  readonly body: string
  /** The step and the exact content: the name the write is claimed under. */
  readonly key: string
}

export type PlanNoteResult =
  | { readonly ok: true; readonly noteId: string | null; readonly existed: boolean }
  | { readonly ok: false; readonly note: string }
  | { readonly ok: 'paused'; readonly pause: Paused }

/** Write the approved note into the project's own notebook, once. */
export const writePlanNote = async (db: SqlExecutor, note: PlanNote): Promise<PlanNoteResult> => {
  const { name, gate, claimedOn } = await claimExternal(
    db,
    note.jobId,
    note.key,
    'perform.notebook.write@1',
    note.jobId,
    note.held,
  )
  if (gate.kind === 'skip') {
    const outcome = gate.outcome as { note?: unknown }
    return {
      ok: true,
      noteId: typeof outcome.note === 'string' ? outcome.note : null,
      existed: true,
    }
  }
  if (gate.kind === 'paused') return { ok: 'paused', pause: gate.pause }
  const actions = await withJobScope(note.jobId, () => NotebookActions.fromVault(db)).catch(
    () => null,
  )
  if (actions === null) {
    // Nothing reached NotebookLM, so the claim is finished as a clean failure and a later yes may try again.
    await failedCleanly(db, claimedOn, name, 'no NotebookLM credential this work may use')
    return {
      ok: false,
      note: 'there is no NotebookLM credential this work may use, so nothing was written',
    }
  }
  let noteId: string | null
  try {
    noteId = await actions.createNote(note.notebook.id, note.body, note.title)
  } catch (error) {
    if (error instanceof AmbiguousWriteError) {
      // It may have reached NotebookLM. The claim stays open, so no run repeats it; a person looks.
      return {
        ok: false,
        note: 'NotebookLM did not say whether the note was written. It will not be written again; check the notebook',
      }
    }
    const why = error instanceof NotebookActionError ? error.detail : 'NotebookLM refused it'
    await failedCleanly(db, claimedOn, name, why)
    return { ok: false, note: `NotebookLM did not take it (${why.slice(0, 160)})` }
  }
  await finishStep(db, claimedOn, name, { note: noteId ?? '' }, noteId ?? undefined)
  return { ok: true, noteId, existed: false }
}
