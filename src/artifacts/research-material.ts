/**
 * What the office found on the web for a project is material the project holds (live test of 11 December 2026, bug 6).
 *
 * After a research turn, "Write that up as a two-page briefing document for this project" was refused: "I write
 * documents only from what a project holds, so anything I wrote now would be invented." The rule is right and stays: a
 * document is written from the project's material, never from chat. But a web search the office itself ran in this
 * project keeps every page it read as a document of the project (`app.record_browser_page`: origin `source`, connector
 * `browser`, `produced_by_job` the search), each with its address. Those pages ARE material the project holds, with their
 * sources, so "that" can be written up from them, and the PDF's sources page names each address.
 *
 * What is NOT material, and never becomes it here: a team answer in the chat (prose, no page behind it), and a search
 * that kept nothing. Both leave no document, so the request for a file is refused exactly as before.
 *
 * The report's own retrieval searches the project by the words of the brief, and "write that up as a briefing" shares
 * no words with a page about home batteries, so a brief that leans back on the conversation is given the latest
 * search's pages explicitly (`research_job` on the job), in addition to whatever its own search finds.
 */

import { leansBack } from '../agents/research-question.ts'
import type { SqlExecutor } from '../db/executor.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** "Write THAT up", "turn the research into a briefing", "what you found": the brief is about an earlier answer. */
export const refersToEarlierWork = (words: string): boolean =>
  leansBack(words) ||
  /\b(?:the|your|that|this|those|these)\s+(?:research|findings|results|search(?:\s+results)?|sources|pages)\b|\bwhat\s+you\s+(?:found|looked\s+up|researched|read)\b/i.test(
    words,
  )

/** How recent a search must be to be "that". A day: the conversation window `app.conversation_work` uses. */
export const RESEARCH_WINDOW = '24 hours'

/**
 * The most recent web search in this project that finished and kept at least one page still in play, or null.
 * Scoped to the claimed job's office and the project, so another office's or project's search is never "that".
 */
export async function latestResearch(
  db: SqlExecutor,
  jobId: string,
  projectId: string,
): Promise<{ jobId: string; pages: number } | null> {
  if (!UUID.test(jobId) || !UUID.test(projectId)) return null
  const { rows } = await db.execute(`
    select j.job_id::text as id,
           (select count(*) from public.documents d
             where d.office_id = j.office_id and d.project_id = j.project_id
               and d.produced_by_job = j.job_id and d.connector = 'browser'
               and app.document_in_play(d.state, d.origin, d.project_id, d.connector, d.external_parent_ref))::int as pages
      from public.jobs j
     where j.office_id = app.job_office(${lit(jobId)}::uuid)
       and j.project_id = ${lit(projectId)}::uuid
       and j.kind = 'web.research'
       and j.state = 'complete'
       and j.finished_at >= app.now_utc() - interval '${RESEARCH_WINDOW}'
     order by j.finished_at desc
     limit 5`)
  const found = (rows as { id: string; pages: number }[]).find((r) => Number(r.pages) > 0)
  return found === undefined ? null : { jobId: String(found.id), pages: Number(found.pages) }
}

/**
 * The pages a search kept for this project, oldest first (the order they were read), for the report to write from.
 * Only documents in play with text: an archived or empty page is not material.
 */
export async function researchPages(
  db: SqlExecutor,
  jobId: string,
  projectId: string,
  researchJob: string,
): Promise<readonly string[]> {
  if (!UUID.test(jobId) || !UUID.test(projectId) || !UUID.test(researchJob)) return []
  const { rows } = await db.execute(`
    select d.document_id::text as id
      from public.documents d
     where d.office_id = app.job_office(${lit(jobId)}::uuid)
       and d.project_id = ${lit(projectId)}::uuid
       and d.produced_by_job = ${lit(researchJob)}::uuid
       and d.connector = 'browser'
       and coalesce(d.content_chars, 0) > 0
       and app.document_in_play(d.state, d.origin, d.project_id, d.connector, d.external_parent_ref)
     order by d.created_at, d.document_id
     limit 12`)
  return (rows as { id: string }[]).map((r) => String(r.id))
}
