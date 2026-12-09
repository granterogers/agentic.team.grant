-- 1159 — a reconnect chore names the service in words (QA handoff of 7 December 2026, F05)
--
-- My Tasks read "Reconnect google_calendar — oauth_client" and "Reconnect Slack — config token (12h)": the service's slug
-- and the credential's internal name, as the title of something on the person's own list. The title says which service in
-- plain words ("Reconnect Google Calendar"); what to do is already the chore's detail, in the office's own words.
--
-- The chore is found again by its chore_key (credential:<service>:<credential>), never by its title, so changing the
-- words neither duplicates nor orphans a chore. Open chores written before this take the new words too; finished ones
-- keep theirs (they are history).

begin;

create or replace function app.service_words(p_service text)
returns text
language sql
immutable
set search_path to ''
as $f$
  select case lower(coalesce(p_service, ''))
    when '' then 'a service'
    when 'github' then 'GitHub'
    when 'openrouter' then 'OpenRouter'
    when 'openai' then 'OpenAI'
    when 'notebooklm' then 'NotebookLM'
    when 'google' then 'Google'
    else initcap(replace(replace(p_service, '_', ' '), '-', ' '))
  end
$f$;

comment on function app.service_words(text) is
  '1159 (F05): a service slug in the words a person reads ("google_calendar" is "Google Calendar").';

revoke all on function app.service_words(text) from public, anon;
grant execute on function app.service_words(text) to authenticated;

do $m$
declare
  v text;
  hits int;
  old_line constant text := E'              format(''Reconnect %s — %s'', r.service, r.credential),\n';
  new_line constant text := E'              format(''Reconnect %s'', app.service_words(r.service)), -- 1159 (F05)\n';
begin
  v := pg_get_functiondef('app.chores_for_credentials()'::regprocedure);
  if position('1159 (F05)' in v) > 0 then
    return;
  end if;
  hits := (length(v) - length(replace(v, old_line, ''))) / length(old_line);
  if hits <> 1 then
    raise exception 'app.chores_for_credentials: the title line was found % times, expected once', hits;
  end if;
  execute replace(v, old_line, new_line);
end
$m$;

update public.tasks t
   set title = format('Reconnect %s', app.service_words(split_part(t.chore_key, ':', 2))),
       updated_at = app.now_utc()
 where t.chore_key like 'credential:%'
   and t.state not in ('done', 'cancelled')
   and t.title like 'Reconnect % — %';

commit;
