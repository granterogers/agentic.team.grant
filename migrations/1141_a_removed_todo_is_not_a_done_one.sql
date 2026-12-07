begin;

-- #375 item 6: a to-do you remove is not a to-do you finished.
--
-- "Remove task" sets the task's state to 'cancelled' (web/studio/bc/wire.js, task_state). app.studio_tasks returned
-- cancelled rows, and the page counts cancelled as finished with (0594: cancelled is not open), so a removed to-do came
-- back under Done with a tick, and counted towards "n of m done". The Wellness sample showed 20 removed to-dos as done.
--
-- The one place this is answered is here: a cancelled task is left out of the project's list, so every reader of this
-- function (the To-dos page, the project bundle in 0582, the My Tasks splice in 0483) stops drawing it. The row stays in
-- public.tasks; nothing is deleted, and putting it back is the same task_state write with another state.
--
-- Identical to 1097's body otherwise: one condition added to the WHERE clause. It replaces app.studio_tasks only.

create or replace function app.studio_tasks(p_project_id uuid)
  returns jsonb
  language sql
  stable security definer
  set search_path to ''
as $function$
  with harness as materialized (
    select distinct tk.job_id from public.tasks tk where tk.project_id = p_project_id and tk.job_id is not null
  ), judged as materialized (
    select h.job_id, app.harness_job(h.job_id) as is_harness from harness h
  ), zone as materialized (
    -- The zone of the office that owns the project: the same clock my_tasks reads (1027). Read once.
    select app.office_timezone((select p.office_id from public.projects p where p.project_id = p_project_id)) as tz
  )
  select coalesce(jsonb_agg(jsonb_build_object(
            'id', tk.task_id,
            'title', tk.title,
            'note', tk.detail,
            'who', st.slug,
            'state', case
              when tk.state = 'done' then 'done'
              when tk.state = 'doing' then 'doing'
              when tk.due_on is not null
               and tk.due_on <= (app.now_utc() at time zone z.tz)::date + 7
                then 'due' else null end,
            'due', case when tk.due_on is null then null
                        else format('Due %s', to_char(tk.due_on, 'FMDD FMMonth')) end,
            'blocked', tk.blocked_on,

            -- The raw half, for the editor. Named so it cannot be mistaken for
            -- the rendered half sitting next to it.
            'state_raw', tk.state,
            'due_on', tk.due_on,
            'starts_on', tk.starts_on,
            'priority', tk.priority,
            'milestone', tk.is_milestone,
            'parent', tk.parent_task_id,
            -- When it joined the project. The one key here that a tick cannot
            -- move, which is the whole reason it is here: it is what lets the
            -- page keep a completed row where Grant left it.
            'created', tk.created_at,
            -- Grant's own, on the project it belongs to (#259). Marked
            -- rather than hidden: the project is where he decides, and a
            -- list that mixes his errands with the team's work without
            -- saying which is which is the same defect as showing them twice.
            'mine', tk.assigned_to_human,
            'labels', to_jsonb(tk.labels)
          ) order by
            case tk.state when 'doing' then 0 when 'blocked' then 1
                          when 'todo' then 2 else 3 end,
            tk.due_on nulls last), '[]'::jsonb)
    from public.tasks tk
    left join public.staff st on st.staff_id = tk.assignee_staff
    left join judged j on j.job_id = tk.job_id
    cross join zone z
   -- The same test as app.harness_task(is_fixture, job_id), with the job's answer taken from judged.
   where tk.project_id = p_project_id
     and not coalesce(tk.is_fixture, false)
     and not coalesce(j.is_harness, false)
     -- #375 item 6: a removed to-do is not drawn, under Done or anywhere else.
     and tk.state <> 'cancelled'
$function$;

commit;
