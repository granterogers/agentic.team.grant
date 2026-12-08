-- Proof for 1156 (QA F69): an approval waiting in Settings → Requests carries the answers it accepts and its project.
--
-- 1. A blocker with three approval options, in a project: its item in app.pending_decisions lists the three options in the
--    blocker's own order, and names the project's slug and name.
-- 2. The count is unchanged by the new fields (still counts the approval once).
-- Control: a blocker in another office is not listed, and its project is never named. Local replica only; rolls back.
\set ON_ERROR_STOP on
begin;
do $t$
declare
  a uuid := (select office_id from public.offices where kind = 'person' order by created_at limit 1);
  -- The other office: the replica's TEST office (any office that is not the first).
  b uuid := (select office_id from public.offices
              where kind in ('person', 'test')
                and office_id <> (select office_id from public.offices where kind = 'person' order by created_at limit 1)
              order by created_at limit 1);
  pa uuid;
  pb uuid;
  mine uuid;
  theirs uuid;
  before int;
  d jsonb;
  item jsonb;
begin
  if b is null then
    raise exception 'setup: the replica needs two offices';
  end if;
  pa := app.unnamed_project(a);
  pb := app.unnamed_project(b);
  before := (app.pending_decisions(a) ->> 'count')::int;
  insert into public.blockers (office_id, project_id, requested_action, why_needed, consequences_of_delay, approval_options,
                               originating_agent, work_can_continue)
    values (a, pa, 'Reply in the Slack channel zz1156', 'they asked there', 'they wait', array['Yes, reply', 'Draft it first', 'No, not now'],
            'Claire', true)
    returning blocker_id into mine;
  insert into public.blockers (office_id, project_id, requested_action, why_needed, consequences_of_delay, approval_options,
                               originating_agent, work_can_continue)
    values (b, pb, 'Another office zz1156', 'they asked in their own office', 'their work waits for an answer', array['Yes'], 'Claire', true)
    returning blocker_id into theirs;

  d := app.pending_decisions(a);
  item := (select i from jsonb_array_elements(d -> 'items') i where i ->> 'id' = mine::text);
  if item is null then
    raise exception 'the approval is not listed';
  end if;
  if item -> 'options' is distinct from '["Yes, reply", "Draft it first", "No, not now"]'::jsonb then
    raise exception 'the approval does not carry its three answers in order: %', item -> 'options';
  end if;
  if item ->> 'project' is distinct from (select slug from public.projects where project_id = pa)
     or item ->> 'project_name' is distinct from (select name from public.projects where project_id = pa) then
    raise exception 'the approval does not name its project: %', item;
  end if;
  if (d ->> 'count')::int <> before + 1 then
    raise exception 'the count moved by % for one approval', (d ->> 'count')::int - before;
  end if;
  if exists (select 1 from jsonb_array_elements(d -> 'items') i where i ->> 'id' = theirs::text) then
    raise exception 'another office''s approval was listed';
  end if;
  raise notice 'PASS 17-a-request-carries-its-answers';
end $t$;
rollback;
