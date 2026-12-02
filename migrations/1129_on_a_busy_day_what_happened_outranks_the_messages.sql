-- 1129 — on a busy day, the things that happened outrank the messages about them (2 December 2026)
--
-- 1128 gave every date hit the same score, so the search's limit of 20 kept the newest: on a day with twenty messages, the
-- project created that morning (the QA round's own case) fell off the list. Measured on production right after 1128: the
-- Sample office's "2 Dec 2026" returned 19 messages and 1 answer. Now a project created that day ranks first (1.0), a to-do,
-- document or calendar event next (0.9), and a message last (0.6), all above a typical word match. Nothing else changes.

begin;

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
          '/p/' || p.slug || '?on=' || to_char(p_day, 'YYYY-MM-DD'), 1.0::real, p.created_at
     from public.projects p
    where p.office_id = p_office and not p.is_fixture
      and (p_project is null or p.project_id = p_project)
      and p.created_at >= v_from and p.created_at < v_to
    order by p.created_at desc limit v_limit)
  union all
  (select 'task'::text, t.task_id::text, t.title,
          case when t.created_at >= v_from and t.created_at < v_to then 'To-do added' else 'Due that day' end,
          p.slug, '/p/' || p.slug || '/tasks?focus=' || t.task_id::text || v_on, 0.9::real,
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
          0.9::real, d.created_at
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
          '/p/' || p.slug || '/chat?on=' || to_char(p_day, 'YYYY-MM-DD'), 0.6::real, c.received_at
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
             '/p/' || p.slug || '/schedule?focus=' || e.event_id::text || $5, 0.9::real, e.starts_at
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

commit;
