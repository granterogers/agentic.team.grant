-- Proof for 1158 (QA F67): archiving a project hides its to-dos, pauses its reminders and hides its open questions; unarchiving
-- brings every one of them back unchanged.
--
-- 1. A project with one of Grant's to-dos, a reminder that is due, and an open approval: all three are listed.
-- 2. Archived: the to-do is not on My Tasks, the reminder is not due, and the approval is in neither Requests
--    (app.pending_decisions, its items and its count) nor the "needs you" list (app.needs_me_in, app.needs_me_pressure).
-- 3. Unarchived: all three are back, and nothing was changed on the rows themselves.
-- Control: a to-do with no project, and one in another live project, stay listed throughout. Local replica only; rolls back.
\set ON_ERROR_STOP on
begin;
do $t$
declare
  a uuid := (select office_id from public.offices where kind = 'person' order by created_at limit 1);
  slug text;
  p uuid;
  other uuid;
  todo uuid;
  loose uuid;
  kept uuid;
  bl uuid;
  n_before int;
  n_press int;
  tasks jsonb;
  due jsonb;
  dec jsonb;
  r jsonb;
begin
  -- A live project with a source attached (an active project must read from somewhere real, ADR-0014, so only one of these
  -- can be brought back by unarchive_project).
  select pr.project_id, pr.slug into p, slug
    from public.projects pr
   where pr.office_id = a and pr.status = 'active'
     and exists (select 1 from public.project_attachments x where x.project_id = pr.project_id and x.enabled)
   order by pr.created_at limit 1;
  if p is null then
    raise exception 'setup: the replica needs an active project with an attachment';
  end if;
  -- Another live project, which is never archived here (rolled back before the commit-time attachment check runs).
  insert into public.projects (office_id, slug, name, status)
    values (a, 'zz1158-' || substr(md5(random()::text), 1, 6), 'Stays live zz1158', 'active')
    returning project_id into other;

  insert into public.tasks (office_id, project_id, title, assigned_to_human, remind_at, added_by)
    values (a, p, 'Call the venue zz1158', true, app.now_utc() - interval '5 minutes', 'grant') returning task_id into todo;
  insert into public.tasks (office_id, project_id, title, assigned_to_human, added_by)
    values (a, null, 'No project zz1158', true, 'grant') returning task_id into loose;
  insert into public.tasks (office_id, project_id, title, assigned_to_human, added_by)
    values (a, other, 'Other project zz1158', true, 'grant') returning task_id into kept;
  n_before := (app.pending_decisions(a) ->> 'count')::int;
  insert into public.blockers (office_id, project_id, requested_action, why_needed, consequences_of_delay, approval_options,
                               originating_agent, work_can_continue)
    values (a, p, 'Book the venue zz1158', 'the date is close', 'the venue goes to someone else', array['Yes', 'No'],
            'Claire', true)
    returning blocker_id into bl;
  n_press := (select count(*) from app.needs_me_in(a));

  -- 1. live: everything is listed
  tasks := app.my_tasks(a, 'all', 500, null, 'smart', false);
  if not exists (select 1 from jsonb_array_elements(tasks) i where i ->> 'id' = todo::text) then
    raise exception 'setup: the project''s to-do is not on My Tasks';
  end if;
  if not exists (select 1 from jsonb_array_elements(app.reminders_due(a)) i where i ->> 'id' = todo::text) then
    raise exception 'setup: the reminder is not due';
  end if;
  if not exists (select 1 from jsonb_array_elements(app.pending_decisions(a) -> 'items') i where i ->> 'id' = bl::text) then
    raise exception 'setup: the approval is not in Requests';
  end if;

  -- 2. archived: nothing from the project is listed
  r := app.archive_project(a, slug, 'grant');
  if not (r ->> 'ok')::boolean then
    raise exception 'archive failed: %', r;
  end if;
  tasks := app.my_tasks(a, 'all', 500, null, 'smart', false);
  if exists (select 1 from jsonb_array_elements(tasks) i where i ->> 'id' = todo::text) then
    raise exception 'an archived project''s to-do is still on My Tasks';
  end if;
  if not exists (select 1 from jsonb_array_elements(tasks) i where i ->> 'id' = loose::text)
     or not exists (select 1 from jsonb_array_elements(tasks) i where i ->> 'id' = kept::text) then
    raise exception 'control: a to-do outside the archived project went missing';
  end if;
  if exists (select 1 from jsonb_array_elements(app.reminders_due(a)) i where i ->> 'id' = todo::text) then
    raise exception 'an archived project''s reminder is still due';
  end if;
  dec := app.pending_decisions(a);
  if exists (select 1 from jsonb_array_elements(dec -> 'items') i where i ->> 'id' = bl::text) then
    raise exception 'an archived project''s question is still in Requests';
  end if;
  if (dec ->> 'count')::int <> n_before then
    raise exception 'the Requests count still counts the archived project''s question (% vs %)', dec ->> 'count', n_before;
  end if;
  if exists (select 1 from app.needs_me_in(a) x where x.blocker_id = bl) then
    raise exception 'an archived project''s question is still on the needs-you list';
  end if;
  if (select count(*) from app.needs_me_in(a)) <> n_press - 1 then
    raise exception 'the needs-you list did not lose exactly the archived question';
  end if;

  -- 3. unarchived: all three are back, the rows untouched
  r := app.unarchive_project(a, slug);
  if not (r ->> 'ok')::boolean then
    raise exception 'unarchive failed: %', r;
  end if;
  if not exists (select 1 from jsonb_array_elements(app.my_tasks(a, 'all', 500, null, 'smart', false)) i
                  where i ->> 'id' = todo::text) then
    raise exception 'the to-do did not come back on unarchive';
  end if;
  if not exists (select 1 from jsonb_array_elements(app.reminders_due(a)) i where i ->> 'id' = todo::text) then
    raise exception 'the reminder did not come back on unarchive';
  end if;
  dec := app.pending_decisions(a);
  if not exists (select 1 from jsonb_array_elements(dec -> 'items') i where i ->> 'id' = bl::text)
     or (dec ->> 'count')::int <> n_before + 1 then
    raise exception 'the question did not come back in Requests on unarchive';
  end if;
  if (select state from public.tasks where task_id = todo) <> 'todo'
     or (select state::text from public.blockers where blocker_id = bl) <> 'open' then
    raise exception 'archiving changed the rows themselves';
  end if;
  raise notice 'PASS 18-an-archived-project-stops-asking';
end $t$;
rollback;
