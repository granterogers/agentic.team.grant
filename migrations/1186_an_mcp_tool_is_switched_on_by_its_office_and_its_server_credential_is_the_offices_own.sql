-- 1186 - an MCP tool is switched on by its office's owner, and the server's credential is that office's own (#519, ADR-0101)
--
-- The office has been an MCP CLIENT for discovery since #265 (0440, 0760, 0802): `mcp_providers` holds the servers an
-- office registered, `mcp_discovered_tools` what each says it offers, and `offered_as` maps one discovered tool to ONE
-- row of the capability registry (`tool_permissions`), created DISABLED, unique to that provider (0760). Nothing could
-- call a tool. #519 asks for a plan step that can, and for five things first. This migration is the storage half of
-- four of them; 1187 is the half a plan reads, and the step itself is src/agents/plan-mcp.ts.
--
--   1. offered_as: kept exactly as 0440/0760 made it. The capability a plan step names IS the offered row.
--   2. A per-tool allow-list the office's owner switches on (`allowed_at`, default null: OFF for every tool, so nothing is
--      callable until he switches it on). Switching on records WHO and the sha256 of the tool's input schema AT THAT
--      MOMENT; a rediscovery that changes the schema leaves the switch on but makes the tool not callable until he
--      switches it on again (1187's readers compare the two). Switching on also switches on the tool's own registry row
--      (it is this provider's alone, 0760), and switching off switches it off. A row switched off any other way (a
--      disconnect, the registry) still wins: 1187 offers a tool only when BOTH hold.
--   3. (the approval fingerprint is code: src/agents/plan-mcp.ts binds server, tool, schema hash and exact arguments.)
--   4. A per-server credential in the vault, under a name that carries the server (`mcp.provider.<uuid>.bearer`), classed
--      `office_integration` by app.credential_class. It is never served by app.deployment_credential (which serves only
--      `human_integration`), only by app.mcp_provider_bearer(job, provider), which answers for a provider of the CLAIMED
--      JOB'S OWN office and nothing else. It is stored by the owner (app.mcp_provider_set_credential) and never returned.
--   5. A #514 destination kind `mcp` in app.destination_audience: inside ONLY when the tool's server is the deployment's
--      own MCP endpoint AND the credential the office holds for it is a token of an enabled MCP client of the SAME office
--      (so arguments land in the office's own call log, nowhere else). Every other server, and anything unprovable, is
--      outside.
--
-- Also: app.mcp_provider_refresh lets the owner ask a registered server to list its tools again (the mcp.discover job,
-- tools/list over Streamable HTTP), and app.mcp_inventory says, per tool, whether it is switched on and callable.
--
-- Who may switch, store or refresh: the office's own person (app.office_authority_refusal), or a test principal for the
-- TEST office only, which is all test traffic (the live run, scripts/live/mcp-call-test-office.ts). Idempotent.

begin;

-- ---- 2. the allow-list ------------------------------------------------------------------------------------------------

alter table public.mcp_discovered_tools
  add column if not exists allowed_at timestamptz,
  add column if not exists allowed_by text,
  add column if not exists allowed_schema_sha256 text;

do $c$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.mcp_discovered_tools'::regclass
                    and conname = 'mcp_tool_allowed_says_who_and_what') then
    alter table public.mcp_discovered_tools add constraint mcp_tool_allowed_says_who_and_what
      check (allowed_at is null
             or (coalesce(btrim(allowed_by), '') <> '' and allowed_schema_sha256 ~ '^[0-9a-f]{64}$'));
  end if;
end
$c$;

comment on column public.mcp_discovered_tools.allowed_at is
  '1186 (#519): when this office''s owner switched the tool on for plans. Null is off, the default for every tool.';
comment on column public.mcp_discovered_tools.allowed_schema_sha256 is
  '1186 (#519): the sha256 of input_schema when it was switched on. A different schema now is not callable until it is '
  'switched on again.';

create or replace function app.mcp_schema_sha256(p_schema jsonb)
returns text
language sql
immutable
set search_path to ''
as $f$
  -- jsonb's text form is canonical (keys ordered, whitespace fixed), so one schema has one hash.
  select encode(pg_catalog.sha256(pg_catalog.convert_to(coalesce(p_schema, '{}'::jsonb)::text, 'UTF8')), 'hex')
$f$;
revoke all on function app.mcp_schema_sha256(jsonb) from public, anon, authenticated, service_role;

-- ---- 4. the per-server credential -------------------------------------------------------------------------------------

create or replace function app.mcp_credential_name(p_provider uuid)
returns text
language sql
immutable
set search_path to ''
as $f$ select case when p_provider is null then null else 'mcp.provider.' || p_provider::text || '.bearer' end $f$;
revoke all on function app.mcp_credential_name(uuid) from public, anon, authenticated, service_role;

-- The class, spliced into the LIVE app.credential_class just before its `else null`, by pattern (the uuid is the
-- server's), so every name 1175 classified keeps its class and a name of this shape with anything else in it does not.
do $splice$
declare
  v text;
  v_hits int;
begin
  v := pg_get_functiondef('app.credential_class(text)'::regprocedure);
  if position('office_integration' in v) > 0 then
    return;
  end if;
  select count(*) into v_hits from regexp_matches(v, '\n    else null\n', 'g');
  if v_hits <> 1 then
    raise exception '1186: expected one "else null" in app.credential_class, found %', v_hits;
  end if;
  v := replace(v, E'\n    else null\n',
    E'\n    -- One office''s credential for one MCP server it registered (1186, #519): served only by app.mcp_provider_bearer,\n'
    || E'    -- to a job of that office. Never app.deployment_credential, which serves human_integration alone.\n'
    || E'    when p_name ~ ''^mcp\\.provider\\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.bearer$''\n'
    || E'      then ''office_integration''\n'
    || E'    else null\n');
  execute v;
end
$splice$;

/*
  Who may change what an office's MCP servers can do: the office's own person, by the same question every door that
  decides asks (1135). A test principal acts only on test traffic, and the TEST office is nothing else, so there it may.
*/
create or replace function app.mcp_owner_refusal(p_office uuid, p_by text)
returns text
language sql
stable
security definer
set search_path to ''
as $f$
  select case
    when p_office is not null and app.principal_kind(p_by) = 'harness' and p_office = app.test_office() then null
    else app.office_authority_refusal(p_office, p_by)
  end
$f$;
revoke all on function app.mcp_owner_refusal(uuid, text) from public, anon, authenticated, service_role;

create or replace function app.mcp_provider_set_credential(p_office uuid, p_provider uuid, p_token text, p_by text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
declare
  v_token text;
  v_ref uuid;
begin
  perform app.require_office(p_office);
  if app.mcp_owner_refusal(p_office, p_by) is not null then
    return jsonb_build_object('error', app.mcp_owner_refusal(p_office, p_by));
  end if;
  if not exists (select 1 from public.mcp_providers p
                  where p.provider_id = p_provider and p.office_id = p_office
                    and p.enabled and p.revoked_at is null) then
    -- Another office's server reads exactly like one that does not exist.
    return jsonb_build_object('error', 'no such server');
  end if;
  -- Whitespace, no-break space, zero-width characters and the byte-order mark, which a copied value can carry unseen.
  v_token := regexp_replace(coalesce(p_token, ''), '[\s ​-‏﻿]', '', 'g');
  if v_token = '' then
    return jsonb_build_object('error', 'the credential is empty', 'reason', 'empty');
  end if;
  if length(v_token) < 16 or length(v_token) > 4096 then
    -- Its length only: a refusal never repeats any of what was pasted.
    return jsonb_build_object('error', format('a server credential is 16 to 4096 characters; this is %s', length(v_token)),
                              'reason', 'wrong_length');
  end if;
  v_ref := app.store_secret(app.mcp_credential_name(p_provider), v_token,
                            'The bearer credential one office holds for one MCP server it registered (1186, #519)')::uuid;
  update public.mcp_providers
     set credential_ref = v_ref, auth_kind = 'bearer', updated_at = app.now_utc()
   where provider_id = p_provider and office_id = p_office;
  return jsonb_build_object('stored', true);
end
$f$;
revoke all on function app.mcp_provider_set_credential(uuid, uuid, text, text) from public, anon, authenticated, service_role;

/*
  The ONE reader of a server credential, for the worker, on the claimed job's authority: a provider of the job's own
  office, enabled, under the name that carries that provider. A credential_ref pointing at any other vault row, a job of
  another office, a disconnected server: null, which the caller treats as "no credential" and sends nothing.
*/
create or replace function app.mcp_provider_bearer(p_job uuid, p_provider uuid)
returns text
language sql
stable
security definer
set search_path to ''
as $f$
  select s.decrypted_secret
    from public.mcp_providers p
    join vault.decrypted_secrets s
      on s.id = p.credential_ref and s.name = app.mcp_credential_name(p.provider_id)
   where p.provider_id = p_provider
     and p_job is not null
     and p.office_id = app.job_office(p_job)
     and p.enabled and p.revoked_at is null
     and p.auth_kind = 'bearer'
$f$;
revoke all on function app.mcp_provider_bearer(uuid, uuid) from public, anon, authenticated, service_role;

-- ---- 2 again: the switch ----------------------------------------------------------------------------------------------

create or replace function app.mcp_tool_switch(p_office uuid, p_discovered uuid, p_on boolean, p_by text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
declare
  d record;
  v_offer jsonb;
  v_as text;
begin
  perform app.require_office(p_office);
  if app.mcp_owner_refusal(p_office, p_by) is not null then
    return jsonb_build_object('error', app.mcp_owner_refusal(p_office, p_by));
  end if;
  select t.discovered_id, t.external_name, t.reach, t.vanished_at, t.offered_as, t.input_schema,
         p.provider_id, p.enabled as provider_on, p.revoked_at
    into d
    from public.mcp_discovered_tools t
    join public.mcp_providers p on p.provider_id = t.provider_id and p.office_id = p_office
   where t.discovered_id = p_discovered;
  if not found then
    return jsonb_build_object('error', 'no such tool');
  end if;

  if not coalesce(p_on, false) then
    update public.mcp_discovered_tools
       set allowed_at = null, allowed_by = null, allowed_schema_sha256 = null
     where discovered_id = p_discovered;
    if d.offered_as is not null then
      update public.tool_permissions
         set enabled = false, disabled_reason = 'switched off for plans by the office''s owner (1186)'
       where tool = d.offered_as and enabled;
    end if;
    return jsonb_build_object('ok', true, 'on', false, 'tool', d.external_name, 'capability', d.offered_as);
  end if;

  if not d.provider_on or d.revoked_at is not null then
    return jsonb_build_object('error', 'that server is disconnected');
  end if;
  if d.vanished_at is not null then
    return jsonb_build_object('error', 'the server no longer offers that tool; ask it for its tools again first');
  end if;
  if d.reach = 'destructive' then
    -- Level 3 is never proposed by a plan (goal.ts), so switching it on would promise what cannot happen.
    return jsonb_build_object('error', 'a tool whose name says it removes something is never offered to a plan');
  end if;
  if d.offered_as is null then
    v_offer := app.offer_mcp_tool(p_office, p_discovered);
    if v_offer ? 'error' then
      return jsonb_build_object('error', v_offer ->> 'error');
    end if;
  end if;
  select offered_as into v_as from public.mcp_discovered_tools where discovered_id = p_discovered;
  if v_as is null or not exists (select 1 from public.tool_permissions where tool = v_as) then
    return jsonb_build_object('error', 'the tool could not be offered');
  end if;
  update public.mcp_discovered_tools
     set allowed_at = app.now_utc(), allowed_by = btrim(p_by),
         allowed_schema_sha256 = app.mcp_schema_sha256(input_schema)
   where discovered_id = p_discovered;
  /*
    The row is this provider's alone (0760). Level 3 stays off whatever happens here. And at least level 1: the boundary's
    "reading is not reaching" (app.authorize_effect's outside floor starts at level 1) is true of a read that stays in
    the office, and a call sends the office's arguments to another server whichever way its name reads (a name is all
    `reach` is judged from, 0440, and the server chose it). So an outside server's call is asked about as reaching
    outside the office, like every other delivery.
  */
  update public.tool_permissions
     set enabled = true, disabled_reason = null, level = greatest(level, 1)
   where tool = v_as and level < 3;
  return jsonb_build_object('ok', true, 'on', true, 'tool', d.external_name, 'capability', v_as,
                            'schema_sha256', app.mcp_schema_sha256(d.input_schema));
end
$f$;
revoke all on function app.mcp_tool_switch(uuid, uuid, boolean, text) from public, anon, authenticated, service_role;

-- ---- listing a server's tools again, on the owner's press -------------------------------------------------------------

create or replace function app.mcp_provider_refresh(p_office uuid, p_provider uuid, p_by text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
declare
  v_name text;
  v_job uuid;
begin
  perform app.require_office(p_office);
  if app.mcp_owner_refusal(p_office, p_by) is not null then
    return jsonb_build_object('error', app.mcp_owner_refusal(p_office, p_by));
  end if;
  select p.name into v_name from public.mcp_providers p
   where p.provider_id = p_provider and p.office_id = p_office and p.enabled and p.revoked_at is null;
  if v_name is null then
    return jsonb_build_object('error', 'no such server');
  end if;
  insert into public.jobs
    (correlation_id, project_id, idempotency_key, kind, requested_by, priority, pinned_config, announce, office_id)
  values (gen_random_uuid(), null, format('mcp-discover-%s-%s', v_name, gen_random_uuid()),
          'mcp.discover', 'connector:register', 150,
          jsonb_build_object('provider', v_name, 'provider_id', p_provider, 'asked_by', btrim(p_by)), true, p_office)
  returning job_id into v_job;
  return jsonb_build_object('ok', true, 'job', v_job,
    'note', 'asking it for its tools. Nothing is switched on by that: each tool stays off until you switch it on.');
end
$f$;
revoke all on function app.mcp_provider_refresh(uuid, uuid, text) from public, anon, authenticated, service_role;

-- ---- 5. where a call goes ---------------------------------------------------------------------------------------------

create or replace function app.own_mcp_endpoint()
returns text
language sql
stable
security definer
set search_path to ''
as $f$
  select 'https://' || (c.value #>> '{}') || '.supabase.co/functions/v1/mcp'
    from public.system_config c
   where c.key = 'db.project_ref' and coalesce(c.value #>> '{}', '') ~ '^[a-z0-9]{6,40}$'
$f$;
revoke all on function app.own_mcp_endpoint() from public, anon, authenticated, service_role;

/*
  A server is the office's OWN only when both hold: it is the deployment's own MCP endpoint, and the credential this
  office holds for it is the token of an enabled MCP client of THIS office. A token of another office's client would put
  this office's arguments in that office's call log, so it is outside. Compared by hash, inside the database; nothing is
  returned but the answer.
*/
create or replace function app.mcp_server_is_own(p_office uuid, p_provider uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $f$
  select coalesce((
    select true
      from public.mcp_providers p
      join vault.decrypted_secrets s
        on s.id = p.credential_ref and s.name = app.mcp_credential_name(p.provider_id)
      join public.mcp_clients c
        on c.token_sha256 = encode(pg_catalog.sha256(pg_catalog.convert_to(s.decrypted_secret, 'UTF8')), 'hex')
     where p.provider_id = p_provider
       and p_office is not null
       and p.office_id = p_office
       and p.enabled and p.revoked_at is null and p.auth_kind = 'bearer'
       and app.own_mcp_endpoint() is not null
       and rtrim(p.endpoint, '/') = app.own_mcp_endpoint()
       and c.office_id = p_office and c.enabled
     limit 1), false)
$f$;
revoke all on function app.mcp_server_is_own(uuid, uuid) from public, anon, authenticated, service_role;

-- The destination kind, spliced into the LIVE app.destination_audience (1167) before its closing `end if`, so every kind
-- it knows is untouched. It names a capability only to find the server, never a tool by name.
do $splice$
declare
  v text;
  v_anchor constant text := E'  end if;\n\n  return case when coalesce(v_inside, false) then ''office'' else ''outside'' end;';
  v_hits int;
begin
  v := pg_get_functiondef('app.destination_audience(uuid, jsonb)'::regprocedure);
  if position('v_kind = ''mcp''' in v) > 0 then
    return;
  end if;
  select count(*) into v_hits from regexp_matches(v, E'  end if;\n\n  return case when coalesce\\(v_inside, false\\)', 'g');
  if v_hits <> 1 then
    raise exception '1186: expected one closing end if in app.destination_audience, found %', v_hits;
  end if;
  v := replace(v, v_anchor,
    E'  elsif v_kind = ''mcp'' then\n'
    || E'    -- 1186 (#519): a tool of an MCP server this office registered; inside only when that server is the\n'
    || E'    -- deployment''s own endpoint and the office''s credential for it is its own client''s (app.mcp_server_is_own).\n'
    || E'    v_inside := coalesce(btrim(p_destination ->> ''capability''), '''') <> ''''\n'
    || E'      and exists (select 1\n'
    || E'                    from public.mcp_discovered_tools d\n'
    || E'                    join public.mcp_providers mp on mp.provider_id = d.provider_id and mp.office_id = p_office\n'
    || E'                   where d.offered_as = btrim(p_destination ->> ''capability'')\n'
    || E'                     and app.mcp_server_is_own(p_office, mp.provider_id));\n'
    || v_anchor);
  execute v;
end
$splice$;

-- ---- what the owner sees: each server, each tool, whether it is switched on and callable ------------------------------

create or replace function app.mcp_inventory(p_office uuid)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_catalog'
as $function$
begin
  perform app.require_office(p_office);
  return (
select coalesce(jsonb_agg(v order by name), '[]'::jsonb)
    from (
      select p.name,
             jsonb_build_object(
               'id', p.provider_id, 'name', p.name, 'display_name', p.display_name, 'endpoint', p.endpoint,
               'auth', p.auth_kind, 'enabled', p.enabled, 'revoked_at', p.revoked_at,
               'server', p.server_name, 'protocol', p.protocol_version,
               'last_probe_at', p.last_probe_at, 'last_probe_ok', p.last_probe_ok,
               'last_probe_detail', p.last_probe_detail,
               -- 1186: whether a credential is held (never what it is), and where a call to it goes.
               'has_credential', p.credential_ref is not null,
               'reads_as', case when app.mcp_server_is_own(p_office, p.provider_id) then 'office' else 'outside' end,
               'discovered', (select count(*) from public.mcp_discovered_tools d
                               where d.provider_id = p.provider_id and d.vanished_at is null),
               'vanished', (select count(*) from public.mcp_discovered_tools d
                             where d.provider_id = p.provider_id and d.vanished_at is not null),
               'offered', (select count(*) from public.mcp_discovered_tools d
                            where d.provider_id = p.provider_id and d.offered_as is not null),
               'usable', (select count(*) from public.tool_permissions t
                           where t.enabled
                             and t.tool in (select d.offered_as from public.mcp_discovered_tools d
                                             where d.provider_id = p.provider_id and d.offered_as is not null)),
               'tools', (select coalesce(jsonb_agg(jsonb_build_object(
                                  'id', d.discovered_id, 'name', d.external_name, 'reach', d.reach,
                                  'certainty', d.reach_certainty, 'why', d.why_that_reach,
                                  'offered_as', d.offered_as,
                                  'usable', exists (select 1 from public.tool_permissions t
                                                     where t.tool = d.offered_as and t.enabled),
                                  -- 1186: the owner's switch, and whether a plan may call it now.
                                  'switched_on', d.allowed_at is not null,
                                  'switched_on_at', d.allowed_at,
                                  'schema_changed', d.allowed_at is not null
                                                    and d.allowed_schema_sha256 is distinct from app.mcp_schema_sha256(d.input_schema),
                                  'callable', d.allowed_at is not null
                                              and d.vanished_at is null
                                              and d.allowed_schema_sha256 = app.mcp_schema_sha256(d.input_schema)
                                              and p.enabled and p.revoked_at is null
                                              and exists (select 1 from public.tool_permissions t
                                                           where t.tool = d.offered_as and t.enabled and t.level < 3),
                                  'gone', d.vanished_at is not null)
                                order by d.external_name), '[]'::jsonb)
                           from public.mcp_discovered_tools d
                          where d.provider_id = p.provider_id)) as v
        from public.mcp_providers p
       where p.office_id = p_office
    ) q
  );
end
$function$;

-- ---- the hq-api doors (operator-only at the gateway; the office is the verified session's, the person is `by`) ---------

create or replace function public.hq_mcp_provider_credential(p_office uuid, p_provider uuid, p_token text, p_by text)
returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $f$ select app.mcp_provider_set_credential(p_office, p_provider, p_token, p_by) $f$;
revoke all on function public.hq_mcp_provider_credential(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.hq_mcp_provider_credential(uuid, uuid, text, text) to service_role;

create or replace function public.hq_mcp_tool_switch(p_office uuid, p_discovered uuid, p_on boolean, p_by text)
returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $f$ select app.mcp_tool_switch(p_office, p_discovered, p_on, p_by) $f$;
revoke all on function public.hq_mcp_tool_switch(uuid, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.hq_mcp_tool_switch(uuid, uuid, boolean, text) to service_role;

create or replace function public.hq_mcp_provider_refresh(p_office uuid, p_provider uuid, p_by text)
returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $f$ select app.mcp_provider_refresh(p_office, p_provider, p_by) $f$;
revoke all on function public.hq_mcp_provider_refresh(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.hq_mcp_provider_refresh(uuid, uuid, text) to service_role;

-- ---- drive it (nothing here writes a row) ----------------------------------------------------------------------------

do $drive$
declare
  v_office uuid := (select o.office_id from public.offices o where o.state = 'active' order by o.created_at limit 1);
  v_uuid constant text := '00000000-0000-4000-8000-000000000000';
begin
  if app.credential_class('mcp.provider.' || v_uuid || '.bearer') is distinct from 'office_integration' then
    raise exception '1186: a server credential is not classed office_integration';
  end if;
  -- By shape: anything else under the prefix is a secret nobody classified.
  if app.credential_class('mcp.provider.' || v_uuid || '.bearer.x') is not null
     or app.credential_class('mcp.provider.not-a-uuid.bearer') is not null then
    raise exception '1186: the server credential class is wider than its shape';
  end if;
  -- 1175's classes are untouched.
  if app.credential_class('hq.api_token') is distinct from 'infra'
     or app.credential_class('google.refresh_token') is distinct from 'human_integration'
     or app.credential_class('slack.bot_token') is distinct from 'channel'
     or app.credential_class('nobody.classified_this') is not null then
    raise exception '1186: a class 1175 gave has changed';
  end if;
  -- The deployment's reader never serves one (it serves human_integration only, and refuses before reading).
  if position('human_integration' in pg_get_functiondef(
       'app.deployment_credential(uuid, text, text, uuid, boolean)'::regprocedure)) = 0 then
    raise exception '1186: app.deployment_credential no longer refuses every class but human_integration';
  end if;
  if app.mcp_provider_bearer(null, v_uuid::uuid) is not null then
    raise exception '1186: a credential is served with no job';
  end if;
  if v_office is not null then
    if app.destination_audience(v_office, '{"kind":"mcp"}'::jsonb) <> 'outside'
       or app.destination_audience(v_office, '{"kind":"mcp","capability":"no-such.tool_1186"}'::jsonb) <> 'outside' then
      raise exception '1186: an unprovable MCP destination is not outside';
    end if;
    -- The kinds 1167 knew still answer as they did.
    if app.destination_audience(v_office, '{"kind":"calendar","calendar":"primary","attendees":[]}'::jsonb) <> 'office'
       or app.destination_audience(v_office, '{"kind":"carrier-pigeon"}'::jsonb) <> 'outside' then
      raise exception '1186: a destination kind 1167 knew changed its answer';
    end if;
    if app.mcp_owner_refusal(v_office, '') is null or app.mcp_owner_refusal(v_office, 'nobody-the-office-knows-1186') is null then
      raise exception '1186: an unknown principal may switch an office''s MCP tools';
    end if;
  end if;
  if pg_get_functiondef('app.destination_audience(uuid, jsonb)'::regprocedure)
     ~ '(slack|gmail|notion|notebook|calendar|task\.board)\.(post|write|send|draft)' then
    raise exception '1186: app.destination_audience names a tool';
  end if;
  if app.mcp_schema_sha256('{"b":1,"a":2}'::jsonb) <> app.mcp_schema_sha256('{"a":2,"b":1}'::jsonb) then
    raise exception '1186: one schema has two hashes';
  end if;
end
$drive$;

commit;
