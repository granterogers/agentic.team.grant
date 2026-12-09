-- Proof for 1131: a question about an archived project is not waiting on him, and comes back when the project does.
-- Local replica only; rolls back.
\set ON_ERROR_STOP on
begin;
do $t$
declare
  -- The operator office: since 1166 (#513) public.needs_me is that office's own list.
  a uuid := app.operator_office();
  pa uuid; pb uuid; ba uuid; bb uuid; bo uuid;
begin
  insert into public.projects (office_id, slug, name) values (a, 'zz-arch-a', 'Archive me') returning project_id into pa;
  insert into public.projects (office_id, slug, name) values (a, 'zz-arch-b', 'Keep me') returning project_id into pb;
  insert into public.blockers (office_id, project_id, requested_action, why_needed, consequences_of_delay,
                               approval_options, originating_agent, work_can_continue)
    values (a, pa, 'Create the channel for Archive me?', 'it proposes', 'nothing', array['Yes','No'], 'operations-director', true)
    returning blocker_id into ba;
  insert into public.blockers (office_id, project_id, requested_action, why_needed, consequences_of_delay,
                               approval_options, originating_agent, work_can_continue)
    values (a, pb, 'Create the channel for Keep me?', 'it proposes', 'nothing', array['Yes','No'], 'operations-director', true)
    returning blocker_id into bb;
  insert into public.blockers (office_id, project_id, requested_action, why_needed, consequences_of_delay,
                               approval_options, originating_agent, work_can_continue)
    values (a, null, 'Rotate the token?', 'it proposes', 'nothing', array['Yes','No'], 'operations-director', true)
    returning blocker_id into bo;

  if (select count(*) from public.needs_me where blocker_id in (ba, bb, bo)) <> 3 then
    raise exception 'before archiving, all three are waiting on him';
  end if;

  update public.projects set status = 'archived' where project_id = pa;
  if exists (select 1 from public.needs_me where blocker_id = ba) then
    raise exception 'a question about an archived project is still waiting on him';
  end if;
  if not exists (select 1 from public.needs_me where blocker_id = bb) then raise exception 'an active project''s question was hidden'; end if;
  if not exists (select 1 from public.needs_me where blocker_id = bo) then raise exception 'an office-wide question was hidden'; end if;
  if (select state::text from public.blockers where blocker_id = ba) <> 'open' then
    raise exception 'the blocker itself must stay open; only the view leaves it out';
  end if;

  update public.projects set status = 'paused' where project_id = pb;
  if not exists (select 1 from public.needs_me where blocker_id = bb) then raise exception 'a paused project''s question was hidden'; end if;

  update public.projects set status = 'active' where project_id = pa;
  if not exists (select 1 from public.needs_me where blocker_id = ba) then
    raise exception 'unarchiving did not bring the question back';
  end if;
  raise notice 'PASS 10-archived-project-question';
end $t$;
rollback;
