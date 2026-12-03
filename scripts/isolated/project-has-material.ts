/**
 * Give a replica project one document in play, so a request for a file reaches the path a proof is about.
 *
 * Since the QA round of 2 December 2026 (B3-21) a file asked for in a project that holds nothing is answered "I have not
 * made a file: ... holds no documents" before any job is started (src/agents/nothing-to-write-from.ts). A proof whose
 * subject is something else (the duplicate matcher, say) and whose request happens to be "draft the ... report" must
 * not be stopped by that guard, or its control can never see work start. One note in the project is what a real
 * office would have; the guard itself stays on, and its own proofs hold it.
 */
import type { SqlExecutor } from '../../src/db/executor.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`

export async function projectHasMaterial(
  db: SqlExecutor,
  projectId: string,
  tag: string,
): Promise<void> {
  const title = `Venue notes ${tag}`
  const text = `Notes for the venue report ${tag}: capacity, access, catering and the date options.`
  await db.execute(`
    insert into public.documents (office_id, project_id, title, connector, external_ref, content, content_chars,
                                  content_fingerprint, fetched_at, added_by)
    select p.office_id, p.project_id, ${lit(title)}, 'upload', ${lit(`material-${tag}-${projectId}`)}, ${lit(text)},
           ${String(text.length)}, encode(extensions.digest(${lit(title + text + projectId)}, 'sha256'), 'hex'),
           app.now_utc(), 'grant'
      from public.projects p
     where p.project_id = ${lit(projectId)}::uuid
       and not exists (select 1 from public.documents d where d.external_ref = ${lit(`material-${tag}-${projectId}`)})`)
}
