-- 1151 — the project brief holds the schedule and the contacts (QA handoff of 7 December 2026, F66 and F33)
--
-- The team said "I have no record of a detailed recording schedule for Season 2" while the project's Schedule module showed
-- two recording events, and "no email on record" for a contact whose card holds an email. The brief the chat is given held
-- tasks, documents and the team, and nothing else the person can see on the project page. It now also holds:
--
--   events    the project's schedule from yesterday onwards (the next 20, by start), each with its local start in the
--             office's zone, whether it is all day, and its place; and how many there are in all from yesterday onwards.
--   contacts  the project's contacts that are not archived (up to 40, by name), each with role, organisation, email and
--             phone exactly as stored; and how many there are.
--
-- The same filters as the page: deleted events and archived or fixture contacts are left out. Nothing is written.

begin;

create or replace function app.project_context_brief(
  p_office uuid,
  p_project uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_office   uuid := app.require_office(p_office);
  v_slug     text;
  v_total    integer;
  v_titles   jsonb;
  v_team     jsonb;
  v_tz       text := app.office_timezone(v_office);
  v_from     timestamptz := app.now_utc() - interval '1 day';
  v_events   jsonb;
  v_ev_total integer;
  v_contacts jsonb;
  v_c_total  integer;
begin
  select p.slug into v_slug
    from public.projects p
   where p.project_id = p_project and p.office_id = v_office;
  if v_slug is null then
    return null;
  end if;

  -- The number the page shows for this project, so the chat and the Docs & Files module give the same figure.
  select coalesce((app.hq_project_documents(v_office, v_slug)->'counts'->>'items')::integer, 0) into v_total;

  select coalesce(jsonb_agg(t.title order by t.created_at desc), '[]'::jsonb) into v_titles
    from (
      select d.title, d.created_at
        from public.documents d
       where d.office_id = v_office and d.project_id = p_project
       order by d.created_at desc
       limit 15
    ) t;

  select coalesce(jsonb_agg(jsonb_build_object('name', s.name, 'role', s.title) order by s.name), '[]'::jsonb)
    into v_team
    from public.staff s
   where s.active and s.permanent;

  -- The Schedule module's events from yesterday on, in the office's own clock (F66).
  select count(*)::integer into v_ev_total
    from public.project_events e
   where e.office_id = v_office and e.project_id = p_project and e.deleted_at is null and e.ends_at >= v_from;

  select coalesce(jsonb_agg(jsonb_build_object(
           'title', x.title,
           'day', to_char(x.starts_at at time zone v_tz, 'YYYY-MM-DD'),
           'time', case when x.all_day then null else to_char(x.starts_at at time zone v_tz, 'HH24:MI') end,
           'all_day', x.all_day,
           'location', nullif(btrim(coalesce(x.location, '')), '')
         ) order by x.starts_at), '[]'::jsonb)
    into v_events
    from (
      select e.title, e.starts_at, e.all_day, e.location
        from public.project_events e
       where e.office_id = v_office and e.project_id = p_project and e.deleted_at is null and e.ends_at >= v_from
       order by e.starts_at
       limit 20
    ) x;

  -- The Contacts module's people, with the fields the card shows (F33).
  select count(*)::integer into v_c_total
    from public.contacts c
   where c.project_id = p_project and c.archived_at is null and not c.is_fixture;

  select coalesce(jsonb_agg(jsonb_build_object(
           'name', y.name,
           'role', nullif(btrim(y.role), ''),
           'org', nullif(btrim(y.org), ''),
           'email', nullif(btrim(y.email), ''),
           'phone', nullif(btrim(y.phone), '')
         ) order by y.name), '[]'::jsonb)
    into v_contacts
    from (
      select c.name, c.role, c.org, c.email, c.phone
        from public.contacts c
       where c.project_id = p_project and c.archived_at is null and not c.is_fixture
       order by c.name
       limit 40
    ) y;

  return jsonb_build_object(
    'documents', jsonb_build_object('total', v_total, 'titles', v_titles),
    'team', v_team,
    'events', jsonb_build_object('total', v_ev_total, 'items', v_events),
    'contacts', jsonb_build_object('total', v_c_total, 'items', v_contacts));
end;
$$;

revoke all on function app.project_context_brief(uuid, uuid) from public, anon, authenticated;

commit;
