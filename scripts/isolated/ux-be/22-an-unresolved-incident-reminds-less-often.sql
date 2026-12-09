-- Proof for 1165 (#413): an unresolved incident reminds after the base, then 3 × base, then weekly, never daily for ever.
--
-- 1. First telling at once; the first reminder 25 h later (base 24 h).
-- 2. 25 h after that first reminder: quiet (the second waits 3 days); 73 h after it: the second reminder.
-- 3. 73 h after the second: quiet (weekly now); 169 h after it: a reminder, and weekly again after that.
-- 4. The base is the setting incidents.remind_base_hours: at 2 h the steps are 2 h, 6 h, 14 h; a malformed setting reads 24.
-- 5. Fixed, then failing again: a NEW incident, told as a first, whose first reminder is back at the base.
-- Control: before 1165 the reminder came every 24 h, so step 2's "quiet" fails (and the schedule function is missing).
-- Local replica only; rolls back.
\set ON_ERROR_STOP on
begin;
do $t$
declare
  a uuid := (select office_id from public.offices where kind = 'person' and state = 'active' order by created_at limit 1);
  r jsonb;
  step int := 0;
  procedure_back constant text := 'update public.incidents set told_at = app.now_utc() - make_interval(hours => %s) '
                                  'where office_id = %L and service = %L and problem = %L and state = ''open''';
  expect_reason text;
begin
  delete from public.incidents where service like 'zz1165%';
  update public.system_config set value = '24'::jsonb where key = 'incidents.remind_base_hours';

  -- 1.
  r := app.incident_seen(a, 'zz1165', 'down', '{}'::jsonb);
  if r->>'reason' <> 'first' or (r->>'told_count')::int is distinct from 1
     or (r->>'remind_after_hours')::int is distinct from 24 then
    raise exception 'step 1: expected a first telling with the first reminder due in 24 h, got %', r;
  end if;
  r := app.incident_seen(a, 'zz1165', 'down', '{}'::jsonb);
  if r->>'reason' <> 'quiet' then raise exception 'step 1: straight after the first telling, expected quiet, got %', r; end if;
  execute format(procedure_back, 25, a, 'zz1165', 'down');
  r := app.incident_seen(a, 'zz1165', 'down', '{}'::jsonb);
  if r->>'reason' <> 'reminder' or (r->>'told_count')::int is distinct from 2
     or (r->>'remind_after_hours')::int is distinct from 72 then
    raise exception 'step 1: 25 h after the first telling, expected the first reminder (next in 72 h), got %', r;
  end if;

  -- 2. (the control: before 1165 this is a second daily reminder)
  execute format(procedure_back, 25, a, 'zz1165', 'down');
  r := app.incident_seen(a, 'zz1165', 'down', '{}'::jsonb);
  if r->>'reason' <> 'quiet' then
    raise exception 'step 2: 25 h after the first reminder, expected quiet (the second waits 3 days), got %', r;
  end if;
  execute format(procedure_back, 73, a, 'zz1165', 'down');
  r := app.incident_seen(a, 'zz1165', 'down', '{}'::jsonb);
  if r->>'reason' <> 'reminder' or (r->>'told_count')::int is distinct from 3
     or (r->>'remind_after_hours')::int is distinct from 168 then
    raise exception 'step 2: 73 h after the first reminder, expected the second (next in a week), got %', r;
  end if;

  -- 3.
  execute format(procedure_back, 73, a, 'zz1165', 'down');
  r := app.incident_seen(a, 'zz1165', 'down', '{}'::jsonb);
  if r->>'reason' <> 'quiet' then raise exception 'step 3: 73 h after the second reminder, expected quiet, got %', r; end if;
  execute format(procedure_back, 167, a, 'zz1165', 'down');
  r := app.incident_seen(a, 'zz1165', 'down', '{}'::jsonb);
  if r->>'reason' <> 'quiet' then raise exception 'step 3: 167 h after the second reminder, expected quiet, got %', r; end if;
  for step in 1..2 loop
    execute format(procedure_back, 169, a, 'zz1165', 'down');
    r := app.incident_seen(a, 'zz1165', 'down', '{}'::jsonb);
    if r->>'reason' <> 'reminder' or (r->>'remind_after_hours')::int is distinct from 168 then
      raise exception 'step 3: 169 h after a weekly reminder (%), expected another, a week apart, got %', step, r;
    end if;
  end loop;
  if (select told_count from public.incidents where office_id = a and service = 'zz1165' and state = 'open') <> 5 then
    raise exception 'step 3: expected five tellings in all';
  end if;

  -- 4. The base is the setting.
  update public.system_config set value = '2'::jsonb where key = 'incidents.remind_base_hours';
  r := app.incident_seen(a, 'zz1165b', 'down', '{}'::jsonb);
  if r->>'reason' <> 'first' or (r->>'remind_after_hours')::int is distinct from 2 then raise exception 'step 4: got %', r; end if;
  foreach expect_reason in array array['reminder:3', 'quiet:3', 'reminder:7', 'quiet:13', 'reminder:15'] loop
    execute format(procedure_back, split_part(expect_reason, ':', 2), a, 'zz1165b', 'down');
    r := app.incident_seen(a, 'zz1165b', 'down', '{}'::jsonb);
    if r->>'reason' <> split_part(expect_reason, ':', 1) then
      raise exception 'step 4: with a 2 h base, % h after the last telling expected %, got %',
        split_part(expect_reason, ':', 2), split_part(expect_reason, ':', 1), r;
    end if;
  end loop;
  update public.system_config set value = '"daily"'::jsonb where key = 'incidents.remind_base_hours';
  if app.incident_remind_after_hours(1) <> 24 or app.incident_remind_after_hours(2) <> 72 then
    raise exception 'step 4: a malformed setting did not read as 24 h';
  end if;
  update public.system_config set value = '24'::jsonb where key = 'incidents.remind_base_hours';

  -- 5. Fixed, then failing again.
  r := app.incident_resolve(a, 'zz1165', array['down']);
  if (r->>'resolved')::int is distinct from 1 or (r->>'was_told')::boolean is not true then
    raise exception 'step 5: resolving expected one told incident closed, got %', r;
  end if;
  r := app.incident_seen(a, 'zz1165', 'down', '{}'::jsonb);
  if r->>'reason' <> 'first' or (r->>'told_count')::int is distinct from 1 then raise exception 'step 5: a recurrence is a first, got %', r; end if;
  execute format(procedure_back, 25, a, 'zz1165', 'down');
  r := app.incident_seen(a, 'zz1165', 'down', '{}'::jsonb);
  if r->>'reason' <> 'reminder' then
    raise exception 'step 5: the recurrence''s first reminder is back at the base, got %', r;
  end if;

  raise notice 'PASS 22-an-unresolved-incident-reminds-less-often';
end $t$;
rollback;
