-- 1155 - an answer lists the to-dos it made (QA handoff of 7 December 2026, W1c; Grant's "Do now" rank 3)
--
-- Replies said "Added it" for 1 of 12 items (F13, F26) and filed a to-do called "the usual" (R27), and nothing on the
-- screen beside the reply showed what had really been stored. Each answer in the chat record now carries `changes`: the
-- to-dos the job behind that answer made, read from public.tasks itself (title, state, date, project). Team HQ draws one
-- chip per to-do under the answer, with Open and Undo, so a reply that claims more or less than was stored is visible at
-- once, after a reload too.
--
-- Read by job, so public.tasks gains an index on job_id (the undo-by-job path, app.undo_tasks_from_job, reads it too).

create index if not exists tasks_job_id_idx on public.tasks (job_id) where job_id is not null;

-- conversation_history: one more field on each answered row (the 1121 pattern: one line that must appear exactly once).
do $m$
declare
  v text;
  hits int;
  old_line constant text := E'''undelivered'',   coalesce(dstate.failed, 0)';
  new_line constant text := E'''undelivered'',   coalesce(dstate.failed, 0),\n'
    || E'        ''changes'',       (select coalesce(jsonb_agg(jsonb_build_object( -- 1155 (W1c)\n'
    || E'                             ''kind'', ''todo'', ''id'', t.task_id, ''title'', t.title, ''state'', t.state,\n'
    || E'                             ''due_on'', t.due_on, ''project'', p.slug, ''project_name'', p.name)\n'
    || E'                           order by t.created_at, t.task_id), ''[]''::jsonb)\n'
    || E'                           from (select t0.* from public.tasks t0\n'
    || E'                                  where t0.job_id = o.job_id and t0.office_id = p_office\n'
    || E'                                  order by t0.created_at, t0.task_id limit 25) t\n'
    || E'                           left join public.projects p on p.project_id = t.project_id and p.office_id = p_office)';
begin
  v := pg_get_functiondef('app.conversation_history(uuid,uuid,integer,timestamptz)'::regprocedure);
  if position('1155 (W1c)' in v) > 0 then
    return;
  end if;
  hits := (length(v) - length(replace(v, old_line, ''))) / length(old_line);
  if hits <> 1 then
    raise exception 'app.conversation_history: the undelivered line was found % times, expected once', hits;
  end if;
  execute replace(v, old_line, new_line);
end
$m$;
