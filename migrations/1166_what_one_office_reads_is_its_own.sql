-- 1166 — what one office reads is its own: needs_me, a project's connector health, and the duty dispatcher (#513)
--
-- Found while converting the verify suites to office-scoped fixtures (#403):
--
-- 1. public.needs_me had no office filter. The page reads app.needs_me_in(office) (0750); the global view stayed for the
--    scripts, and app.studio_waiting read it by project only. It becomes the operator office's own list, defined as
--    app.needs_me_in(app.operator_office()), so it carries the same filters (harness, archived or deleted project) and
--    cannot drift from it; the app role no longer reads it. scripts/verify/briefing.ts already compared it with
--    app.needs_me_pressure(app.operator_office()), which is what it now is.
-- 2. app.studio_waiting reads app.needs_me_in for the project's own office.
-- 3. app.project_connections chose a connection_health row by service only, so a project in office A could show office
--    B's connector state (a status word, not a credential). It now reads the project's office's rows only.
-- 4. app.dispatch_due_responsibilities() fires every office's due duties. That is right for the scheduler and wrong for a
--    suite, which touched every office to test one. app.dispatch_due_responsibilities_in(p_office) fires one office's only
--    and refuses a missing or disabled office; both share one body, so they cannot drift.
--
-- Proof: scripts/isolated/office-filters-513.ts (critical tier), red on the pre-1166 definitions and green after.

begin;

-- 2 first: it depends on the view, and the view's new body must not depend on it.
create or replace function app.studio_waiting(p_project_id uuid)
returns jsonb
language sql
stable security definer
set search_path = ''
as $function$
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'id', n.blocker_id,
           'what', n.requested_action,
           'why', nullif(btrim(n.why_needed), ''),
           'who', coalesce(n.originating_agent, 'The team'),
           'when', to_char(n.created_at, 'FMDD Mon'),
           -- #153: the instant travels, so "2 days ago" stays true on a page
           -- that has been open all afternoon.
           'at', n.created_at,
           'overdue', n.overdue,
           'due', n.real_deadline,
           -- The answers this one will accept, when it names them. Empty means
           -- it wants words rather than a button, and the page draws a field.
           'options', to_jsonb(coalesce(n.approval_options, array[]::text[])),
           'blocks', not n.work_can_continue,
           'cost', nullif(btrim(n.consequences_of_delay), ''),
           'job', n.job_id
         )) order by n.overdue desc, n.real_deadline nulls last, n.created_at), '[]'::jsonb)
    -- 1166 (#513): the project's own office, never the global view. A project that does not exist gives '[]' as before.
    from public.projects pr
    cross join lateral app.needs_me_in(pr.office_id) n
   where pr.project_id = p_project_id
     and n.project_id = p_project_id
$function$;

-- 1: the view is the operator office's own list.
create or replace view public.needs_me as
  select n.blocker_id,
         n.project_id,
         n.job_id,
         n.requested_action,
         n.why_needed,
         n.real_deadline,
         n.approval_options,
         n.originating_agent,
         n.work_can_continue,
         n.consequences_of_delay,
         n.created_at,
         n.overdue
    from app.needs_me_in(app.operator_office()) n;

comment on view public.needs_me is
  'The operator office''s open blockers: app.needs_me_in(app.operator_office()) (1166, #513), so it carries the same '
  'filters (harness traffic 0569, archived project 1131, deleted project 1158). Any other office reads '
  'app.needs_me_in(office). Not readable by the app role.';

revoke select on public.needs_me from ai_team_app;

-- 3: a project's connector health is its own office's.
create or replace function app.project_connections(p_project_id uuid)
returns table(connector text, name text, state text, detail text, external_ref text, external_url text, role text,
              last_synced_at timestamptz)
language sql
stable security definer
set search_path = ''
as $function$
  select
    k.connector,
    k.name,
    case
      -- Connected, but the service behind it is not answering. Distinct from
      -- missing, and needing something completely different from Grant.
      when a.attachment_id is not null and h.state in ('dead', 'missing')
        then 'broken'
      when a.attachment_id is not null then 'connected'
      when c.choice = 'declined' then 'declined'
      when c.choice = 'wanted'   then 'wanted'
      else 'missing'
    end as state,
    case
      when a.attachment_id is not null and h.state in ('dead', 'missing')
        then coalesce(k.name || ' is not answering: ' || coalesce(h.detail, h.state), 'not answering')
      when a.attachment_id is not null then a.display_name
      when c.choice is not null then c.reason
      else null
    end as detail,
    a.external_ref,
    a.external_url,
    a.role,
    a.last_synced_at
  from public.knowledge_connectors k
  left join public.project_attachments a
    on a.project_id = p_project_id and a.connector = k.connector and a.enabled
  left join public.project_connector_choices c
    on c.project_id = p_project_id and c.connector = k.connector
  -- The worst state recorded for the service IN THE PROJECT'S OFFICE (1166, #513), so one dead credential is not hidden
  -- by a healthy row beside it, and another office's credential never shows here. `connection_health` holds several
  -- rows per service (Google has four).
  left join lateral (
    select ch.state, ch.detail
      from public.connection_health ch
     where ch.service = k.health_service
       and ch.office_id = (select p.office_id from public.projects p where p.project_id = p_project_id)
     order by case ch.state
                when 'dead' then 0 when 'missing' then 1 when 'unknown' then 2
                when 'ok' then 3 else 4 end
     limit 1
  ) h on true
  where k.enabled
    and k.connector not in ('upload', 'mcp')
  order by
    -- What needs attention first, then alphabetical. A list ordered by name
    -- buries the one broken row in the middle.
    case
      when a.attachment_id is not null and h.state in ('dead', 'missing') then 0
      when c.choice = 'wanted' then 1
      when a.attachment_id is null and c.choice is null then 2
      when a.attachment_id is not null then 3
      else 4
    end,
    k.connector
$function$;

-- 4: one body, two doors.
create or replace function app.dispatch_responsibilities_where(p_office uuid)
returns table(duty_slug text, duty_kind text, outcome text, fired_job_id uuid)
language plpgsql
security definer
set search_path = public, pg_catalog
as $function$
-- p_office null means every office: only the scheduler's door (the no-argument form) passes null.
declare
  d record;
  v_job uuid;
begin
  for d in select r.*, due.idempotency_key
             from app.due_responsibilities() due
             join public.responsibilities r
               on r.responsibility_id = due.responsibility_id
            where p_office is null or r.office_id = p_office loop
    begin
      insert into public.jobs
        (office_id, correlation_id, project_id, idempotency_key, kind, requested_by, announce,
         pinned_config, recipient_agent)
      values
        (d.office_id, gen_random_uuid(), d.project_id, d.idempotency_key, d.job_kind,
         'duty:' || d.slug, true,
         coalesce(d.pinned_config, '{}'::jsonb), d.recipient_agent)
      returning job_id into v_job;

      update public.responsibilities
         set last_run_at = app.now_utc()
       where responsibility_id = d.responsibility_id;

      return query select d.slug, d.job_kind, 'fired'::text, v_job;
    exception
      when unique_violation then
        -- Stamped here too. A live job carrying this period's key exists, so
        -- the duty HAS fired this period; leaving it unstamped only buys a
        -- failed insert every tick until the period turns over.
        update public.responsibilities
           set last_run_at = app.now_utc()
         where responsibility_id = d.responsibility_id;
        return query select d.slug, d.job_kind, 'already_fired'::text, null::uuid;
    end;
  end loop;
end;
$function$;

revoke all on function app.dispatch_responsibilities_where(uuid) from public, anon, authenticated, service_role;

-- The scheduler's door: every office, unchanged.
create or replace function app.dispatch_due_responsibilities()
returns table(duty_slug text, duty_kind text, outcome text, fired_job_id uuid)
language sql
security definer
set search_path = ''
as $function$
  select * from app.dispatch_responsibilities_where(null)
$function$;

-- One office's door, for a suite or an office-scoped caller. A separate name, not an overload: an office-less overload
-- beside an office-first one is a door that answers without an office (p3-cases/98-merge-cleanup), and the scheduler's
-- form must stay office-less on purpose.
create or replace function app.dispatch_due_responsibilities_in(p_office uuid)
returns table(duty_slug text, duty_kind text, outcome text, fired_job_id uuid)
language sql
security definer
set search_path = ''
as $function$
  select * from app.dispatch_responsibilities_where(app.require_office(p_office))
$function$;

revoke all on function app.dispatch_due_responsibilities_in(uuid) from public, anon, authenticated;
grant execute on function app.dispatch_due_responsibilities_in(uuid) to ai_team_app;

comment on function app.dispatch_due_responsibilities() is
  'Fires every office''s due duties (the scheduler). A suite or office-scoped caller uses app.dispatch_due_responsibilities_in(office) (1166, #513).';
comment on function app.dispatch_due_responsibilities_in(uuid) is
  'Fires one office''s due duties only; a missing or disabled office is refused (1166, #513).';

-- Drive it, because a migration that applies cleanly is not a function that works.
do $drive$
declare
  v_op   uuid := app.operator_office();
  v_bad  int;
begin
  if v_op is not null then
    select count(*) into v_bad
      from public.needs_me n join public.blockers b using (blocker_id)
     where b.office_id is distinct from v_op;
    if v_bad > 0 then
      raise exception 'needs_me still shows % blocker(s) from another office', v_bad;
    end if;
  end if;
  begin
    perform * from app.dispatch_due_responsibilities_in(null::uuid);
    raise exception 'the office form fired with no office';
  exception when sqlstate '42501' then
    null;
  end;
end
$drive$;

commit;
