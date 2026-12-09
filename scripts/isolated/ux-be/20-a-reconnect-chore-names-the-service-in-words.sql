-- Proof for 1159 (QA F05): a reconnect chore on the person's list names the service in words, not its slug and the
-- credential's internal name.
--
-- 1. A dead google_calendar credential raises "Reconnect Google Calendar" (not "Reconnect google_calendar — oauth_client").
-- 2. Running the pass again raises nothing new (the chore is found by its key, not its title).
-- 3. The credential healthy again finishes the same chore.
-- Control: before 1159 the title carried the slug and the credential (this proof fails on a database without it).
-- Local replica only; rolls back.
\set ON_ERROR_STOP on
begin;
do $t$
declare
  a uuid := (select office_id from public.offices where kind = 'person' and state = 'active' order by created_at limit 1);
  t text;
  n int;
begin
  delete from public.connection_health where office_id = a and service = 'google_calendar' and credential = 'oauth_client_zz1159';
  insert into public.connection_health (office_id, service, credential, state, detail, owner, action)
    values (a, 'google_calendar', 'oauth_client_zz1159', 'dead', 'refused', 'Grant', 'Reconnect it in Settings, Services');
  perform app.chores_for_credentials();
  select title into t from public.tasks where office_id = a and chore_key = 'credential:google_calendar:oauth_client_zz1159';
  if t is distinct from 'Reconnect Google Calendar' then
    raise exception 'the chore reads %, expected "Reconnect Google Calendar"', coalesce(t, '(none)');
  end if;
  perform app.chores_for_credentials();
  select count(*) into n from public.tasks where office_id = a and chore_key = 'credential:google_calendar:oauth_client_zz1159';
  if n <> 1 then
    raise exception 'a second pass made % chores, expected one', n;
  end if;
  update public.connection_health set state = 'ok'
   where office_id = a and service = 'google_calendar' and credential = 'oauth_client_zz1159';
  perform app.chores_for_credentials();
  if not exists (select 1 from public.tasks where office_id = a and chore_key = 'credential:google_calendar:oauth_client_zz1159' and state = 'done') then
    raise exception 'the healthy credential did not finish its chore';
  end if;
  raise notice 'PASS 20-a-reconnect-chore-names-the-service-in-words';
end $t$;
rollback;
