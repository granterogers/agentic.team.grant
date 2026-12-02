-- 1125 — an approval to-do reads as a decision, not as work for him (QA round of 2 December 2026, handover §3 item 10)
--
-- A request "write the brief for Grant" was planned by a backup model, which the office does not let act on its own, so
-- the plan stopped for his yes (a blocker, approval options "Yes, do it" / "No, leave it"). 0496 puts every blocker that
-- stops a job on his own list, which is right. But the to-do was titled with the blocker's requested action alone,
-- "write the brief for Grant", so his list told him to write a brief - the team's work - and the QA round read it as two
-- to-dos created unasked.
--
-- The title now says what is being asked of him: "Say yes or no: write the brief for Grant". Nothing else changes: the
-- same trigger condition, the same detail (the blocker's own words), and completing the task still sends the first
-- approval option. Restated in full from the live definition (read on production on 2 December 2026, the 0682 shape).
-- Existing rows are left as they are; the owner confirms the QA items himself.

begin;

create or replace function app.blocker_makes_a_task()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_answer text;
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
     coalesce(new.originating_agent, 'the office'),
     2)
  on conflict do nothing;
  return new;
end;
$function$;

-- Control: the title is the decision form and the trigger condition is unchanged.
do $$
declare
  def text := pg_get_functiondef('app.blocker_makes_a_task'::regproc);
begin
  if position('''Say yes or no: '' || new.requested_action' in def) = 0 then
    raise exception '1125: the approval to-do title was not changed';
  end if;
  if position('if new.work_can_continue then return new; end if;' in def) = 0 then
    raise exception '1125: the trigger condition is not the one 0496 set';
  end if;
end;
$$;

commit;
