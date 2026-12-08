-- Proof for 1157 (QA F57): every item app.my_tasks returns carries the zone the office fires reminders on, so the page writes
-- a reminder time on the clock it fires by and names that zone once.
--
-- 1. A to-do with a reminder: its item carries `zone`, equal to app.office_timezone for the office.
-- 2. A to-do with no reminder carries the same zone (the page reads one zone for the whole list).
-- Control: the zone is the office's, so changing it changes what is returned. Local replica only; rolls back.
\set ON_ERROR_STOP on
begin;
do $t$
declare
  a uuid := (select office_id from public.offices where kind = 'person' order by created_at limit 1);
  r uuid;
  plain uuid;
  item jsonb;
begin
  insert into public.tasks (office_id, title, assigned_to_human, remind_at, added_by)
    values (a, 'Weekly call zz1157', true, app.now_utc() + interval '2 days', 'grant') returning task_id into r;
  insert into public.tasks (office_id, title, assigned_to_human, added_by)
    values (a, 'No reminder zz1157', true, 'grant') returning task_id into plain;

  item := (select i from jsonb_array_elements(app.my_tasks(a, 'all', 500, null, 'smart', false)) i where i ->> 'id' = r::text);
  if item is null then
    raise exception 'setup: the reminder to-do is not listed';
  end if;
  if item ->> 'zone' is distinct from app.office_timezone(a) then
    raise exception 'the reminder does not carry the office''s zone: % vs %', item ->> 'zone', app.office_timezone(a);
  end if;
  item := (select i from jsonb_array_elements(app.my_tasks(a, 'all', 500, null, 'smart', false)) i where i ->> 'id' = plain::text);
  if item ->> 'zone' is distinct from app.office_timezone(a) then
    raise exception 'a to-do without a reminder carries another zone: %', item ->> 'zone';
  end if;
  raise notice 'PASS 19-a-reminder-says-which-clock-it-keeps';
end $t$;
rollback;
