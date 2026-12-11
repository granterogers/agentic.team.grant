-- 1190 - a task provider keeps LISTS, and every dashboard project has a list of its own there (ADR-0103)
--
-- Grant, 11 December 2026: "the various categories in To Do are imported, so that you can see them all at a glance in the
-- agentic team, and also each project in the agentic team should have its own category in the Microsoft To Do as well.
-- The same thing should be true for the Vikunja plugin." His categories are a provider's LISTS (To Do's todoTaskList,
-- Vikunja's project). Until now the seam (0513, 0518) knew one place per provider: everything went into one Vikunja
-- project. This is the data half of lists; src/tasks/lists.ts is the engine half.
--
--   public.task_list_links   one row per list a provider holds for an office: its external id, its name, whether it is
--                            the provider's default, and the dashboard project it belongs to (null for a list that was
--                            only imported). OFFICE_CARRIER. A list is never deleted here because it vanished there:
--                            `gone_at` says so, and the project it served is freed so a new list is made for it.
--   public.tasks.list_link_id  the CANONICAL group of a task that sits in an imported list with no project (decision (d)
--                            in ADR-0103): Supabase says which list it is in, the provider's copy does not decide it. A
--                            task with a project belongs to the project (its list is the project's), and one with neither
--                            is on the person's own list (the provider's default list).
--   app.task_provider_lists  what the list engine calls with every list a provider reported: imports them, adopts a list
--                            already named after a project, and answers which projects need a list and which lists need
--                            the project's (possibly new) name.
--   app.task_list_made       records the list made (or found) for a project.
--   app.task_list_placed     after a pull: a task in a project's list belongs to that project; a task in an unmapped
--                            imported list belongs to that list's group. Never against a change made here since the last
--                            sync (the conflict rule of 0513: canonical wins).
--   app.tasks_to_push        now carries each task's project, whether that project is live, and its imported list; and
--                            a dashboard project's own to-dos travel too (not only the person's), so a project's list at
--                            the provider holds what the project's to-do page shows. An archived project's tasks stop
--                            travelling (its list is left where it is). History (a done to-do never sent) is not sent.
--   app.task_pulled          spliced: a `priority_within` band from a provider with a coarser scale keeps a canonical
--                            priority already inside it (To Do's three steps cannot hold the office's four).
--   app.task_lists_glance    the reader for "see them all at a glance": every imported list, grouped, with its tasks.
--
-- Idempotent. Rollback (not part of the migration): drop the five functions and the column, then the table; restore
-- app.tasks_to_push from 0803 and app.task_pulled from 0851.

begin;

-- ---- the table ------------------------------------------------------------------------------------------------------

create table if not exists public.task_list_links (
  list_link_id     uuid primary key default gen_random_uuid(),
  office_id        uuid not null references public.offices(office_id),
  provider         text not null,
  external_list_id text not null,
  name             text not null default '',
  project_id       uuid references public.projects(project_id) on delete set null,
  is_default       boolean not null default false,
  origin           text not null default 'imported',
  imported_at      timestamptz not null default app.now_utc(),
  seen_at          timestamptz not null default app.now_utc(),
  gone_at          timestamptz,
  created_at       timestamptz not null default app.now_utc(),
  updated_at       timestamptz not null default app.now_utc(),
  constraint task_list_links_provider_named check (provider ~ '^[a-z][a-z0-9_]{1,30}$'),
  constraint task_list_links_external_id_real check (length(btrim(external_list_id)) > 0),
  constraint task_list_links_origin_known check (origin in ('imported', 'made')),
  constraint task_list_links_one_per_list unique (office_id, provider, external_list_id),
  constraint task_list_links_id_office_key unique (list_link_id, office_id),
  constraint task_list_links_project_same_office
    foreign key (project_id, office_id) references public.projects(project_id, office_id)
);

create unique index if not exists task_list_links_one_per_project
  on public.task_list_links (office_id, provider, project_id) where project_id is not null;
create unique index if not exists task_list_links_one_default
  on public.task_list_links (office_id, provider) where is_default and gone_at is null;
create index if not exists task_list_links_office_idx on public.task_list_links (office_id);

drop trigger if exists a1_office_write_once on public.task_list_links;
create trigger a1_office_write_once before update of office_id on public.task_list_links
  for each row execute function app.office_id_is_write_once();

alter table public.task_list_links enable row level security;
revoke all on table public.task_list_links from anon, authenticated;

comment on table public.task_list_links is
  'A list (a category) a task provider holds for an office, and the dashboard project it belongs to (1190, ADR-0103). '
  'Imported for every list the provider reports; made for every live project. Never deleted because it vanished at the '
  'provider (gone_at), and the office never deletes a list at the provider.';
comment on column public.task_list_links.project_id is
  'The dashboard project this list belongs to. Null: a list that was only imported (a group of its own in the to-do view).';

-- ---- a task's imported list -------------------------------------------------------------------------------------------

alter table public.tasks add column if not exists list_link_id uuid;

do $c$
begin
  if not exists (select 1 from pg_constraint where conname = 'tasks_list_link_id_fkey') then
    alter table public.tasks add constraint tasks_list_link_id_fkey
      foreign key (list_link_id) references public.task_list_links(list_link_id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tasks_list_link_id_same_office') then
    alter table public.tasks add constraint tasks_list_link_id_same_office
      foreign key (list_link_id, office_id) references public.task_list_links(list_link_id, office_id);
  end if;
end
$c$;

create index if not exists tasks_list_link_idx on public.tasks (list_link_id) where list_link_id is not null;

comment on column public.tasks.list_link_id is
  '1190 (ADR-0103): the imported list this task is grouped under, when it has no dashboard project. Canonical: the '
  'provider''s copy does not decide it, the office does (app.task_list_placed applies a move made there like any edit).';

-- ---- which projects are live, and what their list is called ------------------------------------------------------------

/*
  A project's list is named after the project. Two live projects with the same name would ask for the same list and the
  second would take over the first's, so the later one carries its slug as well: "Kitchen (kitchen-2)".
*/
create or replace function app.task_list_name_for(p_office uuid, p_project uuid)
returns text
language sql
stable
security definer
set search_path to ''
as $f$
  select case
    when exists (select 1 from public.projects o
                  where o.office_id = p.office_id and o.project_id <> p.project_id
                    and o.status in ('active', 'paused') and not coalesce(o.is_fixture, false)
                    and lower(btrim(o.name)) = lower(btrim(p.name))
                    and (o.created_at, o.project_id) < (p.created_at, p.project_id))
      then left(btrim(p.name), 200) || ' (' || p.slug || ')'
    else left(btrim(p.name), 250)
  end
    from public.projects p
   where p.project_id = p_project and p.office_id = p_office
$f$;
revoke all on function app.task_list_name_for(uuid, uuid) from public, anon, authenticated, service_role;

-- ---- what the list engine calls with the provider's lists --------------------------------------------------------------

create or replace function app.task_provider_lists(p_office uuid, p_provider text, p_lists jsonb)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
declare
  v_provider text := btrim(coalesce(p_provider, ''));
  v_seen     text[];
  v_gone     int;
  v_adopted  int;
begin
  perform app.require_office(p_office);
  if v_provider !~ '^[a-z][a-z0-9_]{1,30}$' then
    return jsonb_build_object('error', 'a list needs a provider');
  end if;
  if jsonb_typeof(coalesce(p_lists, 'null'::jsonb)) <> 'array' then
    return jsonb_build_object('error', 'the lists must be an array');
  end if;

  select coalesce(array_agg(distinct btrim(e ->> 'id')), '{}') into v_seen
    from jsonb_array_elements(p_lists) e
   where coalesce(btrim(e ->> 'id'), '') <> '';

  /*
    GONE FIRST, so a default that moved can be recorded below. A list that vanished at the provider is kept (with when),
    and the project it served is freed: a live project then gets a new list on this round. The tasks keep their project.
  */
  update public.task_list_links
     set gone_at = coalesce(gone_at, app.now_utc()), project_id = null, is_default = false, updated_at = app.now_utc()
   where office_id = p_office and provider = v_provider and gone_at is null
     and not (external_list_id = any (v_seen));
  get diagnostics v_gone = row_count;

  update public.task_list_links
     set is_default = false, updated_at = app.now_utc()
   where office_id = p_office and provider = v_provider and is_default
     and external_list_id not in (select btrim(e ->> 'id') from jsonb_array_elements(p_lists) e
                                   where coalesce((e ->> 'is_default')::boolean, false));

  -- IMPORT: every list, by its id. Its name is what the provider calls it now; a list back from the dead is live again.
  insert into public.task_list_links as l (office_id, provider, external_list_id, name, is_default, origin)
  select p_office, v_provider, btrim(e ->> 'id'), left(coalesce(e ->> 'name', ''), 255),
         coalesce((e ->> 'is_default')::boolean, false), 'imported'
    from (select distinct on (btrim(x ->> 'id')) x as e from jsonb_array_elements(p_lists) x
           where coalesce(btrim(x ->> 'id'), '') <> '' order by btrim(x ->> 'id')) d
  on conflict (office_id, provider, external_list_id) do update
     set name = excluded.name,
         is_default = excluded.is_default,
         seen_at = app.now_utc(),
         gone_at = null,
         updated_at = app.now_utc();

  /*
    ADOPTION BY NAME, which is what makes a re-run never make a second list: a live project with no list here, and an
    unmapped, non-default list already called exactly what the project's list would be called (made by an earlier round
    whose record was lost, or a list Grant already kept under that name), is that project's list.
  */
  with wanting as (
    select p.project_id, app.task_list_name_for(p_office, p.project_id) as want
      from public.projects p
     where p.office_id = p_office and p.status in ('active', 'paused') and not coalesce(p.is_fixture, false)
       and not exists (select 1 from public.task_list_links k
                        where k.office_id = p_office and k.provider = v_provider and k.project_id = p.project_id)
  ), pick as (
    select distinct on (w.project_id) w.project_id, l.list_link_id
      from wanting w
      join public.task_list_links l
        on l.office_id = p_office and l.provider = v_provider and l.gone_at is null
       and l.project_id is null and not l.is_default and l.name = w.want
     order by w.project_id, l.imported_at, l.list_link_id
  )
  update public.task_list_links l
     set project_id = pick.project_id, updated_at = app.now_utc()
    from pick
   where l.list_link_id = pick.list_link_id
     and not exists (select 1 from pick p2 where p2.list_link_id = pick.list_link_id and p2.project_id < pick.project_id);
  get diagnostics v_adopted = row_count;

  return jsonb_build_object(
    'ok', true,
    'gone', v_gone,
    'adopted', v_adopted,
    -- Live projects with no list at this provider: the engine makes one each, named so.
    'need', (select coalesce(jsonb_agg(jsonb_build_object(
                'project_id', p.project_id, 'slug', p.slug,
                'name', app.task_list_name_for(p_office, p.project_id)) order by p.created_at, p.project_id), '[]'::jsonb)
               from public.projects p
              where p.office_id = p_office and p.status in ('active', 'paused') and not coalesce(p.is_fixture, false)
                and not exists (select 1 from public.task_list_links k
                                 where k.office_id = p_office and k.provider = v_provider and k.project_id = p.project_id)),
    -- A live project whose list is called something else (the project was renamed here): the engine renames the list.
    -- An archived project's list is left exactly as it is.
    'rename', (select coalesce(jsonb_agg(jsonb_build_object(
                  'list_link_id', l.list_link_id, 'external_list_id', l.external_list_id,
                  'project_id', p.project_id, 'name', app.task_list_name_for(p_office, p.project_id))), '[]'::jsonb)
                 from public.task_list_links l
                 join public.projects p on p.project_id = l.project_id and p.office_id = p_office
                where l.office_id = p_office and l.provider = v_provider and l.gone_at is null
                  and p.status in ('active', 'paused')
                  and l.name is distinct from app.task_list_name_for(p_office, p.project_id)),
    'lists', (select coalesce(jsonb_agg(jsonb_build_object(
                 'list_link_id', l.list_link_id, 'external_list_id', l.external_list_id, 'name', l.name,
                 'project_id', l.project_id, 'is_default', l.is_default) order by l.imported_at, l.list_link_id), '[]'::jsonb)
                from public.task_list_links l
               where l.office_id = p_office and l.provider = v_provider and l.gone_at is null));
end
$f$;
revoke all on function app.task_provider_lists(uuid, text, jsonb) from public, anon, authenticated, service_role;

-- ---- a list made (or found) for a project, or renamed ------------------------------------------------------------------

create or replace function app.task_list_made(p_office uuid, p_provider text, p_project uuid, p_external_list_id text, p_name text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
declare
  v_ext  text := btrim(coalesce(p_external_list_id, ''));
  v_held uuid;
  v_link uuid;
begin
  perform app.require_office(p_office);
  if v_ext = '' or btrim(coalesce(p_provider, '')) !~ '^[a-z][a-z0-9_]{1,30}$' then
    return jsonb_build_object('error', 'a list needs a provider and an id');
  end if;
  if p_project is not null and not exists (select 1 from public.projects
                                            where project_id = p_project and office_id = p_office) then
    -- Another office's project reads exactly like one that does not exist.
    return jsonb_build_object('error', 'no such project');
  end if;
  select project_id into v_held from public.task_list_links
   where office_id = p_office and provider = p_provider and external_list_id = v_ext;
  if v_held is not null and p_project is not null and v_held <> p_project then
    -- One list serves one project. Two projects are never quietly merged into one list.
    return jsonb_build_object('error', 'that list already belongs to another project');
  end if;
  if p_project is not null then
    -- The project's old list (gone, or replaced) lets go of it first: one list per project.
    update public.task_list_links set project_id = null, updated_at = app.now_utc()
     where office_id = p_office and provider = p_provider and project_id = p_project and external_list_id <> v_ext;
  end if;
  insert into public.task_list_links (office_id, provider, external_list_id, name, project_id, origin)
  values (p_office, p_provider, v_ext, left(coalesce(p_name, ''), 255), p_project, 'made')
  on conflict (office_id, provider, external_list_id) do update
     set name = left(coalesce(p_name, public.task_list_links.name), 255),
         project_id = coalesce(p_project, public.task_list_links.project_id),
         seen_at = app.now_utc(), gone_at = null, updated_at = app.now_utc()
  returning list_link_id into v_link;
  return jsonb_build_object('ok', true, 'list', v_ext, 'project', p_project, 'list_link_id', v_link);
end
$f$;
revoke all on function app.task_list_made(uuid, text, uuid, text, text) from public, anon, authenticated, service_role;

-- ---- after a pull: which project or list a task belongs to -------------------------------------------------------------

create or replace function app.task_list_placed(p_office uuid, p_provider text, p_external_id text, p_external_list_id text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
declare
  v_link   public.task_links%rowtype;
  v_task   public.tasks%rowtype;
  v_list   public.task_list_links%rowtype;
  v_proj   uuid;
  v_group  uuid;
begin
  perform app.require_office(p_office);
  select l.* into v_link from public.task_links l
    join public.tasks t on t.task_id = l.task_id and t.office_id = p_office
   where l.provider = p_provider and l.external_id = btrim(coalesce(p_external_id, ''));
  if not found then
    return jsonb_build_object('ok', false, 'placed', false, 'why', 'no such task');
  end if;
  select * into v_task from public.tasks where task_id = v_link.task_id and office_id = p_office;
  select * into v_list from public.task_list_links
   where office_id = p_office and provider = p_provider and external_list_id = btrim(coalesce(p_external_list_id, ''))
     and gone_at is null;
  if not found then
    return jsonb_build_object('ok', true, 'placed', false, 'why', 'not a list the office has imported');
  end if;
  /*
    CANONICAL WINS (0513). A task changed here since the provider last saw it (a conflict, or a move not yet pushed) is
    not moved by what the provider says: the push that follows brings the provider into line instead.
  */
  if v_task.revision > coalesce(v_link.synced_revision, 0) then
    return jsonb_build_object('ok', true, 'placed', false, 'why', 'changed here since the last sync');
  end if;

  if v_list.project_id is not null then
    -- (c) a task in a project's list belongs to that project.
    v_proj := v_list.project_id;
    v_group := null;
  elsif v_list.is_default then
    -- The provider's default list is the person's own list: no project, no group.
    v_proj := null;
    v_group := null;
  else
    -- (d) an imported list with no project: the task is grouped under that list, here, canonically.
    v_proj := null;
    v_group := v_list.list_link_id;
  end if;

  if v_task.project_id is not distinct from v_proj and v_task.list_link_id is not distinct from v_group then
    return jsonb_build_object('ok', true, 'placed', false, 'why', 'already there');
  end if;

  update public.tasks set project_id = v_proj, list_link_id = v_group
   where task_id = v_task.task_id and office_id = p_office;
  /*
    The move CAME FROM the provider, so the provider already holds it: the watermark follows the revision this update made,
    exactly as app.task_pulled does for a field it applies. Without this the next round would push the task straight back.
  */
  update public.task_links l
     set synced_revision = t.revision, updated_at = app.now_utc()
    from public.tasks t
   where l.task_id = v_task.task_id and l.provider = p_provider and t.task_id = l.task_id;
  return jsonb_build_object('ok', true, 'placed', true,
    'project', (select slug from public.projects where project_id = v_proj and office_id = p_office),
    'list', case when v_group is null then null else v_list.name end);
end
$f$;
revoke all on function app.task_list_placed(uuid, text, text, text) from public, anon, authenticated, service_role;

-- ---- what to push: a project's own to-dos too, with where each belongs -------------------------------------------------

create or replace function app.tasks_to_push(p_office uuid, p_provider text, p_limit integer default 200)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
begin
  perform app.require_office(p_office);
  return (
  with mine as (
    select t.*,
           -- 0950: a failed first create leaves a placeholder link (pending:<task>) so the failure has somewhere to
           -- live. It is not a task at the provider, and offering it as one made every retry an UPDATE of an id that
           -- never existed.
           case when l.external_id like 'pending:%' then null else l.external_id end as external_id,
           l.external_project_id, l.synced_revision,
           p.status as project_status,
           ll.external_list_id as imported_list
      from public.tasks t
      left join public.task_links l
        on l.task_id = t.task_id and l.provider = p_provider
      left join public.projects p
        on p.project_id = t.project_id and p.office_id = p_office
      left join public.task_list_links ll
        on ll.list_link_id = t.list_link_id and ll.office_id = p_office and ll.provider = p_provider
           and ll.gone_at is null
     where t.office_id = p_office
       -- 0597: a harness task never leaves the office (see app.reminders_due).
       and not app.harness_task(t.is_fixture, t.job_id)
       and (
         t.assigned_to_human
         /*
           1190 (ADR-0103): a dashboard project's own to-dos travel too, so the project's list at the provider holds what
           its to-do page shows. Not a milestone (a heading inside the project, not a to-do), and not history: a to-do
           already done or cancelled is sent only when it was sent before (so its completion reaches the provider).
         */
         or (t.project_id is not null and not t.is_milestone
             and not coalesce(p.is_fixture, false)
             and (l.task_id is not null or t.state not in ('done', 'cancelled')))
       )
       -- An archived (or archiving, or restoring) project's tasks stop travelling. Its list is left where it is.
       and (t.project_id is null or p.status in ('active', 'paused'))
       -- Never pushed, or moved since it was.
       and (l.task_id is null or t.revision > coalesce(l.synced_revision, 0))
     order by t.updated_at
     limit greatest(coalesce(p_limit, 200), 1)
  )
  select jsonb_build_object(
    'provider', p_provider,
    'upserts', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', m.task_id, 'revision', m.revision,
        'title', m.title, 'detail', m.detail,
        'state', m.state, 'done', m.state = 'done',
        'priority', m.priority, 'due_on', m.due_on, 'starts_on', m.starts_on,
        'remind_at', m.remind_at, 'labels', to_jsonb(m.labels),
        'parent', m.parent_task_id,
        'project', (select p.slug from public.projects p where p.project_id = m.project_id and p.office_id = p_office),
        'project_id', m.project_id,
        'list_link_id', m.list_link_id,
        'imported_list', m.imported_list,
        'external_id', m.external_id,
        'external_project_id', m.external_project_id) order by m.updated_at), '[]'::jsonb)
      from mine m),
    /*
      Deletions travel in the same answer as the upserts, because a provider
      that learns about them separately will eventually apply them in the
      wrong order and resurrect a task Grant deleted.
    */
    'deletes', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', d.task_id, 'title', d.title,
        -- 0950: a placeholder names nothing at the provider, so it is not offered as something to remove there.
        'links', coalesce((select jsonb_agg(e) from jsonb_array_elements(d.links) e
                            where coalesce(e ->> 'external_id', '') not like 'pending:%'), '[]'::jsonb))), '[]'::jsonb)
      from public.task_tombstones d
     where d.office_id = p_office
       and d.cleared_at is null
       and d.links @> jsonb_build_array(jsonb_build_object('provider', p_provider)))
  )
  );
end;
$function$;
revoke all on function app.tasks_to_push(uuid, text, integer) from public, anon, authenticated, service_role;

-- ---- task_pulled: a coarser scale's band keeps a canonical priority inside it ----------------------------------------

do $splice$
declare
  v text;
  v_anchor text := E'       and nullif(p_fields ->> ''priority'', '''')::int is distinct from v_task.priority then';
begin
  v := pg_get_functiondef('app.task_pulled(uuid,text,text,jsonb)'::regprocedure);
  if position('priority_within' in v) > 0 then
    return;
  end if;
  if (select count(*) from regexp_matches(v, 'is distinct from v_task\.priority then', 'g')) <> 1
     or position(v_anchor in v) = 0 then
    raise exception '1190: the priority anchor in app.task_pulled is not where it was';
  end if;
  v := replace(v, v_anchor,
    E'       and nullif(p_fields ->> ''priority'', '''')::int is distinct from v_task.priority\n'
    || E'       -- 1190 (ADR-0103): a provider with a coarser scale says the band its value stands for; a canonical\n'
    || E'       -- priority already inside that band is what the provider''s value means, and is kept.\n'
    || E'       and not (coalesce(jsonb_typeof(p_fields -> ''priority_within''), '''') = ''array''\n'
    || E'                and v_task.priority between (p_fields #>> ''{priority_within,0}'')::int\n'
    || E'                                        and (p_fields #>> ''{priority_within,1}'')::int) then');
  execute v;
end
$splice$;

-- ---- at a glance: every imported list, grouped, with what is in it ---------------------------------------------------

create or replace function app.task_lists_glance(p_office uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $f$
begin
  perform app.require_office(p_office);
  return (
    with lists as (
      select l.*, p.slug as project_slug, p.name as project_name, p.status as project_status
        from public.task_list_links l
        left join public.projects p on p.project_id = l.project_id and p.office_id = p_office
       where l.office_id = p_office and l.gone_at is null
    ), members as (
      -- The CANONICAL group of each task (ADR-0103): its project's list, its imported list, or the default list.
      select ls.list_link_id, t.task_id, t.title, t.state, t.due_on, t.priority, t.updated_at
        from lists ls
        join public.tasks t
          on t.office_id = p_office
         and not app.harness_task(t.is_fixture, t.job_id)
         and t.state <> 'cancelled'
         and (
           (ls.project_id is not null and t.project_id = ls.project_id and not t.is_milestone)
           or (ls.project_id is null and not ls.is_default and t.list_link_id = ls.list_link_id)
           or (ls.is_default and ls.project_id is null and t.assigned_to_human
               and t.project_id is null and t.list_link_id is null)
         )
    )
    select jsonb_build_object(
      'lists', coalesce(jsonb_agg(jsonb_build_object(
        'id', ls.list_link_id,
        'provider', ls.provider,
        'name', ls.name,
        'is_default', ls.is_default,
        'origin', ls.origin,
        'imported_at', ls.imported_at,
        'project', case when ls.project_id is null then null else jsonb_build_object(
          'slug', ls.project_slug, 'name', ls.project_name, 'status', ls.project_status) end,
        'open', (select count(*) from members m where m.list_link_id = ls.list_link_id and m.state <> 'done'),
        'done', (select count(*) from members m where m.list_link_id = ls.list_link_id and m.state = 'done'),
        'tasks', (select coalesce(jsonb_agg(jsonb_build_object(
                     'id', x.task_id, 'title', x.title, 'state', x.state, 'due_on', x.due_on, 'priority', x.priority)
                     order by x.due_on nulls last, x.updated_at desc), '[]'::jsonb)
                    from (select * from members m where m.list_link_id = ls.list_link_id and m.state <> 'done'
                           order by m.due_on nulls last, m.updated_at desc limit 25) x)
      ) order by ls.provider, ls.is_default desc, (ls.project_id is null), lower(ls.name), ls.list_link_id), '[]'::jsonb),
      'providers', (select coalesce(jsonb_agg(distinct ls2.provider), '[]'::jsonb) from lists ls2)
    )
    from lists ls
  );
end
$f$;
revoke all on function app.task_lists_glance(uuid) from public, anon, authenticated, service_role;

create or replace function public.task_lists_glance(p_office uuid)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $f$ select app.task_lists_glance(p_office) $f$;
revoke all on function public.task_lists_glance(uuid) from public, anon, authenticated;
grant execute on function public.task_lists_glance(uuid) to service_role;

-- ---- drive it: in a block that is always rolled back, so nothing here keeps a row ---------------------------------------

do $drive$
declare
  v_office uuid := app.test_office();
  v_p1 uuid;
  v_p2 uuid;
  v jsonb;
  v_task uuid;
begin
  if v_office is null then
    raise notice '1190 drive: no test office on this database, skipped';
    return;
  end if;
  begin
  insert into public.projects (office_id, slug, name) values (v_office, 'mig1190-alpha', 'Mig 1190 Alpha')
    returning project_id into v_p1;
  -- Made a moment later than the first, so it is the second of the two same-named projects whatever the uuids are.
  insert into public.projects (office_id, slug, name, created_at)
  values (v_office, 'mig1190-beta', 'Mig 1190 Alpha', app.now_utc() + interval '1 second')
    returning project_id into v_p2;

  v := app.task_provider_lists(v_office, 'mig1190', '[{"id":"L0","name":"Tasks","is_default":true},{"id":"L1","name":"Groceries"}]');
  if (v ->> 'ok')::boolean is not true or jsonb_array_length(v -> 'lists') <> 2 then
    raise exception '1190: two lists were not imported: %', v;
  end if;
  if not exists (select 1 from jsonb_array_elements(v -> 'need') e where (e ->> 'project_id')::uuid = v_p1 and e ->> 'name' = 'Mig 1190 Alpha')
     or not exists (select 1 from jsonb_array_elements(v -> 'need') e where (e ->> 'project_id')::uuid = v_p2 and e ->> 'name' = 'Mig 1190 Alpha (mig1190-beta)') then
    raise exception '1190: the two same-named projects were not each asked a list of their own: %', v -> 'need';
  end if;
  perform app.task_list_made(v_office, 'mig1190', v_p1, 'L2', 'Mig 1190 Alpha');
  v := app.task_list_made(v_office, 'mig1190', v_p2, 'L2', 'Mig 1190 Alpha');
  if v ->> 'error' is null then
    raise exception '1190: one list was given to two projects';
  end if;

  -- Placement: a task pulled into the project's list belongs to the project; into Groceries, to that group.
  v_task := (app.my_task_add(p_office => v_office, p_title => 'mig1190 placed') ->> 'id')::uuid;
  insert into public.task_links (task_id, provider, external_id, external_project_id, synced_revision, sync_state)
  select v_task, 'mig1190', 'X1', 'L2', t.revision, 'ok' from public.tasks t where t.task_id = v_task;
  v := app.task_list_placed(v_office, 'mig1190', 'X1', 'L2');
  if not exists (select 1 from public.tasks where task_id = v_task and project_id = v_p1 and list_link_id is null) then
    raise exception '1190: a task in a project''s list did not join the project: %', v;
  end if;
  v := app.task_list_placed(v_office, 'mig1190', 'X1', 'L1');
  if not exists (select 1 from public.tasks t join public.task_list_links l on l.list_link_id = t.list_link_id
                  where t.task_id = v_task and t.project_id is null and l.external_list_id = 'L1') then
    raise exception '1190: a task in an imported list was not grouped under it: %', v;
  end if;
  if exists (select 1 from public.task_links l join public.tasks t on t.task_id = l.task_id
              where l.task_id = v_task and l.synced_revision <> t.revision) then
    raise exception '1190: a placement from the provider left the task owing a push';
  end if;

  -- The band: a canonical 10 inside high's 1..20 is kept; a 100 is moved.
  update public.tasks set priority = 10 where task_id = v_task;
  update public.task_links l set synced_revision = t.revision from public.tasks t where t.task_id = l.task_id and l.task_id = v_task;
  perform app.task_pulled(v_office, 'mig1190', 'X1', '{"priority":20,"priority_within":[1,20]}');
  if (select priority from public.tasks where task_id = v_task) <> 10 then
    raise exception '1190: a priority inside the band was overwritten';
  end if;
  perform app.task_pulled(v_office, 'mig1190', 'X1', '{"priority":100,"priority_within":[51,100000]}');
  if (select priority from public.tasks where task_id = v_task) <> 100 then
    raise exception '1190: a priority outside the band was not applied';
  end if;
  -- CONTROL: a provider that sends no band (Vikunja) still has its priority applied exactly as before.
  update public.task_links l set synced_revision = t.revision from public.tasks t where t.task_id = l.task_id and l.task_id = v_task;
  perform app.task_pulled(v_office, 'mig1190', 'X1', '{"priority":50}');
  if (select priority from public.tasks where task_id = v_task) <> 50 then
    raise exception '1190: a priority from a provider with no band was not applied';
  end if;

  -- Gone: a list that vanished frees its project, which is asked for again.
  v := app.task_provider_lists(v_office, 'mig1190', '[{"id":"L0","name":"Tasks","is_default":true},{"id":"L1","name":"Groceries"}]');
  if not exists (select 1 from jsonb_array_elements(v -> 'need') e where (e ->> 'project_id')::uuid = v_p1) then
    raise exception '1190: a project whose list vanished was not asked a new one: %', v;
  end if;

  -- Every row above is undone by raising this sentinel inside the block; anything else is a real failure.
  raise exception '1190-drive-held';
  exception when others then
    if sqlerrm <> '1190-drive-held' then raise; end if;
  end;
  raise notice '1190 drive: import, one list per project, same-name projects, placement, band and gone all held';
end
$drive$;

commit;
