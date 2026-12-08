-- 1150 — a project is created once per request, and an exact duplicate name is told apart (Team HQ QA handoff, 7 December 2026:
-- F27, F22)
--
-- F27: during the 502 storm of 7 December one person's "Create project" produced ten projects called exactly "QA – Legacy
-- Coaching Programme", made 1 to 7 seconds apart over 26 seconds (read from production: 20:13:12 to 20:13:38). Each attempt that
-- looked failed or stalled had in fact succeeded, and once the form had offered "Create it anyway" every later press carried
-- p_force, so nothing stood between a repeated press and another project.
--
-- Now:
--   1. The page sends p_request, one id per typed name, the same on every retry of it. A second create with an id this office has
--      already used returns THAT project, marked repeat, and makes nothing. Two that race are settled by a unique index: the
--      loser returns the winner's project. A caller that sends no id (the suites, older pages) behaves exactly as before.
--   2. A forced create whose name is exactly an existing live project's (ignoring case) is named "<name> (2)", "(3)", and so on,
--      so two projects never carry the same name in the menu.
--
-- The signature gains one defaulted argument, so the old one is dropped (PostgREST cannot choose between two that both fit) and
-- the public wrapper keeps its grant: service_role only, as before.

begin;

alter table public.projects add column if not exists create_request text;
comment on column public.projects.create_request is
  'The id of the request that created this project (1150, QA F27): a repeat of the request returns this project instead of making another.';
create unique index if not exists projects_one_per_create_request
  on public.projects (office_id, create_request) where create_request is not null;

drop function if exists public.hq_create_project(uuid, text, text, text, text, boolean, text);
drop function if exists app.hq_create_project(uuid, text, text, text, text, boolean, text);

create or replace function app.hq_create_project(
  p_office uuid, p_name text, p_connector text, p_ref text, p_display text default null, p_force boolean default false,
  p_by text default null, p_request text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare
  v_slug    text;
  v_prefix  text;
  v_id      uuid;
  v_n       integer := 0;
  v_near    jsonb;
  v_refusal text;
  v_name    text;
  v_request text := nullif(btrim(coalesce(p_request, '')), '');
  v_same    integer;
  v_constraint text;
  r         record;
begin
  perform app.require_office(p_office);
  -- A test member makes only a test project; nobody unknown at all (0614's rule on this door).
  if btrim(coalesce(p_by, '')) <> '' then
    v_refusal := app.authority_refusal(btrim(p_by), null, null);
    if v_refusal is not null and app.principal_kind(p_by) <> 'harness' then
      return jsonb_build_object('error', v_refusal);
    end if;
  end if;
  if coalesce(trim(p_name), '') = '' then
    return jsonb_build_object('error', 'a project needs a name');
  end if;
  if coalesce(trim(p_ref), '') = '' then
    return jsonb_build_object(
      'error', 'a project needs at least one source: a notebook or a Notion database'
    );
  end if;
  if p_connector not in ('notebooklm', 'notion', 'upload', 'github') then
    return jsonb_build_object('error', format('%L is not a connector', p_connector));
  end if;
  if v_request is not null and length(v_request) > 100 then
    return jsonb_build_object('error', 'the request id is too long');
  end if;

  -- 1150: the same request again is the same project (F27).
  if v_request is not null then
    select pj.project_id, pj.slug, pj.name into r
      from public.projects pj where pj.office_id = p_office and pj.create_request = v_request;
    if found then
      return jsonb_build_object('project_id', r.project_id, 'slug', r.slug, 'name', r.name, 'repeat', true,
                                'needs_you', case when p_connector <> 'notion'
                                             then 'a Notion Teamspace, which only you can create' end);
    end if;
  end if;

  if not p_force then
    select jsonb_agg(jsonb_build_object(
             'project_id', rp.project_id, 'slug', rp.slug, 'name', rp.name,
             'confidence', rp.confidence, 'how', rp.how) order by rp.confidence desc)
      into v_near
      from app.resolve_project_by_name(p_office, p_name) rp
     where rp.confidence >= 0.55;

    if v_near is not null then
      return jsonb_build_object(
        'needs_confirmation', true,
        'candidates', v_near,
        'question', format(
          'There is already something by that name. Did you mean one of these, '
          'or is %L genuinely new?', trim(p_name))
      );
    end if;
  end if;

  -- 1150: two live projects never carry exactly the same name; the new one is numbered (F27).
  v_name := trim(p_name);
  if exists (select 1 from public.projects pj
              where pj.office_id = p_office and pj.status <> 'archived' and lower(pj.name) = lower(v_name)) then
    v_same := 2;
    while exists (select 1 from public.projects pj
                   where pj.office_id = p_office and pj.status <> 'archived'
                     and lower(pj.name) = lower(format('%s (%s)', trim(p_name), v_same))) loop
      v_same := v_same + 1;
    end loop;
    v_name := format('%s (%s)', trim(p_name), v_same);
  end if;

  v_slug := left(trim(both '-' from app.address_stem(p_name)), 60);
  if v_slug = '' then v_slug := 'project'; end if;
  v_prefix := left(v_slug, 48);

  while exists (select 1 from public.projects where slug = v_slug and office_id = p_office) loop
    v_n := v_n + 1;
    v_slug := left(v_prefix, 56) || '-' || v_n::text;
    if v_n > 50 then
      return jsonb_build_object('error', 'could not find a free slug for that name');
    end if;
  end loop;

  begin
    insert into public.projects (office_id, slug, name, channel_prefix, status, icon, create_request)
    values (p_office, v_slug, v_name, v_prefix, 'active', app.icon_for_name(p_name), v_request)
    returning project_id into v_id;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint <> 'projects_one_per_create_request' then
      raise;
    end if;
    -- The same request, at the same moment, from a retry: the one that landed first is the answer.
    select pj.project_id, pj.slug, pj.name into r
      from public.projects pj where pj.office_id = p_office and pj.create_request = v_request;
    return jsonb_build_object('project_id', r.project_id, 'slug', r.slug, 'name', r.name, 'repeat', true,
                              'needs_you', case when p_connector <> 'notion'
                                           then 'a Notion Teamspace, which only you can create' end);
  end;

  insert into public.project_attachments
    (project_id, connector, external_ref, display_name, role, ref_kind)
  values (v_id, p_connector, trim(p_ref),
          coalesce(nullif(trim(coalesce(p_display, '')), ''), v_name), 'source',
          case p_connector when 'notebooklm' then 'notebook'
                           when 'github' then 'repository'
                           when 'notion' then 'database' end);

  perform app.add_project_alias(p_office, v_id, v_name, 'name', 1.0);
  -- He made this project, so its normal channel is part of what he asked for - recorded, durably, with who.
  perform app.record_channel_authority(p_office, v_id, p_by, null);

  return jsonb_build_object(
    'project_id', v_id, 'slug', v_slug, 'name', v_name,
    'needs_you', case when p_connector <> 'notion'
                 then 'a Notion Teamspace, which only you can create' end
  );
end;
$function$;

create or replace function public.hq_create_project(
  p_office uuid, p_name text, p_connector text, p_ref text, p_display text default null, p_force boolean default false,
  p_by text default null, p_request text default null)
returns jsonb
language sql
security definer
set search_path to 'public', 'pg_catalog'
as $function$ select app.hq_create_project(p_office, p_name, p_connector, p_ref, p_display, p_force, p_by, p_request) $function$;

revoke all on function app.hq_create_project(uuid, text, text, text, text, boolean, text, text) from public, anon, authenticated;
revoke all on function public.hq_create_project(uuid, text, text, text, text, boolean, text, text) from public, anon, authenticated;
grant execute on function public.hq_create_project(uuid, text, text, text, text, boolean, text, text) to service_role;

commit;
