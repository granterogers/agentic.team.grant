-- 1128 — search finds what happened on a day (QA round of 2 December 2026, item A1 / handover §5 item 13)
--
-- "2 Dec 2026" and "2026-12-02" found nothing, although the project was created that day. app.project_search reads words
-- (websearch_to_tsquery), so a date is three meaningless tokens. Now, when the whole query is a date, the search also
-- returns what happened in the office on that day, in the office's own time zone (public.offices.timezone, else
-- Europe/London):
--
--   a project created that day        (kind 'project')
--   a to-do added that day, or due    (kind 'task')
--   a document added that day         (kind 'document', 'source' or 'page', as the documents provider names it)
--   a calendar event that day         (kind 'event', when public.project_events exists)
--   a message sent to the team        (kind 'message')
--
-- The same filters as the word providers in 0921/0925 apply: the office's own rows only, no fixture project, no harness
-- or synthetic row, no cancelled to-do, no deleted event, documents only while in play. Words still search as before; a
-- date query also gets any word hits (a document that mentions the date), without a row twice.
--
-- A hit found by date carries `on=<YYYY-MM-DD>` in its url_hint. The page (web/studio/bc/finder.js) drops the office's
-- document and to-do hits for a word query because its own search already holds them; it cannot find them by date, so a
-- hit marked `on=` is kept.
--
-- Recognised forms, the whole query only (after "on " and a weekday are dropped): 2026-12-02, 2 Dec 2026, 2 December 2026,
-- Dec 2 2026, December 2, 2026, 2/12/2026 and 2.12.2026 (day first, as in the UK), 2 Dec (this year), today, yesterday.
-- Anything else is words.

begin;

create or replace function app.search_day(p_query text, p_today date default current_date)
returns date
language plpgsql
immutable
set search_path = ''
as $f$
declare
  q text := lower(btrim(coalesce(p_query, '')));
  m text[];
  v date;
  v_d int;   -- the day as written, to catch to_date's leniency
begin
  q := regexp_replace(q, '^on\s+', '');
  q := regexp_replace(q, '^(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*,?\s+', '');
  q := regexp_replace(q, '(\d)(st|nd|rd|th)\M', '\1', 'g');
  q := btrim(regexp_replace(q, '\s+', ' ', 'g'));
  if q = '' then return null; end if;
  if q = 'today' then return p_today; end if;
  if q = 'yesterday' then return p_today - 1; end if;
  begin
    if q ~ '^\d{4}-\d{1,2}-\d{1,2}$' then
      m := regexp_match(q, '^(\d{4})-(\d{1,2})-(\d{1,2})$');
      v := make_date(m[1]::int, m[2]::int, m[3]::int);
    elsif q ~ '^\d{1,2}[/.]\d{1,2}[/.]\d{4}$' then
      m := regexp_match(q, '^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$');
      v := make_date(m[3]::int, m[2]::int, m[1]::int);
    elsif q ~ '^\d{1,2} [a-z]{3,9},? \d{4}$' then
      m := regexp_match(q, '^(\d{1,2}) ([a-z]{3,9}),? (\d{4})$');
      v := to_date(m[1] || ' ' || left(m[2], 3) || ' ' || m[3], 'DD Mon YYYY');
      v_d := m[1]::int;
      if lower(to_char(v, 'FMmonth')) not like m[2] || '%' then return null; end if;
    elsif q ~ '^[a-z]{3,9} \d{1,2},? \d{4}$' then
      m := regexp_match(q, '^([a-z]{3,9}) (\d{1,2}),? (\d{4})$');
      v := to_date(m[2] || ' ' || left(m[1], 3) || ' ' || m[3], 'DD Mon YYYY');
      v_d := m[2]::int;
      if lower(to_char(v, 'FMmonth')) not like m[1] || '%' then return null; end if;
    elsif q ~ '^\d{1,2} [a-z]{3,9}$' then
      m := regexp_match(q, '^(\d{1,2}) ([a-z]{3,9})$');
      v := to_date(m[1] || ' ' || left(m[2], 3) || ' ' || extract(year from p_today)::int, 'DD Mon YYYY');
      v_d := m[1]::int;
      if lower(to_char(v, 'FMmonth')) not like m[2] || '%' then return null; end if;
    else
      return null;
    end if;
  exception when others then
    return null;
  end;
  -- to_date can be lenient ("31 Feb" into March); make_date is not. A date that does not read back as written is not one.
  if v_d is not null and extract(day from v)::int <> v_d then return null; end if;
  if v < date '1990-01-01' or v > date '2200-01-01' then return null; end if;
  return v;
end
$f$;

comment on function app.search_day(text, date) is
  'The day a search query names, when the whole query is a date (1128); null for words.';

create or replace function app.psearch_on_day(p_office uuid, p_project uuid, p_day date, p_limit integer)
returns table (kind text, id text, title text, snippet text, project_slug text, url_hint text, score real, at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $f$
declare
  v_tz text;
  v_from timestamptz;
  v_to timestamptz;
  v_on text := '&on=' || to_char(p_day, 'YYYY-MM-DD');
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 100));
begin
  if p_day is null then return; end if;
  select coalesce(nullif(o.timezone, ''), 'Europe/London') into v_tz from public.offices o where o.office_id = p_office;
  if v_tz is null or not exists (select 1 from pg_catalog.pg_timezone_names where name = v_tz) then v_tz := 'Europe/London'; end if;
  v_from := (p_day::timestamp) at time zone v_tz;
  v_to := ((p_day + 1)::timestamp) at time zone v_tz;

  return query
  (select 'project'::text, p.project_id::text, coalesce(nullif(p.name, ''), p.slug), 'Project created'::text, p.slug,
          '/p/' || p.slug || '?on=' || to_char(p_day, 'YYYY-MM-DD'), 1::real, p.created_at
     from public.projects p
    where p.office_id = p_office and not p.is_fixture
      and (p_project is null or p.project_id = p_project)
      and p.created_at >= v_from and p.created_at < v_to
    order by p.created_at desc limit v_limit)
  union all
  (select 'task'::text, t.task_id::text, t.title,
          case when t.created_at >= v_from and t.created_at < v_to then 'To-do added' else 'Due that day' end,
          p.slug, '/p/' || p.slug || '/tasks?focus=' || t.task_id::text || v_on, 1::real,
          case when t.created_at >= v_from and t.created_at < v_to then t.created_at else v_from end
     from public.tasks t
     join public.projects p on p.project_id = t.project_id and p.office_id = p_office and not p.is_fixture
    where t.office_id = p_office
      and (p_project is null or t.project_id = p_project)
      and t.state <> 'cancelled'
      and not app.harness_task(t.is_fixture, t.job_id)
      and ((t.created_at >= v_from and t.created_at < v_to) or t.due_on = p_day)
    order by 8 desc limit v_limit)
  union all
  (select case when d.connector = 'browser' then 'page'
               when d.origin = 'source' and d.connector <> 'mcp' then 'source'
               else 'document' end,
          d.document_id::text, coalesce(nullif(d.title, ''), '(untitled)'), 'Added that day'::text, p.slug,
          '/p/' || p.slug || case when d.connector = 'browser' then '/sources' else '/documents' end
            || '?focus=' || d.document_id::text || v_on,
          1::real, d.created_at
     from public.documents d
     join public.projects p on p.project_id = d.project_id and p.office_id = p_office and not p.is_fixture
    where d.office_id = p_office
      and (p_project is null or d.project_id = p_project)
      and d.created_at >= v_from and d.created_at < v_to
      and app.document_in_play(d.state, d.origin, d.project_id, d.connector, d.external_parent_ref)
      and not exists (select 1 from public.documents o
                       where o.document_id = d.mirrors_document_id and o.office_id = p_office
                         and coalesce(o.state, '') <> 'archived')
    order by d.created_at desc limit v_limit)
  union all
  (select 'message'::text, c.command_id::text,
          'You: ' || left(coalesce(nullif(c.instruction, ''), c.transcript, ''), 80),
          left(coalesce(nullif(c.instruction, ''), c.transcript, ''), 160), p.slug,
          '/p/' || p.slug || '/chat?on=' || to_char(p_day, 'YYYY-MM-DD'), 1::real, c.received_at
     from public.inbound_commands c
     join public.projects p on p.project_id = c.project_id and p.office_id = p_office and not p.is_fixture
    where c.office_id = p_office
      and (p_project is null or c.project_id = p_project)
      and not c.synthetic
      and not app.harness_label(c.dedupe_key)
      and (c.job_id is null or not app.harness_job(c.job_id))
      and c.received_at >= v_from and c.received_at < v_to
    order by c.received_at desc limit v_limit);

  if to_regclass('public.project_events') is not null then
    return query execute $q$
      select 'event'::text, e.event_id::text, coalesce(nullif(e.title, ''), '(untitled event)'),
             coalesce(nullif(e.location, ''), 'On the calendar'), p.slug,
             '/p/' || p.slug || '/schedule?focus=' || e.event_id::text || $5, 1::real, e.starts_at
        from public.project_events e
        join public.projects p on p.project_id = e.project_id and p.office_id = $1 and not p.is_fixture
       where e.office_id = $1
         and ($2 is null or e.project_id = $2)
         and e.deleted_at is null
         and e.starts_at < $4 and coalesce(e.ends_at, e.starts_at) >= $3
       order by e.starts_at desc limit $6
    $q$ using p_office, p_project, v_from, v_to, v_on, v_limit;
  end if;
end
$f$;

comment on function app.psearch_on_day(uuid, uuid, date, integer) is
  'What happened in an office on one day, in its time zone, for app.project_search (1128). Hits carry on=<day> in url_hint.';

CREATE OR REPLACE FUNCTION app.project_search(p_office uuid, p_query text, p_project uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 20, p_kinds text DEFAULT NULL::text)
 RETURNS TABLE(kind text, id text, title text, snippet text, project_slug text, url_hint text, score real, at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_q tsquery;
  v_kinds text[];
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 50));
  v_inner integer;
  v_day date;
  v_tz text;
begin
  perform app.require_office(p_office);
  -- the day a date query names, read against today in the office's own time zone (1128)
  select coalesce(nullif(o.timezone, ''), 'Europe/London') into v_tz from public.offices o where o.office_id = p_office;
  if v_tz is null or not exists (select 1 from pg_catalog.pg_timezone_names where name = v_tz) then v_tz := 'Europe/London'; end if;
  v_day := app.search_day(p_query, (now() at time zone v_tz)::date);
  v_q := websearch_to_tsquery('english', btrim(coalesce(p_query, '')));
  -- a query with no lexemes ("the and of") is NULL here and matches nothing: the answer is "nothing", not an error
  if (v_q is null or v_q::text = '') and v_day is null then return; end if;
  if v_q::text = '' then v_q := null; end if;
  -- a project of another office is a project that does not exist
  if p_project is not null
     and not exists (select 1 from public.projects where project_id = p_project and office_id = p_office) then
    return;
  end if;
  v_kinds := case when nullif(btrim(coalesce(p_kinds, '')), '') is null then null
                  else string_to_array(lower(regexp_replace(p_kinds, '\s+', '', 'g')), ',') end;

  -- A kinds filter is applied after the providers answer, so each is asked for the most it may give; otherwise a
  -- kind that ranks below ten documents is dropped before it is looked at.
  v_inner := case when v_kinds is null then v_limit else 50 end;
  return query
  select h.kind, h.id, h.title, h.snippet, h.project_slug, h.url_hint, h.score, h.at
    from (
      -- a row found by date and by its words is shown once, as the date hit (ordered first)
      select distinct on (u.kind, u.id) u.*
        from (
          select d.*, 0 as src from app.psearch_on_day(p_office, p_project, v_day, v_inner) d
          union all select w.*, 1 from app.psearch_documents(p_office, p_project, v_q, v_inner) w
          union all select w.*, 1 from app.psearch_tasks(p_office, p_project, v_q, v_inner) w
          union all select w.*, 1 from app.psearch_chat(p_office, p_project, v_q, v_inner) w
          union all select w.*, 1 from app.psearch_research(p_office, p_project, v_q, v_inner) w
          union all select w.*, 1 from app.psearch_postits(p_office, p_project, v_q, v_inner) w
          union all select w.*, 1 from app.psearch_events(p_office, p_project, v_q, v_inner) w
        ) u
       order by u.kind, u.id, u.src
    ) h
   where v_kinds is null or h.kind = any(v_kinds)
   order by h.score desc, h.at desc
   limit v_limit;
end
$function$;

commit;
