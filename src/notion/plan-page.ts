/**
 * A plan step that writes to Notion (#515, ADR-0093): where it may write, and the one kind of change it makes.
 *
 * WHERE is the dashboard project's own Notion home for documents: the `project_attachments` row with
 * `connector = 'notion'`, `role = 'home'` and `artifact_kind = 'document'`, of a project in the claimed job's office.
 * 0067's unique index allows one such home per project, so there is never a choice to guess at, and a project with
 * none is told so rather than written somewhere else. No other workspace, database or page is reachable from here.
 *
 * THE CHANGE is always a NEW page in that database. A plan step never edits, moves or archives a page somebody else
 * wrote, so what he approves is the whole of what happens and nothing already in Notion is touched. It is undone by
 * moving the page to Notion's trash, from which it can be restored; the office never deletes.
 *
 * The page is recorded as the office's own work (`registerAuthored`, origin `made`, with the job that made it), so the
 * Notion sync does not read it back as source material, and a second run of the same step finds it and writes nothing.
 */
import { readCredential, withJobScope } from '../credentials/deployment.ts'
import type { SqlExecutor } from '../db/executor.ts'
import { NotionClient } from './api.ts'
import { schemaOf } from './structure.ts'
import { fingerprintContent, registerAuthored } from './sync.ts'
import { createPage } from './write.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`

/** The project's own Notion home for documents. */
export interface NotionHome {
  /** The data source the page is created in (`project_attachments.external_ref`). */
  readonly dataSource: string
  readonly name: string
}

/** Who a plan's page is recorded as made by, so it reads as the office's work and not as a source. */
export const PLAN_PAGE_BY = 'notion.write plan step'

/** The dashboard project's own Notion home for documents, or why there is none. */
export const projectNotionHome = async (
  db: SqlExecutor,
  jobId: string,
  projectId: string,
): Promise<NotionHome | { readonly why: string }> => {
  const { rows } = await db.execute(`
    select a.external_ref, a.display_name,
           coalesce((select k.enabled from public.knowledge_connectors k where k.connector = 'notion'), false) as on
      from public.project_attachments a
      join public.projects p on p.project_id = a.project_id
     where a.project_id = ${lit(projectId)}::uuid
       and p.office_id = app.job_office(${lit(jobId)}::uuid)
       and a.connector = 'notion' and a.enabled and a.role = 'home' and a.artifact_kind = 'document'
     limit 2`)
  const found = rows as { external_ref?: string; display_name?: string; on?: boolean }[]
  if (found.length === 0) {
    return {
      why: 'this dashboard project has no Notion database attached for its documents, so there is nowhere to write it',
    }
  }
  if (found.length > 1) {
    return {
      why: 'this dashboard project has more than one Notion home for documents, so which one could not be told',
    }
  }
  const r = found[0] ?? {}
  if (r.on !== true) return { why: 'Notion is switched off, so nothing can be written there' }
  if (typeof r.external_ref !== 'string' || r.external_ref === '') {
    return { why: 'the project’s Notion database could not be read' }
  }
  return { dataSource: r.external_ref, name: String(r.display_name ?? 'its Notion database') }
}

export interface PlanPage {
  readonly jobId: string
  readonly projectId: string
  readonly home: NotionHome
  readonly title: string
  readonly body: string
}

export type PlanPageResult =
  | {
      readonly ok: true
      readonly pageId: string
      readonly url: string
      /** This job had already written exactly this page, so nothing was written again. */
      readonly existed: boolean
      /** Whether the office recorded it as its own work (false: made in Notion, not on the office's record). */
      readonly recorded: boolean
    }
  | { readonly ok: false; readonly note: string }

/** The page this job already wrote with exactly this title and these words, if it did. */
const alreadyWritten = async (db: SqlExecutor, page: PlanPage): Promise<string | null> => {
  const fp = await fingerprintContent(page.body)
  const { rows } = await db.execute(`
    select d.external_ref
      from public.documents d
     where d.office_id = app.job_office(${lit(page.jobId)}::uuid)
       and d.project_id = ${lit(page.projectId)}::uuid
       and d.connector = 'notion' and d.origin = 'made'
       and d.produced_by = ${lit(PLAN_PAGE_BY)}
       and d.produced_by_job = ${lit(page.jobId)}::uuid
       and d.title = ${lit(page.title)}
       and d.content_fingerprint = ${lit(fp)}
     limit 1`)
  const ref = (rows[0] as { external_ref?: unknown } | undefined)?.external_ref
  return typeof ref === 'string' && ref !== '' ? ref : null
}

/** Write the approved page into the project's own Notion home, once. */
export const writePlanPage = async (db: SqlExecutor, page: PlanPage): Promise<PlanPageResult> => {
  const before = await alreadyWritten(db, page).catch(() => undefined)
  if (before === undefined) {
    return {
      ok: false,
      note: 'whether this page was already written could not be checked, so it was not written',
    }
  }
  if (before !== null) return { ok: true, pageId: before, url: '', existed: true, recorded: true }
  // Read on the CLAIMED job's authority, whoever calls this: an office that does not see the deployment is refused it.
  const token = await withJobScope(page.jobId, () =>
    readCredential(db, 'notion.integration_token'),
  ).catch(() => null)
  if (token === null) {
    return { ok: false, note: 'there is no Notion token this work may use, so nothing was written' }
  }
  const client = new NotionClient(token)
  let made: { id: string; url: string }
  try {
    const schema = await schemaOf(client, page.home.dataSource)
    made = await createPage(client, {
      parent: { dataSource: page.home.dataSource },
      title: page.title,
      titleProperty: schema.titleProperty,
      body: page.body,
    })
  } catch (error) {
    return {
      ok: false,
      note: `Notion did not take it (${error instanceof Error ? error.message.slice(0, 160) : 'unknown error'})`,
    }
  }
  if (made.id === '') return { ok: false, note: 'Notion answered without a page' }
  /*
    The page exists now whatever happens next, so a failure to record it is reported, never turned into "nothing was
    written". The step is `external`, so an interrupted run is parked rather than repeated.
  */
  const recorded = await registerAuthored(
    db,
    page.projectId,
    { id: made.id, title: page.title },
    page.body,
    PLAN_PAGE_BY,
    page.jobId,
  ).then(
    () => true,
    () => false,
  )
  return { ok: true, pageId: made.id, url: made.url, existed: false, recorded }
}
