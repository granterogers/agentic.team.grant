-- A question about a project he has archived is not waiting on him.
--
-- The morning briefing of 3 December said five items were waiting on him. One was "Create the Slack channel
-- #test_pop_up_market for Test Pop-up Market?", asked on 24 November about a project archived since. Archiving a project
-- is the person saying it is not current; a question about it that keeps counting against him is noise in the one list
-- that is meant to be his.
--
-- Fixed in public.needs_me, as 0569 fixed harness traffic, because the view is what all eight readers ask (the briefing,
-- the dashboard, the voice answer, the waiting list and the rest). Nothing is answered, cancelled or deleted: the blocker
-- stays open in public.blockers, and unarchiving the project brings it straight back. 0569's rule still holds, in the
-- only direction it allows: the filter can only exclude, and a blocker with no project (an office-wide question, such as
-- the Slack token) or a project that is active or paused is kept.

create or replace view public.needs_me as
  select b.blocker_id,
         b.project_id,
         b.job_id,
         b.requested_action,
         b.why_needed,
         b.real_deadline,
         b.approval_options,
         b.originating_agent,
         b.work_can_continue,
         b.consequences_of_delay,
         b.created_at,
         b.real_deadline is not null and b.real_deadline <= app.now_utc() as overdue
    from public.blockers b
   where b.state = 'open'::blocker_state
     and not coalesce(app.harness_job(b.job_id), false)
     and not exists (
           select 1 from public.projects p
            where p.project_id = b.project_id
              and p.status = 'archived')
   order by (b.real_deadline is not null and b.real_deadline <= app.now_utc()) desc,
            b.work_can_continue, b.real_deadline, b.created_at;

comment on view public.needs_me is
  'Open blockers that are Grant''s to answer. Excludes harness traffic (0569) and questions about an archived project '
  '(1131; unarchiving brings them back). A blocker with no job or no project is kept, because the filter may only ever '
  'exclude and must never hide a genuine request.';

-- Drive it, because a migration that applies cleanly is not a view that works.
do $drive$
declare
  v_archived int;
  v_kept     int;
begin
  select count(*) into v_archived
    from public.needs_me n join public.projects p using (project_id) where p.status = 'archived';
  if v_archived > 0 then
    raise exception 'needs_me still shows % blocker(s) about an archived project', v_archived;
  end if;
  select count(*) into v_kept
    from public.blockers b
   where b.state = 'open'::blocker_state
     and not coalesce(app.harness_job(b.job_id), false)
     and (b.project_id is null
          or exists (select 1 from public.projects p where p.project_id = b.project_id and p.status <> 'archived'))
     and b.blocker_id not in (select blocker_id from public.needs_me);
  if v_kept > 0 then
    raise exception 'needs_me hid % blocker(s) it must keep', v_kept;
  end if;
end
$drive$;
