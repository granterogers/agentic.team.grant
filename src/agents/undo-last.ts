/*
  "UNDO THE LAST THING YOU DID" UNDOES THE LAST THING THE TEAM DID (QA 7 December 2026, F47 and F49).

  F47: right after Claire created "Book a delivery van for the launch", "Undo the last thing you did." got "Undoing my
  last reply that asked for clarification. No task was created or changed." The task stayed.
  F49: right after the team created a malformed task, "Take it back." got "I can't delete the 'book studio' task -
  that's a destructive action and isn't allowed."

  Both reached the model, which has no undo and so either pretended or refused. Taking back what THIS conversation just
  made is not a delete of something the person owns: the office's own reversal for it exists (app.undo_tasks_from_job,
  which removes only the untouched to-dos one job made, and app.hq_undo for every change that recorded its inverse). So
  it is read here, from the whole message, and performed in code from the conversation's own rows. A to-do the person
  has changed since is left alone and said so; anything older than this chat is never touched by this reader.
*/
import type { SqlExecutor } from '../db/executor.ts'

const UNDO_LAST =
  /^\s*(?:ok(?:ay)?[,.]?\s+|no[,.]?\s+|actually[,.]?\s+|hmm[,.]?\s+)?(?:please\s+)?(?:(?:can|could|would)\s+you\s+(?:please\s+)?)?(?:(?:undo|reverse|revert)\s+(?:(?:the\s+)?last\s+(?:thing|change|one|step)(?:\s+(?:you|the\s+team|they)\s+(?:just\s+)?(?:did|made|added|created|changed))?|what\s+(?:you|the\s+team)\s+(?:just\s+)?(?:did|made|added|created|changed)|that(?:\s+last\s+one)?|it|this)|take\s+(?:it|that|this)\s+back|undo)(?:\s+(?:now|please))?[,.]?(?:\s+please)?\s*[.!?]*\s*$/i

export const asksToUndoLast = (text: string): boolean => UNDO_LAST.test(String(text ?? ''))

export interface Undone {
  readonly kind: 'tasks' | 'action' | 'nothing'
  readonly removed?: number
  readonly kept?: number
  readonly titles?: readonly string[]
  readonly at?: string | null
  readonly description?: string | null
  readonly error?: string | null
}

const quoteList = (titles: readonly string[]): string => {
  const q = titles.map((t) => `“${t}”`)
  if (q.length <= 1) return q[0] ?? ''
  return `${q.slice(0, -1).join(', ')} and ${q.at(-1) ?? ''}`
}

export function undoneReply(u: Undone): string {
  if (typeof u.error === 'string' && u.error !== '') {
    return `I could not undo that: ${u.error}. Nothing was changed.`
  }
  if (u.kind === 'nothing') {
    return 'I have not changed anything in this chat that I can take back, so nothing was undone. Recent activity on the dashboard lists older changes, each with its own Undo.'
  }
  if (u.kind === 'action') {
    return `Undone: ${String(u.description ?? 'the last change I made').replace(/[.\s]+$/, '')}. It is back as it was before.`
  }
  const titles = u.titles ?? []
  const removed = u.removed ?? 0
  const kept = u.kept ?? 0
  const when = u.at === null || u.at === undefined ? '' : ` at ${u.at}`
  if (removed === 0) {
    return `I did not undo it: ${titles.length === 1 ? `the to-do ${quoteList(titles)} has` : 'those to-dos have'} been changed since I added ${titles.length === 1 ? 'it' : 'them'}, so taking ${titles.length === 1 ? 'it' : 'them'} back would lose that. Nothing was changed.`
  }
  const what =
    removed === 1 && titles.length === 1
      ? `the to-do ${quoteList(titles)} I added${when}, so it is off the list`
      : `the ${String(removed)} to-dos I added${when}${titles.length > 0 ? ` (${quoteList(titles.slice(0, 5))})` : ''}, so they are off the list`
  const left =
    kept > 0
      ? ` ${String(kept)} I left alone, because ${kept === 1 ? 'it had' : 'they had'} been changed since.`
      : ''
  const redo =
    titles.length === 1
      ? ` Say “add ${titles[0]}” if you want it back.`
      : ' Ask me to add them again if you want them back.'
  return `Undone: I took back ${what}.${left}${redo}`
}

const lit = (s: string): string => `'${s.replace(/'/g, "''")}'`

/**
 * Take back the most recent change THIS conversation made: the untouched to-dos of the latest earlier turn that made
 * any, or the latest recorded reversible change, whichever is newer.
 */
export async function undoLast(
  db: SqlExecutor,
  jobId: string,
  commandId: string,
  by: string,
): Promise<string> {
  if (!/^[0-9a-f-]{36}$/i.test(commandId)) return undoneReply({ kind: 'nothing' })
  try {
    const { rows } = await db.execute(`
      with self as (
        select office_id, origin_channel, split_part(origin_ref, ':', 1) as chat,
               coalesce(subject, actor) as who, received_at
          from public.inbound_commands
         where command_id = ${lit(commandId)}::uuid and office_id = app.job_office(${lit(jobId)}::uuid)
      ),
      turns as (
        select c.job_id
          from public.inbound_commands c, self
         where c.office_id = self.office_id
           and c.origin_channel = self.origin_channel
           and split_part(c.origin_ref, ':', 1) = self.chat
           and coalesce(c.subject, c.actor) = self.who
           and c.command_id <> ${lit(commandId)}::uuid
           and c.received_at < self.received_at
           and c.received_at > self.received_at - interval '1 day'
           and c.job_id is not null
      ),
      made_by as (
        select j.job_id from public.jobs j, self
         where j.office_id = self.office_id
           and (j.job_id in (select job_id from turns) or j.root_job_id in (select job_id from turns)
                or j.parent_job_id in (select job_id from turns))
      ),
      last_tasks as (
        select t.job_id, max(t.created_at) as at
          from public.tasks t, self
         where t.office_id = self.office_id and t.job_id in (select job_id from made_by)
         group by t.job_id
         order by max(t.created_at) desc limit 1
      ),
      last_action as (
        select a.action_id, a.description, a.performed_at as at
          from public.undoable_actions a, self
         where a.office_id = self.office_id and a.status = 'available'
           and a.job_id in (select job_id from made_by)
         order by a.performed_at desc limit 1
      )
      select (select job_id::text from last_tasks) as task_job,
             (select at from last_tasks) as task_at,
             (select to_char(at at time zone coalesce(app.office_timezone(self.office_id), 'UTC'), 'HH24:MI')
                from last_tasks, self) as task_local,
             (select coalesce(jsonb_agg(t.title order by t.created_at), '[]'::jsonb)
                from public.tasks t, last_tasks l, self
               where t.office_id = self.office_id and t.job_id = l.job_id) as titles,
             (select action_id::text from last_action) as action_id,
             (select description from last_action) as action_description,
             (select at from last_action) as action_at
        from self`)
    const r = rows[0] as
      | {
          task_job: string | null
          task_at: string | null
          task_local: string | null
          titles: unknown
          action_id: string | null
          action_description: string | null
          action_at: string | null
        }
      | undefined
    if (r === undefined || (r.task_job === null && r.action_id === null))
      return undoneReply({ kind: 'nothing' })
    const actionIsNewer =
      r.action_id !== null &&
      (r.task_job === null || new Date(String(r.action_at)) > new Date(String(r.task_at)))
    if (actionIsNewer) {
      const u = await db.execute(
        `select app.hq_undo(app.job_office(${lit(jobId)}::uuid), ${lit(String(r.action_id))}, ${lit(by)}) as r`,
      )
      const got = (u.rows[0] as { r?: { error?: string; ok?: boolean; note?: string } } | undefined)
        ?.r
      if (typeof got?.error === 'string') return undoneReply({ kind: 'action', error: got.error })
      if (got?.ok === false)
        return undoneReply({ kind: 'action', error: got.note ?? 'it could not be undone' })
      return undoneReply({ kind: 'action', description: r.action_description })
    }
    const titles = (
      Array.isArray(r.titles) ? r.titles : typeof r.titles === 'string' ? JSON.parse(r.titles) : []
    ) as string[]
    const u = await db.execute(
      `select app.undo_tasks_from_job(app.job_office(${lit(jobId)}::uuid), ${lit(String(r.task_job))}::uuid) as r`,
    )
    const got = (
      u.rows[0] as { r?: { error?: string; removed?: number; kept?: number } } | undefined
    )?.r
    if (typeof got?.error === 'string') return undoneReply({ kind: 'tasks', error: got.error })
    return undoneReply({
      kind: 'tasks',
      removed: Number(got?.removed ?? 0),
      kept: Number(got?.kept ?? 0),
      titles,
      at: r.task_local,
    })
  } catch (e) {
    return undoneReply({ kind: 'nothing', error: String((e as Error)?.message ?? e).slice(0, 160) })
  }
}
