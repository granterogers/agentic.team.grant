-- 1165 — an unresolved incident reminds less and less often (#413, the optional item approved on 9 December 2026)
--
-- app.incident_seen (0877, 0879) tells the person once and then reminds every p_remind_hours (24) for as long as the
-- problem stays open. A problem nobody fixes for a month is thirty identical reminders: the flood #413 removed, only
-- slower. The reminder now backs off by how many reminders were already sent:
--
--   first telling            at once (unchanged)
--   first reminder           base after it          (24 h with the default base)
--   second reminder          3 × base after that    (3 days)
--   every reminder after     7 × base after that    (weekly)
--
-- told_count already counts every telling (the first plus each reminder), so no column is added: reminders already sent
-- = told_count - 1. Resolving and recurring is unchanged: a recurrence is a NEW incident, told as a first, and its
-- reminders start again from the base.
--
-- The base is a setting, not a constant: system_config incidents.remind_base_hours (default 24, a whole number of hours
-- from 1 to 168; anything else reads as 24). A caller may still pass p_remind_hours, which then IS the base; its
-- default is now null, meaning "use the setting". The worker passes nothing (src/incidents/report.ts).
--
-- app.incident_seen is restated in full from 0879, its latest definition; only the reminder test, the default of
-- p_remind_hours and two additive keys in the answer (told_count, remind_after_hours) differ.

begin;

insert into public.system_config (key, value, description, self_adjustable)
values ('incidents.remind_base_hours', '24'::jsonb,
        'Hours before the first reminder about an unresolved incident; the second comes 3 times this later, then weekly '
        || '(7 times). Whole hours, 1 to 168; anything else reads as 24 (1165, #413).',
        false)
on conflict (key) do nothing;

create or replace function app.incident_remind_after_hours(p_told_count integer, p_base_hours integer default null)
returns integer
language sql
stable
security definer
set search_path to ''
as $f$
  select least(greatest(coalesce(
           p_base_hours,
           (select (c.value #>> '{}')::integer
              from public.system_config c
             where c.key = 'incidents.remind_base_hours'
               and jsonb_typeof(c.value) = 'number'
               and (c.value #>> '{}') ~ '^[0-9]{1,3}$'),
           24), 1), 168)
         * case when coalesce(p_told_count, 0) <= 1 then 1
                when p_told_count = 2 then 3
                else 7 end
$f$;

comment on function app.incident_remind_after_hours(integer, integer) is
  '1165 (#413): how long after the last telling the next reminder is due, given how many times the person has been told '
  '(told_count): base, then 3 × base, then 7 × base for ever. The base is p_base_hours, else system_config '
  'incidents.remind_base_hours, else 24, clamped to 1..168.';

revoke all on function app.incident_remind_after_hours(integer, integer) from public, anon, authenticated, service_role;

create or replace function app.incident_seen(
  p_office uuid,
  p_service text,
  p_problem text,
  p_evidence jsonb default '{}'::jsonb,
  p_remind_hours integer default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
declare
  v_id uuid;
  v_inserted boolean;
  v_told timestamptz;
  v_told_count integer;
  v_occurrences integer;
  v_notify boolean := false;
  v_reason text := 'quiet';
  v_evidence jsonb;
begin
  perform app.require_office(p_office);

  if coalesce(btrim(p_service), '') = '' or coalesce(btrim(p_problem), '') = '' then
    raise exception 'an incident needs a service and a problem' using errcode = '22023';
  end if;

  -- A note, not a log: a long one is replaced by a marker rather than refused, so reporting a problem can never fail
  -- because of how much was said about it.
  v_evidence := case
                  when p_evidence is null then '{}'::jsonb
                  when octet_length(p_evidence::text) > 2000 then jsonb_build_object('truncated', true)
                  else p_evidence
                end;

  -- ON CONFLICT on the partial unique index takes the row lock, so a second worker reporting the same problem waits
  -- here and then sees what the first one decided. Exactly one caller is ever the one that inserted.
  insert into public.incidents (office_id, service, problem, evidence)
  values (p_office, lower(btrim(p_service)), lower(btrim(p_problem)), v_evidence)
  on conflict (office_id, service, problem) where state = 'open'
  do update set last_seen_at = app.now_utc(),
                occurrences = public.incidents.occurrences + 1,
                evidence = excluded.evidence
  returning incident_id, (xmax = 0), told_at, told_count, occurrences
       into v_id, v_inserted, v_told, v_told_count, v_occurrences;

  if v_inserted or v_told is null then
    v_notify := true;
    v_reason := 'first';
  -- 1165: the wait grows with the reminders already sent (base, 3 × base, then weekly), so an incident nobody fixes
  -- is not said every day for ever.
  elsif v_told < app.now_utc()
                 - make_interval(hours => app.incident_remind_after_hours(v_told_count, p_remind_hours)) then
    v_notify := true;
    v_reason := 'reminder';
  end if;

  if v_notify then
    update public.incidents
       set told_at = app.now_utc(), told_count = told_count + 1
     where incident_id = v_id
     returning told_count into v_told_count;
  end if;

  return jsonb_build_object(
    'incident_id', v_id,
    'notify', v_notify,
    'reason', v_reason,
    'occurrences', v_occurrences,
    'told_count', v_told_count,
    'remind_after_hours', app.incident_remind_after_hours(v_told_count, p_remind_hours)
  );
end
$f$;

revoke all on function app.incident_seen(uuid, text, text, jsonb, integer) from public, anon, authenticated, service_role;

-- Drive it: the schedule is base, 3 × base, then weekly, clamped; and the live incident_seen asks for it.
do $c$
begin
  if app.incident_remind_after_hours(1, 24) <> 24 or app.incident_remind_after_hours(2, 24) <> 72
     or app.incident_remind_after_hours(3, 24) <> 168 or app.incident_remind_after_hours(40, 24) <> 168
     or app.incident_remind_after_hours(0, 24) <> 24 then
    raise exception '1165: the reminder schedule is not 24, 72, then 168 hours';
  end if;
  if app.incident_remind_after_hours(1, 0) <> 1 or app.incident_remind_after_hours(1, 1000) <> 168 then
    raise exception '1165: the base is not clamped to 1..168 hours';
  end if;
  if position('incident_remind_after_hours' in
              pg_get_functiondef('app.incident_seen(uuid,text,text,jsonb,integer)'::regprocedure)) = 0 then
    raise exception '1165: app.incident_seen does not back off';
  end if;
end
$c$;

commit;
