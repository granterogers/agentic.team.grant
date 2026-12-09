-- 1162 — a blocker raised by harness work files a task that says it is harness work (#380 item 4)
--
-- app.blocker_makes_a_task (0496, last restated by 1125) puts every blocker that stops a job on his own list. It wrote
-- added_by as the originating agent whatever the job was. public.tasks.is_fixture is GENERATED from added_by (0173), so
-- a task filed for a harness job was flagged real at the moment it was written, and every reader that asks only
-- tasks.is_fixture showed it as genuine work. app.task_add already decides this in the writer (0369): a harness job's
-- task is added by 'verify:<who>'. The trigger now asks the same question, app.harness_job, and uses the same prefix.
--
-- Nothing else changes: the trigger condition, the decision title (1125), the detail and the answer are as before.
-- Restated in full from 1125.

begin;

create or replace function app.blocker_makes_a_task()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_answer text;
  v_by     text;
begin
  /*
    Only a blocker that actually STOPS the job. A blocker raised while work
    continues is a question, and a question belongs in Settings > Requests
    rather than on a to-do list -- putting every one of them on his list is
    how a list stops being read.
  */
  if new.work_can_continue then return new; end if;
  if new.job_id is null then return new; end if;

  v_answer := new.approval_options[1];
  if v_answer is null then return new; end if;

  /*
    HARNESS WORK IS LABELLED BY THE WRITER (1162, #380). tasks.is_fixture is
    generated from added_by, so the prefix is the only way to say it, exactly
    as app.task_add does (0369).
  */
  v_by := coalesce(new.originating_agent, 'the office');
  if app.harness_job(new.job_id) then
    v_by := 'verify:' || v_by;
  end if;

  insert into public.tasks
    (office_id, project_id, title, detail, state, assigned_to_human, job_id,
     satisfies_blocker, satisfies_answer, added_by, priority)
  values
    (new.office_id, new.project_id,
     /*
       A DECISION, SAID AS ONE (1125). The requested action alone read as work
       for him: "write the brief for Grant" on his own list.
     */
     left('Say yes or no: ' || new.requested_action, 500),
     /*
       The task says WHY, because a task called "Authorize Google Drive" with
       no context is one he will look at in a week and not know the cost of
       leaving. The blockers own words, not a summary of them.
     */
     new.why_needed ||
       case when coalesce(new.consequences_of_delay, '') = '' then ''
            else ' If it waits: ' || new.consequences_of_delay end,
     'todo', true, new.job_id,
     new.blocker_id, v_answer,
     v_by,
     2)
  on conflict do nothing;
  return new;
end;
$function$;

-- Control: the harness question is asked, and 1125's title and 0496's condition are kept.
do $$
declare
  def text := pg_get_functiondef('app.blocker_makes_a_task'::regproc);
begin
  if position('if app.harness_job(new.job_id) then' in def) = 0 then
    raise exception '1162: the harness question is not asked';
  end if;
  if position('''Say yes or no: '' || new.requested_action' in def) = 0 then
    raise exception '1162: the decision title (1125) was lost';
  end if;
  if position('if new.work_can_continue then return new; end if;' in def) = 0 then
    raise exception '1162: the trigger condition is not the one 0496 set';
  end if;
end;
$$;

commit;
