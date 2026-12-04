-- Proof for 1128: a search for a date finds what happened in the office that day. Local replica only; rolls back.
\set ON_ERROR_STOP on
begin;
set local application_name = 'PostgREST proof';
do $t$
declare
  a uuid := (select office_id from public.offices where kind = 'person' limit 1);
  b uuid := (select office_id from public.offices where kind = 'test' limit 1);
  tz text;
  day date;
  q text;
  pa uuid; pb uuid; fx uuid; n int;
begin
  update public.offices set timezone = 'Europe/London' where office_id = a;
  tz := 'Europe/London';
  day := (now() at time zone tz)::date;
  q := to_char(day, 'FMDD Mon YYYY');
  insert into public.projects (office_id, slug, name) values (a, 'zz-d-a', 'Dated A') returning project_id into pa;
  insert into public.projects (office_id, slug, name) values (b, 'zz-d-b', 'Dated B') returning project_id into pb;
  insert into public.projects (office_id, slug, name) values (a, 'fixture-zz-d', 'Fixture dated') returning project_id into fx;
  -- an old project in office A, created a week ago: not that day
  insert into public.projects (office_id, slug, name, created_at) values (a, 'zz-d-old', 'Dated old', now() - interval '7 days');

  perform app.task_add(a, pa, 'Dated to-do added today', null, null, null, false, null, null);
  perform app.task_add(a, fx, 'Fixture to-do today', null, null, null, false, null, null);
  perform app.task_add(b, pb, 'Foreign to-do today', null, null, null, false, null, null);
  -- a to-do added last week but due today is found as "Due that day"; one cancelled is not found
  insert into public.tasks (office_id, project_id, title, due_on, created_at, updated_at)
    values (a, pa, 'Dated to-do due today', day, now() - interval '7 days', now() - interval '7 days');
  insert into public.tasks (office_id, project_id, title, state, created_at, updated_at)
    values (a, pa, 'Dated cancelled today', 'cancelled', now(), now());
  insert into public.documents (office_id, project_id, connector, title, doc_type, content, content_fingerprint, content_chars, fetched_at, added_by)
    values (a, pa, null, 'Dated note today', 'note', 'a note', repeat('4',64), 6, now(), 'you');
  insert into public.documents (office_id, project_id, connector, title, doc_type, content, content_fingerprint, content_chars, fetched_at, added_by, created_at)
    values (a, pa, null, 'Dated note last week', 'note', 'an older note', repeat('5',64), 13, now(), 'you', now() - interval '7 days');
  perform app.say_in_project(a, pa, 'a real message today', p_by => app.office_actor(a));
  set local application_name = 'psql harness';
  perform app.say_in_project(a, pa, 'a harness message today', p_by => app.office_actor(a));
  set local application_name = 'PostgREST proof';
  insert into public.project_events (office_id, project_id, title, starts_at, ends_at, origin_channel, created_by)
    values (a, pa, 'Dated kickoff', now(), now() + interval '1 hour', 'teamhq', 'proof');
  insert into public.project_events (office_id, project_id, title, starts_at, ends_at, origin_channel, created_by, deleted_at)
    values (a, pa, 'Dated gone', now(), now() + interval '1 hour', 'teamhq', 'proof', now());

  -- each kind that happened that day in project A, once
  if (select count(*) from app.project_search(a, q, pa, 50) where kind = 'project') <> 1 then raise exception 'project created that day'; end if;
  if (select count(*) from app.project_search(a, q, pa, 50) where kind = 'task') <> 2 then raise exception 'to-dos: added and due, not cancelled: %', (select string_agg(title, ', ') from app.project_search(a, q, pa, 50) where kind = 'task'); end if;
  if (select snippet from app.project_search(a, q, pa, 50) where title = 'Dated to-do due today') <> 'Due that day' then raise exception 'due wording'; end if;
  if (select count(*) from app.project_search(a, q, pa, 50) where kind = 'document') <> 1 then raise exception 'document added that day, not last week'; end if;
  if (select count(*) from app.project_search(a, q, pa, 50) where kind = 'message') <> 1 then raise exception 'the real message, not the harness one'; end if;
  if (select count(*) from app.project_search(a, q, pa, 50) where kind = 'event') <> 1 then raise exception 'the event, not the deleted one'; end if;
  if exists (select 1 from app.project_search(a, q, pa, 50) where url_hint !~ ('[?&]on=' || to_char(day, 'YYYY-MM-DD'))) then raise exception 'every date hit carries on=<day>'; end if;
  -- every form names the same day
  foreach q in array array[to_char(day, 'YYYY-MM-DD'), to_char(day, 'FMDD FMMonth YYYY'), to_char(day, 'FMMonth FMDD, YYYY'), to_char(day, 'FMDD/FMMM/YYYY'), 'today'] loop
    if (select count(*) from app.project_search(a, q, pa, 50) where kind = 'project') <> 1 then raise exception 'form % did not find the day', q; end if;
  end loop;
  q := to_char(day, 'FMDD Mon YYYY');
  -- whole office: the old project and the fixture are not that day's; office B sees none of A's
  if exists (select 1 from app.project_search(a, q, null, 50) where project_slug in ('zz-d-old', 'fixture-zz-d')) then raise exception 'old or fixture project shown'; end if;
  if exists (select 1 from app.project_search(b, q, null, 50) where project_slug = 'zz-d-a') then raise exception 'another office saw it'; end if;
  if exists (select 1 from app.project_search(a, q, null, 50) where project_slug = 'zz-d-b') then raise exception 'saw another office'; end if;
  -- a day with nothing, and words, are unchanged
  if (select count(*) from app.project_search(a, '1 Jan 1999', pa, 50)) <> 0 then raise exception 'empty day'; end if;
  if (select count(*) from app.project_search(a, 'kickoff', pa, 50) where kind = 'event') <> 1 then raise exception 'words still search'; end if;
  if app.search_day('31 Feb 2026') is not null or app.search_day('venue') is not null then raise exception 'non-dates are words'; end if;
  -- a project of another office is one that does not exist
  if (select count(*) from app.project_search(a, q, pb, 50)) <> 0 then raise exception 'scoped to a foreign project'; end if;
  -- a busy day (1129): twenty-five messages do not push the project created that day off a list of twenty
  perform app.say_in_project(a, pa, 'busy message ' || g, p_by => app.office_actor(a)) from generate_series(1, 25) g;
  if (select count(*) from app.project_search(a, q, pa, 20) where kind = 'message') < 15 then raise exception 'control: the busy day has its messages'; end if;
  if (select kind from app.project_search(a, q, pa, 20) limit 1) <> 'project' then raise exception 'the project created that day is not first on a busy day'; end if;
  raise notice 'PASS 08-search-by-date';
end $t$;
rollback;
