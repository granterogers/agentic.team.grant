-- 1158 — an archived project stops asking (QA handoff of 7 December 2026, F67)
--
-- Archiving a project stopped its automations and nothing else: its to-dos stayed on My Tasks, its reminder kept firing,
-- and its open questions stayed in Requests and on Activity. The acceptance: archiving hides or pauses the project's to-dos,
-- reminders and open questions, and unarchiving brings them back.
--
-- Nothing is changed or deleted when a project is archived. Each reader instead asks one question, app.project_live: is
-- the project this row belongs to still live? A row with no project, or one in an active or paused project, is live; one
-- in an archived (or archiving) project is not. Unarchiving sets the status back to active, so every row reappears as it
-- was, with nothing to restore. A reminder that fell due while its project was archived fires on unarchive if it is still
-- inside the grace window app.reminders_due already applies, and is otherwise passed over as any stale reminder is.
--
-- The readers patched, each by one exact line (the 1121 pattern; a marker makes a second run a no-op):
--   app.my_tasks            My Tasks, every bucket and count
--   app.reminders_due       what the worker fires
--   app.pending_decisions   Requests in Settings, and the Activity decisions banner, chip and list
--   app.needs_me_in         the "needs you" list
--   app.needs_me_pressure   its count

create or replace function app.project_live(p_project uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $f$
  select not exists (
    select 1 from public.projects p
     where p.project_id = p_project
       and p.status in ('archived', 'archiving'))
$f$;

comment on function app.project_live(uuid) is
  '1158 (F67): false while the project is archived or being archived; true for no project or a live one. The one rule the '
  'readers of to-dos, reminders and open questions share, so archiving hides them and unarchiving brings them back.';

revoke all on function app.project_live(uuid) from public, anon, authenticated;

do $m$
declare
  v text;
  hits int;
  i int;
  patch record;
begin
  for patch in
    select * from (values
      ('app.my_tasks(uuid,text,integer,text,text,boolean)',
       array[E'       and (p_include_harness or not app.harness_task(t.is_fixture, t.job_id))\n'],
       array[E'       and (p_include_harness or not app.harness_task(t.is_fixture, t.job_id))\n'
             || E'       and app.project_live(t.project_id) -- 1158 (F67)\n']),
      ('app.reminders_due(uuid,interval)',
       array[E'     and t.remind_at is not null\n'],
       array[E'     and t.remind_at is not null\n'
             || E'     and app.project_live(t.project_id) -- 1158 (F67)\n']),
      ('app.pending_decisions(uuid)',
       array[E'     and not coalesce(app.harness_job(b.job_id), false);\n',
             E'          and not coalesce(app.harness_job(b.job_id), false)\n'],
       array[E'     and not coalesce(app.harness_job(b.job_id), false)\n'
             || E'     and app.project_live(b.project_id); -- 1158 (F67)\n',
             E'          and not coalesce(app.harness_job(b.job_id), false)\n'
             || E'          and app.project_live(b.project_id)\n']),
      ('app.needs_me_in(uuid)',
       array[E'     and not coalesce(app.harness_job(b.job_id), false)\n'],
       array[E'     and not coalesce(app.harness_job(b.job_id), false)\n'
             || E'     and app.project_live(b.project_id) -- 1158 (F67)\n']),
      ('app.needs_me_pressure(uuid)',
       array[E'    and not coalesce(app.harness_job(job_id), false);\n'],
       array[E'    and not coalesce(app.harness_job(job_id), false)\n'
             || E'    and app.project_live(project_id); -- 1158 (F67)\n'])
    ) as t(sig, olds, news)
  loop
    v := pg_get_functiondef(patch.sig::regprocedure);
    if position('1158 (F67)' in v) > 0 then
      continue;
    end if;
    for i in 1 .. array_length(patch.olds, 1) loop
      hits := (length(v) - length(replace(v, patch.olds[i], ''))) / length(patch.olds[i]);
      if hits <> 1 then
        raise exception '%: line % was found % times, expected once', patch.sig, i, hits;
      end if;
      v := replace(v, patch.olds[i], patch.news[i]);
    end loop;
    execute v;
  end loop;
end
$m$;
