/**
 * The rows a reply's record claims are checked against (QA round of 2 December 2026; see `record-claims.ts`).
 *
 * Columns, not a statement: they are added to the handler's existing count of what the turn put in the world, so the
 * check costs no extra round trip (the handler's database time is the reply's main cost, handover §4). The SQL and the
 * parser sit together so the column names cannot drift apart.
 *
 *  - `rec_made`: tasks and documents this job and its direct children wrote, and notebooks the connector confirmed,
 *    newest first, at most ten. These are the records a reply may link.
 *  - `rec_tasks`, `rec_docs`: what the same conversation wrote in the last half hour (the 0592 conversation key: the
 *    channel, the thread and the person), so "already on your list from a moment ago" stays true.
 */

import type { MadeRecord, RecordEvidence, RecordKind } from './record-claims.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const recordEvidenceSql = (jobId: string): string => {
  if (!UUID.test(jobId)) return `'[]'::jsonb as rec_made, 0 as rec_tasks, 0 as rec_docs`
  const job = `'${jobId}'::uuid`
  const office = `app.job_office(${job})`
  const tree = `(select ${job} union all select c.job_id from public.jobs c where c.office_id = ${office} and c.parent_job_id = ${job})`
  const same = `join public.inbound_commands c on c.job_id = x.job_id and c.office_id = ${office}
                join public.inbound_commands me on me.job_id = ${job} and me.office_id = ${office}`
  const conversation = `c.origin_channel = me.origin_channel
                and split_part(c.origin_ref, ':', 1) = split_part(me.origin_ref, ':', 1)
                and coalesce(c.subject, c.actor) = coalesce(me.subject, me.actor)`
  return `
    (select coalesce(jsonb_agg(m order by m.at desc), '[]'::jsonb) from (
       (select 'task' as kind, t.task_id::text as id, t.title, p.slug, t.created_at as at
          from public.tasks t left join public.projects p on p.project_id = t.project_id
         where t.office_id = ${office} and t.state <> 'cancelled' and t.satisfies_blocker is null
           and t.job_id in ${tree}
         order by t.created_at desc limit 10)
       union all
       (select 'document', d.document_id::text, coalesce(d.title, ''), p.slug, d.created_at
          from public.documents d left join public.projects p on p.project_id = d.project_id
         where d.office_id = ${office} and d.produced_by_job in ${tree}
         order by d.created_at desc limit 10)
       union all
       (select 'notebook', q.job_id::text, '', p.slug, q.created_at
          from public.notebook_sync_queue q left join public.projects p on p.project_id = q.project_id
         where q.office_id = ${office} and q.job_id in ${tree}
           and q.operation = 'create_notebook' and q.state = 'applied'
         limit 3)
       union all
       -- B2-13: a notebook made for this project on this turn is attached to it, not queued.
       (select 'notebook', a.external_ref, a.display_name, p.slug, a.created_at
          from public.project_attachments a
          join public.projects p on p.project_id = a.project_id and p.office_id = ${office}
          join public.jobs j on j.job_id = ${job} and j.office_id = ${office} and j.project_id = a.project_id
         where a.connector = 'notebooklm' and a.created_at >= j.created_at
         limit 3)
     ) m) as rec_made,
    (select count(*) from public.tasks x ${same}
      where x.office_id = ${office} and x.state <> 'cancelled'
        and x.created_at >= app.now_utc() - interval '30 minutes' and ${conversation})::int as rec_tasks,
    (select count(*) from (select d.produced_by_job as job_id, d.created_at from public.documents d
                            where d.office_id = ${office}) x ${same}
      where x.created_at >= app.now_utc() - interval '30 minutes' and ${conversation})::int as rec_docs`
}

const KINDS: readonly RecordKind[] = ['task', 'document', 'notebook']

/** The evidence from the row the handler read, or null when the columns were not there (an older shape, a failure). */
export const recordEvidenceFrom = (
  row: Record<string, unknown> | undefined,
): RecordEvidence | null => {
  if (row === undefined || !('rec_made' in row)) return null
  let raw: unknown
  try {
    raw = typeof row.rec_made === 'string' ? JSON.parse(row.rec_made) : row.rec_made
  } catch {
    return null
  }
  const made: MadeRecord[] = (Array.isArray(raw) ? raw : [])
    .map((m: Record<string, unknown>) => ({
      kind: String(m.kind) as RecordKind,
      id: String(m.id ?? ''),
      title: String(m.title ?? ''),
      slug: m.slug === null || m.slug === undefined ? null : String(m.slug),
    }))
    .filter((m) => KINDS.includes(m.kind) && m.id !== '')
  const count = (k: string): number => Number(row[k] ?? 0) || 0
  return {
    made,
    recent: {
      task: Math.max(count('rec_tasks'), made.filter((m) => m.kind === 'task').length),
      document: Math.max(count('rec_docs'), made.filter((m) => m.kind === 'document').length),
      notebook: made.filter((m) => m.kind === 'notebook').length,
    },
  }
}

/**
 * How many of his messages in this conversation arrived AFTER the one this job answers (QA round of 2 December 2026,
 * B12-69: five questions in thirty seconds, four answers out of order). The same conversation key as above. A UUID-checked
 * job id, as above.
 */
export const laterTurnsSql = (jobId: string): string => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(jobId))
    return 'null::int as later_turns'
  const office = `app.job_office('${jobId}'::uuid)`
  return `(select count(*) from public.inbound_commands c
             join public.inbound_commands me on me.job_id = '${jobId}'::uuid and me.office_id = ${office}
            where c.office_id = ${office} and c.command_id <> me.command_id
              and c.received_at > me.received_at
              and c.origin_channel = me.origin_channel
              and split_part(c.origin_ref, ':', 1) = split_part(me.origin_ref, ':', 1)
              and coalesce(c.subject, c.actor) = coalesce(me.subject, me.actor))::int as later_turns`
}

/**
 * The answer, opened with the question it answers, when he has asked something else since. Without it, an answer that
 * lands after a later question's answer reads as the answer to that one.
 */
export const answeringWhich = (reply: string, asked: string, laterTurns: unknown): string => {
  if (Number(laterTurns ?? 0) <= 0) return reply
  const q = asked.replace(/\s+/g, ' ').trim()
  if (q === '' || reply.startsWith('On “')) return reply
  return `On “${q.length > 90 ? `${q.slice(0, 87)}…` : q}”:\n\n${reply}`
}
