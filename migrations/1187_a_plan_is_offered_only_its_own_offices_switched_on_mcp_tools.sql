-- 1187 - a plan is offered only its own office's switched-on MCP tools (#519, ADR-0101)
--
-- The half of #519 a plan reads. 1186 stores the owner's switch and the server's credential; this says, for ONE job,
-- which MCP tools its plan may name and, for one named capability, which server and tool it is.
--
-- A tool is CALLABLE for a job only when every one of these holds, read together at the moment of asking:
--   * its server belongs to the JOB'S office (never the office that happens to hold the catalogue row's name),
--     is enabled, not disconnected, and holds a bearer credential;
--   * the server still lists it (not vanished);
--   * the owner switched it on (allowed_at), AND the schema it has now is the schema he switched on (sha256);
--   * its capability row is enabled and below level 3 (never autonomous, never proposable: goal.ts).
-- Anything less and the capability is not offered to the plan at all, and a step naming it finds no server.
--
-- It also closes a leak the registry has had since 0760: `tool_permissions` is one catalogue for the deployment, so the
-- capability brief (app.capability_index_core) listed every office's MCP-offered rows to every office, server name
-- included. app.hq_mcp already filtered them (0760); the brief now asks the same question, through one function.
-- Idempotent.

begin;

/*
  Whether a registry row is any office's to see: every row that is not an MCP tool, and an MCP tool only for the office
  whose server offered it. Keyed on BOTH ways a row is known to be MCP: offered_as from a discovered tool, and the
  `mcp:` delivered_by app.offer_mcp_tool writes, so a row whose discovery was purged does not become everyone's.
*/
create or replace function app.tool_is_offices(p_office uuid, p_tool text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $f$
  select case
    when p_tool is null then false
    when not exists (select 1 from public.mcp_discovered_tools d where d.offered_as = p_tool)
         and coalesce((select t.delivered_by from public.tool_permissions t where t.tool = p_tool), '') !~ '^mcp:'
      then true
    else p_office is not null and exists (
      select 1 from public.mcp_discovered_tools d
        join public.mcp_providers p on p.provider_id = d.provider_id
       where d.offered_as = p_tool and p.office_id = p_office)
  end
$f$;
revoke all on function app.tool_is_offices(uuid, text) from public, anon, authenticated, service_role;

-- One view of "callable", so the catalogue a plan is shown and the step that runs ask exactly the same question.
create or replace function app.mcp_callable(p_office uuid)
returns table (
  capability text, level smallint, provider_id uuid, provider_name text, endpoint text, external_name text,
  input_schema jsonb, schema_sha256 text, discovered_id uuid, reads_as text, reach text)
language sql
stable
security definer
set search_path to ''
as $f$
  select t.tool, t.level::smallint, p.provider_id, p.name, p.endpoint, d.external_name,
         d.input_schema, app.mcp_schema_sha256(d.input_schema), d.discovered_id,
         case when app.mcp_server_is_own(p_office, p.provider_id) then 'office' else 'outside' end,
         d.reach
    from public.mcp_discovered_tools d
    join public.mcp_providers p on p.provider_id = d.provider_id
    join public.tool_permissions t on t.tool = d.offered_as
   where p_office is not null
     and p.office_id = p_office
     and p.enabled and p.revoked_at is null
     and p.auth_kind = 'bearer' and p.credential_ref is not null
     and d.vanished_at is null
     and d.allowed_at is not null
     and d.allowed_schema_sha256 = app.mcp_schema_sha256(d.input_schema)
     and t.enabled and t.level < 3
$f$;
revoke all on function app.mcp_callable(uuid) from public, anon, authenticated, service_role;

/*
  What a plan may name, for one job: each callable tool's capability, level, and its ARGUMENT NAMES (from the schema the
  owner switched on). Not the server's description of the tool: that text is the server's, and a description is the first
  place a server would put an instruction. The sentence a plan reads is written by src/agents/goal.ts from these fields.
*/
create or replace function app.mcp_plan_offers(p_job uuid)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $f$
  select coalesce(jsonb_agg(jsonb_build_object(
           'capability', c.capability, 'level', c.level, 'server', c.provider_name,
           'tool', c.external_name, 'schema', c.input_schema, 'reads_as', c.reads_as, 'reach', c.reach)
           order by c.capability), '[]'::jsonb)
    from app.mcp_callable(app.job_office(p_job)) c
   where p_job is not null
$f$;
revoke all on function app.mcp_plan_offers(uuid) from public, anon, authenticated, service_role;

/*
  The server and tool behind ONE capability, for one job, at the moment of asking and again at the moment of calling.
  Null when it is not callable now, for any reason: another office's, switched off, schema changed, server gone.
*/
create or replace function app.mcp_offer(p_job uuid, p_capability text)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $f$
  select jsonb_build_object(
           'capability', c.capability, 'level', c.level, 'server', c.provider_id, 'server_name', c.provider_name,
           'endpoint', c.endpoint, 'tool', c.external_name, 'schema', c.input_schema,
           'schema_sha256', c.schema_sha256, 'reads_as', c.reads_as, 'reach', c.reach)
    from app.mcp_callable(app.job_office(p_job)) c
   where p_job is not null and c.capability = btrim(p_capability)
   limit 1
$f$;
revoke all on function app.mcp_offer(uuid, text) from public, anon, authenticated, service_role;

-- The capability brief: the registry rows it lists are the office's own (spliced into the LIVE body, so whatever else
-- the brief says is untouched).
do $splice$
declare
  v text;
  v_from constant text := E'      from public.tool_permissions t\n  ),';
  v_to constant text := E'      from public.tool_permissions t\n'
    || E'     -- 1187 (#519): another office''s MCP tool is not this office''s to list.\n'
    || E'     where app.tool_is_offices(p_office, t.tool)\n  ),';
  v_hits int;
begin
  v := pg_get_functiondef('app.capability_index_core(uuid, text)'::regprocedure);
  if position('app.tool_is_offices' in v) > 0 then
    return;
  end if;
  select count(*) into v_hits from regexp_matches(v, E'      from public\\.tool_permissions t\n  \\),', 'g');
  if v_hits <> 1 then
    raise exception '1187: expected one tool_permissions source in app.capability_index_core, found %', v_hits;
  end if;
  execute replace(v, v_from, v_to);
end
$splice$;

-- ---- drive it (nothing here writes a row) ----------------------------------------------------------------------------

do $drive$
declare
  v_office uuid := (select o.office_id from public.offices o where o.state = 'active' order by o.created_at limit 1);
  v_job uuid := (select j.job_id from public.jobs j order by j.created_at desc limit 1);
begin
  if app.mcp_plan_offers(null) <> '[]'::jsonb or app.mcp_offer(null, 'anything.at_all') is not null then
    raise exception '1187: a job-less caller is offered an MCP tool';
  end if;
  if exists (select 1 from app.mcp_callable(null)) then
    raise exception '1187: an office-less caller has callable MCP tools';
  end if;
  -- A row that is not MCP is every office's; a name nobody has is nobody's.
  if v_office is not null then
    if not app.tool_is_offices(v_office, coalesce((select t.tool from public.tool_permissions t
                                                     where coalesce(t.delivered_by, '') !~ '^mcp:'
                                                       and not exists (select 1 from public.mcp_discovered_tools d
                                                                        where d.offered_as = t.tool)
                                                     order by t.tool limit 1), 'draft.create')) then
      raise exception '1187: an ordinary capability is hidden from an office';
    end if;
    perform app.capability_index_core(v_office, null);
  end if;
  if app.tool_is_offices(v_office, null) then
    raise exception '1187: a nameless tool is an office''s';
  end if;
  if v_job is not null and app.mcp_offer(v_job, 'no-such.tool_1187') is not null then
    raise exception '1187: a capability nobody switched on is offered';
  end if;
end
$drive$;

commit;
