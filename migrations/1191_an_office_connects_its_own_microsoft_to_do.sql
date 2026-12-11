-- 1191 - an office connects its own Microsoft To Do (ADR-0103)
--
-- Grant, 11 December 2026: "I want the application to integrate with Microsoft To Do. That's very important." 1190 gave
-- the task seam lists; this is the connection: the OAuth app the deployment registers once, each office's own consent,
-- the refresh token kept in the vault under a name that carries the office, and the reading Settings shows.
--
--   The APP (client id and secret) is the deployment's, registered once in Microsoft Entra by whoever runs it
--   (docs/ops/microsoft-todo-setup.md), stored by the operator from Settings: vault `microsoft.client_id` and
--   `microsoft.client_secret`, classed human_integration like Google's client secret.
--
--   The CONSENT is the office's: its own person presses Connect, Microsoft asks them, and the refresh token lands under
--   `microsoft.todo.<office uuid>.refresh_token`, classed office_integration (as 1186 did for an MCP server's credential).
--   It is never served by app.deployment_credential (human_integration only), only by app.microsoft_todo_credentials,
--   which answers for the CLAIMED tasks.sync job's own office and nothing else. Never returned to a browser.
--
--   The handshake is PKCE + a one-time state, minted by app.hq_microsoft_connect_start for a verified person of the
--   office, consumed once by the microsoft-oauth callback (supabase/functions/microsoft-oauth), within ten minutes.
--   Storing the token needs that same state, just consumed and not yet used to store, so a callback is the only door.
--
--   The DUTY is the existing tasks.sync (0519): connecting enables the office's own (making it when the office has none)
--   and makes it due now; the handler runs every provider the office has connected. Connecting is also the standing yes
--   for create and update on the office's own To Do (task.board.write, scope `microsoft:todo#<office>`), and the
--   destination is the office's own (app.destination_audience is taught the board). Delete is never standing.
--
--   Two existing writers are spliced so two providers can be connected at once: a Vikunja connect revoked EVERY
--   task.board.write standing yes and a Vikunja disconnect switched the whole duty off. Each now touches its own.
--
-- Idempotent. Rollback (not part of the migration): redeploy the previous worker and hq-api, then drop the functions and
-- the two tables; the splices are inert without a Microsoft connection.

begin;

-- ---- names and classes ------------------------------------------------------------------------------------------------

create or replace function app.microsoft_todo_vault_name(p_office uuid)
returns text
language sql
immutable
set search_path to ''
as $f$ select case when p_office is null then null else 'microsoft.todo.' || p_office::text || '.refresh_token' end $f$;
revoke all on function app.microsoft_todo_vault_name(uuid) from public, anon, authenticated, service_role;

do $splice$
declare
  v text;
  v_hits int;
begin
  v := pg_get_functiondef('app.credential_class(text)'::regprocedure);
  if position('microsoft' in v) > 0 then
    return;
  end if;
  select count(*) into v_hits from regexp_matches(v, '\n    else null\n', 'g');
  if v_hits <> 1 then
    raise exception '1191: expected one "else null" in app.credential_class, found %', v_hits;
  end if;
  v := replace(v, E'\n    else null\n',
    E'\n    -- The deployment''s Microsoft app, registered once (1191, ADR-0103): like Google''s client secret.\n'
    || E'    when p_name in (''microsoft.client_id'', ''microsoft.client_secret'') then ''human_integration''\n'
    || E'    -- One office''s own Microsoft To Do consent (1191): served only by app.microsoft_todo_credentials, to that office''s job.\n'
    || E'    when p_name ~ ''^microsoft\\.todo\\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.refresh_token$''\n'
    || E'      then ''office_integration''\n'
    || E'    else null\n');
  execute v;
  if app.credential_class('microsoft.client_secret') is distinct from 'human_integration'
     or app.credential_class('microsoft.todo.' || gen_random_uuid()::text || '.refresh_token') is distinct from 'office_integration'
     or app.credential_class('microsoft.todo.not-an-office.refresh_token') is not null then
    raise exception '1191: the Microsoft credential classes did not land as written';
  end if;
end
$splice$;

insert into public.system_config (key, value, description)
values ('microsoft.redirect_uri',
        to_jsonb('https://baujwlzcziasnfhhkchg.supabase.co/functions/v1/microsoft-oauth/callback'::text),
        'Where Microsoft sends a person back after the To Do consent (1191). Must be the Redirect URI (Web) of the app '
        'registration in Microsoft Entra, to the character.')
on conflict (key) do nothing;

-- ---- the tables ---------------------------------------------------------------------------------------------------------

create table if not exists public.microsoft_todo_connections (
  office_id       uuid primary key references public.offices(office_id),
  account         text not null default '',
  connected_by    text not null,
  connected_at    timestamptz not null default app.now_utc(),
  disconnected_at timestamptz,
  last_round_at   timestamptz,
  last_ok_at      timestamptz,
  last_state      text,
  last_kind       text,
  last_detail     text,
  constraint microsoft_todo_state_known check (last_state is null or last_state in ('ok', 'down')),
  constraint microsoft_todo_kind_known check (last_kind is null or last_kind in ('unreachable', 'refused', 'failed'))
);
drop trigger if exists a1_office_write_once on public.microsoft_todo_connections;
create trigger a1_office_write_once before update of office_id on public.microsoft_todo_connections
  for each row execute function app.office_id_is_write_once();
alter table public.microsoft_todo_connections enable row level security;
revoke all on table public.microsoft_todo_connections from anon, authenticated;
comment on table public.microsoft_todo_connections is
  'An office''s own Microsoft To Do connection and the last sync round''s reading (1191, ADR-0103). The credential is '
  'in the vault under app.microsoft_todo_vault_name(office), never here.';

create table if not exists public.microsoft_oauth_states (
  state_hash text primary key,
  office_id  uuid not null references public.offices(office_id),
  started_by text not null check (btrim(started_by) <> ''),
  verifier   text not null,
  created_at timestamptz not null default app.now_utc(),
  expires_at timestamptz not null,
  used_at    timestamptz,
  stored_at  timestamptz
);
create index if not exists microsoft_oauth_states_office_idx on public.microsoft_oauth_states (office_id);
drop trigger if exists a1_office_write_once on public.microsoft_oauth_states;
create trigger a1_office_write_once before update of office_id on public.microsoft_oauth_states
  for each row execute function app.office_id_is_write_once();
alter table public.microsoft_oauth_states enable row level security;
revoke all on table public.microsoft_oauth_states from anon, authenticated;
comment on table public.microsoft_oauth_states is
  'One-time states (with their PKCE verifier) for the Microsoft To Do connect flow (1191). Minted for a verified person '
  'of the office, consumed once by the callback within ten minutes. Only the SHA-256 of the state is stored.';

-- ---- who may connect, and who may register the app --------------------------------------------------------------------

create or replace function app.todo_owner_refusal(p_office uuid, p_by text)
returns text
language sql
stable
security definer
set search_path to ''
as $f$
  select case
    when p_office is not null and app.principal_kind(p_by) = 'harness' and p_office = app.test_office() then null
    when app.principal_kind(p_by) is distinct from 'person' then 'Only a person connects their own To Do.'
    else app.office_authority_refusal(p_office, p_by)
  end
$f$;
revoke all on function app.todo_owner_refusal(uuid, text) from public, anon, authenticated, service_role;

create or replace function app.hq_set_microsoft_app(p_office uuid, p_client_id text, p_client_secret text, p_by text default null)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
declare
  v_id  text := lower(regexp_replace(coalesce(p_client_id, ''), '[\s ​-‏﻿]', '', 'g'));
  v_sec text := regexp_replace(coalesce(p_client_secret, ''), '[\s ​-‏﻿]', '', 'g');
  v_guid text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  perform app.require_office(p_office);
  if app.operator_refusal(p_office) is not null then
    return jsonb_build_object('error', app.operator_refusal(p_office));
  end if;
  if btrim(coalesce(p_by, '')) <> '' and app.principal_kind(p_by) <> 'person' then
    return jsonb_build_object('error', 'only a person registers the Microsoft app');
  end if;
  if v_id = '' or v_sec = '' then
    return jsonb_build_object('error',
      'Microsoft needs both: the Application (client) ID and a client secret''s Value, from the app registration in Microsoft Entra.');
  end if;
  -- Refusals name the CLASS of the mistake and never repeat what was pasted.
  if v_id !~ v_guid then
    return jsonb_build_object('error',
      'that is not an Application (client) ID - it looks like 8-4-4-4-12 letters and digits, on the app''s Overview page');
  end if;
  if lower(v_sec) ~ v_guid then
    return jsonb_build_object('error',
      'that is the secret''s ID, not its Value - copy the Value column under Certificates & secrets (it is shown once)');
  end if;
  if length(v_sec) < 20 or length(v_sec) > 512 then
    return jsonb_build_object('error',
      format('a client secret''s Value is 20 to 512 characters; this is %s', length(v_sec)));
  end if;
  perform app.store_secret('microsoft.client_id', v_id,
    'The Microsoft Entra app (client) id for To Do (1191). Public in every sign-in URL, kept beside its secret.');
  perform app.store_secret('microsoft.client_secret', v_sec,
    'The Microsoft Entra client secret for To Do (1191). Read only by the microsoft-oauth callback and the sync.');
  return jsonb_build_object('ok', true,
    'note', 'the Microsoft app is registered - each person can now connect their own To Do from Settings');
end
$f$;
revoke all on function app.hq_set_microsoft_app(uuid, text, text, text) from public, anon, authenticated, service_role;
create or replace function public.hq_set_microsoft_app(p_office uuid, p_client_id text, p_client_secret text, p_by text default null)
returns jsonb language sql security definer set search_path to ''
as $f$ select app.hq_set_microsoft_app(p_office, p_client_id, p_client_secret, p_by) $f$;
revoke all on function public.hq_set_microsoft_app(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.hq_set_microsoft_app(uuid, text, text, text) to service_role;

-- ---- what Settings reads ----------------------------------------------------------------------------------------------

create or replace function app.hq_microsoft_todo(p_office uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $f$
declare
  c public.microsoft_todo_connections%rowtype;
  v_live boolean;
begin
  perform app.require_office(p_office);
  select * into c from public.microsoft_todo_connections where office_id = p_office;
  v_live := found and c.disconnected_at is null
            and exists (select 1 from vault.secrets where name = app.microsoft_todo_vault_name(p_office));
  return jsonb_build_object(
    -- Whether the deployment's app is registered: until it is, no Connect can work and the card says what to do.
    'app_ready', exists (select 1 from vault.secrets where name = 'microsoft.client_id')
             and exists (select 1 from vault.secrets where name = 'microsoft.client_secret'),
    'may_register', app.operator_refusal(p_office) is null,
    'redirect_uri', coalesce((select value #>> '{}' from public.system_config where key = 'microsoft.redirect_uri'), ''),
    'connected', coalesce(v_live, false),
    'account', case when v_live then nullif(c.account, '') end,
    'connected_at', case when v_live then c.connected_at end,
    'last_round_at', case when v_live then c.last_round_at end,
    'last_ok_at', case when v_live then c.last_ok_at end,
    'health', case when v_live and c.last_state is not null then jsonb_build_object(
                'state', c.last_state, 'kind', c.last_kind, 'detail', c.last_detail,
                'checked_at', c.last_round_at, 'last_ok_at', c.last_ok_at) end,
    'lists', (select count(*)::int from public.task_list_links l
               where l.office_id = p_office and l.provider = 'microsoft' and l.gone_at is null),
    'project_lists', (select count(*)::int from public.task_list_links l
                       where l.office_id = p_office and l.provider = 'microsoft' and l.gone_at is null
                         and l.project_id is not null),
    'linked', (select count(*)::int from public.task_links l
                 join public.tasks t on t.task_id = l.task_id and t.office_id = p_office
                where l.provider = 'microsoft'));
end
$f$;
revoke all on function app.hq_microsoft_todo(uuid) from public, anon, authenticated, service_role;
create or replace function public.hq_microsoft_todo(p_office uuid)
returns jsonb language sql stable security definer set search_path to ''
as $f$ select app.hq_microsoft_todo(p_office) $f$;
revoke all on function public.hq_microsoft_todo(uuid) from public, anon, authenticated;
grant execute on function public.hq_microsoft_todo(uuid) to service_role;

-- ---- connecting: start (PKCE + state), consume, store ------------------------------------------------------------------

create or replace function app.url_part(p text)
returns text
language sql
immutable
set search_path to ''
as $f$
  -- Percent-encoding for the few characters a redirect URI and a scope list carry. Everything else here is already safe.
  select replace(replace(replace(replace(replace(coalesce(p, ''), '%', '%25'), ' ', '%20'), ':', '%3A'), '/', '%2F'), '?', '%3F')
$f$;
revoke all on function app.url_part(text) from public, anon, authenticated, service_role;

create or replace function app.hq_microsoft_connect_start(p_office uuid, p_by text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog', 'extensions'
as $f$
declare
  v_client   text;
  v_redirect text;
  v_state    text;
  v_verifier text;
  v_challenge text;
begin
  perform app.require_office(p_office);
  if app.todo_owner_refusal(p_office, p_by) is not null then
    return jsonb_build_object('error', app.todo_owner_refusal(p_office, p_by));
  end if;
  select decrypted_secret into v_client from vault.decrypted_secrets where name = 'microsoft.client_id';
  if coalesce(v_client, '') = '' or not exists (select 1 from vault.secrets where name = 'microsoft.client_secret') then
    return jsonb_build_object('error',
      'The Microsoft app is not registered yet. Whoever runs this Team HQ enters its client ID and secret in Settings first.');
  end if;
  v_redirect := coalesce((select value #>> '{}' from public.system_config where key = 'microsoft.redirect_uri'), '');
  if v_redirect !~ '^https://' then
    return jsonb_build_object('error', 'there is no address for Microsoft to send you back to');
  end if;
  delete from public.microsoft_oauth_states where created_at < app.now_utc() - interval '1 day';
  v_state := encode(extensions.gen_random_bytes(24), 'hex');
  -- RFC 7636: a verifier of 43 characters from the unreserved set, and its S256 challenge, both base64url without padding.
  v_verifier := translate(encode(extensions.gen_random_bytes(32), 'base64'), E'+/=\n', '-_');
  v_challenge := translate(encode(extensions.digest(v_verifier, 'sha256'), 'base64'), E'+/=\n', '-_');
  insert into public.microsoft_oauth_states (state_hash, office_id, started_by, verifier, expires_at)
  values (encode(extensions.digest(v_state, 'sha256'), 'hex'), p_office, btrim(p_by), v_verifier,
          app.now_utc() + interval '10 minutes');
  return jsonb_build_object(
    'url', 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'
           || '?client_id=' || v_client
           || '&response_type=code'
           || '&response_mode=query'
           || '&redirect_uri=' || app.url_part(v_redirect)
           || '&scope=' || app.url_part('offline_access Tasks.ReadWrite User.Read')
           || '&state=' || v_state
           || '&code_challenge=' || v_challenge
           || '&code_challenge_method=S256'
           || '&prompt=select_account',
    'expires_in_seconds', 600);
end
$f$;
revoke all on function app.hq_microsoft_connect_start(uuid, text) from public, anon, authenticated, service_role;
create or replace function public.hq_microsoft_connect_start(p_office uuid, p_by text)
returns jsonb language sql security definer set search_path to ''
as $f$ select app.hq_microsoft_connect_start(p_office, p_by) $f$;
revoke all on function public.hq_microsoft_connect_start(uuid, text) from public, anon, authenticated;
grant execute on function public.hq_microsoft_connect_start(uuid, text) to service_role;

/*
  The callback's first question: is this a state this office minted, unused and in time? Marked used in the same
  statement that checks it, so a replayed callback is refused. Answers what the token exchange needs, to the service role
  alone (the callback), or null: an unknown, expired or used state are indistinguishable.
*/
create or replace function public.microsoft_oauth_consume(p_state text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog', 'extensions'
as $f$
declare
  s record;
begin
  update public.microsoft_oauth_states m set used_at = app.now_utc()
   where m.state_hash = encode(extensions.digest(coalesce(p_state, ''), 'sha256'), 'hex')
     and m.used_at is null and m.expires_at > app.now_utc()
  returning m.office_id, m.verifier into s;
  if s.office_id is null then
    return null;
  end if;
  return jsonb_build_object(
    'office', s.office_id,
    'verifier', s.verifier,
    'client_id', (select decrypted_secret from vault.decrypted_secrets where name = 'microsoft.client_id'),
    'client_secret', (select decrypted_secret from vault.decrypted_secrets where name = 'microsoft.client_secret'),
    'redirect_uri', coalesce((select value #>> '{}' from public.system_config where key = 'microsoft.redirect_uri'), ''));
end
$f$;
revoke all on function public.microsoft_oauth_consume(text) from public, anon, authenticated;
grant execute on function public.microsoft_oauth_consume(text) to service_role;

create or replace function app.todo_duty_due_now(p_office uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $f$
begin
  -- The office's own tasks.sync duty, switched on and due now; made when the office has none (only the deployment's
  -- office got one from 0519).
  if exists (select 1 from public.responsibilities where office_id = p_office and job_kind = 'tasks.sync') then
    update public.responsibilities set enabled = true, last_run_at = null, updated_at = app.now_utc()
     where office_id = p_office and job_kind = 'tasks.sync';
  else
    insert into public.responsibilities
      (office_id, slug, description, job_kind, period_minutes, enabled, created_by, staff_id)
    values
      (p_office, 'task-sync',
       'Keep this office''s tasks in step with the task apps it connected: Microsoft To Do, Vikunja (1191).',
       'tasks.sync', 15, true, 'migration',
       (select staff_id from public.staff where slug = 'chief-of-staff' order by created_at limit 1))
    on conflict (office_id, slug) do update set enabled = true, last_run_at = null;
  end if;
end
$f$;
revoke all on function app.todo_duty_due_now(uuid) from public, anon, authenticated, service_role;

create or replace function public.microsoft_todo_store(p_state text, p_refresh_token text, p_account text default '')
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog', 'extensions'
as $f$
declare
  s record;
  v_tok text := regexp_replace(coalesce(p_refresh_token, ''), '\s', '', 'g');
  v_auth jsonb;
begin
  -- Only for the state the callback just consumed, once: the callback is the only door to storing a consent.
  update public.microsoft_oauth_states m set stored_at = app.now_utc()
   where m.state_hash = encode(extensions.digest(coalesce(p_state, ''), 'sha256'), 'hex')
     and m.used_at is not null and m.used_at > app.now_utc() - interval '10 minutes' and m.stored_at is null
  returning m.office_id, m.started_by into s;
  if s.office_id is null then
    return jsonb_build_object('error', 'this connection was not started from Settings');
  end if;
  if v_tok = '' then
    return jsonb_build_object('error', 'Microsoft returned no refresh token');
  end if;
  perform app.store_secret(app.microsoft_todo_vault_name(s.office_id), v_tok,
    format('Microsoft To Do refresh token for one office, granted %s (1191).', app.now_utc()));
  insert into public.microsoft_todo_connections as c (office_id, account, connected_by, connected_at)
  values (s.office_id, left(coalesce(p_account, ''), 200), s.started_by, app.now_utc())
  on conflict (office_id) do update
     set account = excluded.account, connected_by = excluded.connected_by, connected_at = excluded.connected_at,
         disconnected_at = null, last_state = null, last_kind = null, last_detail = null;
  perform app.todo_duty_due_now(s.office_id);
  -- Connecting is the yes to create and update on this office's own To Do. Delete is never standing.
  v_auth := app.record_destination_authority(s.office_id, 'task.board.write', null,
    'microsoft:todo#' || s.office_id::text, s.started_by, null, 'your Microsoft To Do', true);
  return jsonb_build_object('stored', true, 'authorised', coalesce((v_auth ->> 'ok')::boolean, false));
end
$f$;
revoke all on function public.microsoft_todo_store(text, text, text) from public, anon, authenticated;
grant execute on function public.microsoft_todo_store(text, text, text) to service_role;

-- ---- disconnecting, and syncing now ------------------------------------------------------------------------------------

create or replace function app.hq_forget_microsoft(p_office uuid, p_by text default null)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
declare
  v_kept  int;
  v_lists int;
  v_forget jsonb;
begin
  perform app.require_office(p_office);
  if app.todo_owner_refusal(p_office, p_by) is not null then
    return jsonb_build_object('error', app.todo_owner_refusal(p_office, p_by));
  end if;
  select count(*)::int into v_kept from public.tasks
   where office_id = p_office and not coalesce(is_fixture, false)
     and (assigned_to_human or list_link_id is not null);
  -- The Vault is a TABLE for removal. There is no delete_secret.
  delete from vault.secrets where name = app.microsoft_todo_vault_name(p_office);
  update public.microsoft_todo_connections set disconnected_at = app.now_utc() where office_id = p_office;
  v_forget := app.task_provider_forget(p_office, 'microsoft');
  -- Tasks grouped under an imported To Do list stay, on the person's own list; the lists are forgotten here only.
  update public.tasks t set list_link_id = null
   where t.office_id = p_office
     and t.list_link_id in (select l.list_link_id from public.task_list_links l
                             where l.office_id = p_office and l.provider = 'microsoft');
  delete from public.task_list_links where office_id = p_office and provider = 'microsoft';
  get diagnostics v_lists = row_count;
  update public.standing_authorizations
     set revoked_at = app.now_utc(), revoked_reason = 'Microsoft To Do was disconnected'
   where office_id = p_office and tool = 'task.board.write' and revoked_at is null
     and scope_ref = 'microsoft:todo#' || p_office::text;
  -- The duty stays on while Vikunja is still kept in step for this office.
  if not (coalesce((app.vikunja_settings() ->> 'configured')::boolean, false) and app.office_sees_the_deployment(p_office)) then
    update public.responsibilities set enabled = false where office_id = p_office and job_kind = 'tasks.sync';
  end if;
  return jsonb_build_object('ok', true, 'tasks_kept', v_kept, 'lists_forgotten', v_lists,
    'links_removed', coalesce((v_forget ->> 'links_removed')::int, 0),
    'note', 'every task is still here - To Do was a copy, never the list. Nothing was deleted in To Do.');
end
$f$;
revoke all on function app.hq_forget_microsoft(uuid, text) from public, anon, authenticated, service_role;
create or replace function public.hq_forget_microsoft(p_office uuid, p_by text default null)
returns jsonb language sql security definer set search_path to ''
as $f$ select app.hq_forget_microsoft(p_office, p_by) $f$;
revoke all on function public.hq_forget_microsoft(uuid, text) from public, anon, authenticated;
grant execute on function public.hq_forget_microsoft(uuid, text) to service_role;

create or replace function app.hq_tasks_sync_now(p_office uuid, p_by text default null)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
declare v_n int;
begin
  perform app.require_office(p_office);
  if app.todo_owner_refusal(p_office, p_by) is not null then
    return jsonb_build_object('error', app.todo_owner_refusal(p_office, p_by));
  end if;
  update public.responsibilities set last_run_at = null
   where office_id = p_office and job_kind = 'tasks.sync' and enabled;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    return jsonb_build_object('error', 'no task app is connected, so there is nothing to sync');
  end if;
  return jsonb_build_object('ok', true, 'note', 'the team will sync within a minute or two');
end
$f$;
revoke all on function app.hq_tasks_sync_now(uuid, text) from public, anon, authenticated, service_role;
create or replace function public.hq_tasks_sync_now(p_office uuid, p_by text default null)
returns jsonb language sql security definer set search_path to ''
as $f$ select app.hq_tasks_sync_now(p_office, p_by) $f$;
revoke all on function public.hq_tasks_sync_now(uuid, text) from public, anon, authenticated;
grant execute on function public.hq_tasks_sync_now(uuid, text) to service_role;

-- ---- what the worker reads, on the claimed job's authority -------------------------------------------------------------

create or replace function app.microsoft_todo_credentials(p_job uuid)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $f$
  select jsonb_build_object(
           'client_id', (select decrypted_secret from vault.decrypted_secrets where name = 'microsoft.client_id'),
           'client_secret', (select decrypted_secret from vault.decrypted_secrets where name = 'microsoft.client_secret'),
           'refresh_token', s.decrypted_secret)
    from public.jobs j
    join public.microsoft_todo_connections c on c.office_id = j.office_id and c.disconnected_at is null
    join vault.decrypted_secrets s on s.name = app.microsoft_todo_vault_name(j.office_id)
   where j.job_id = p_job and j.kind = 'tasks.sync'
     and exists (select 1 from vault.secrets where name = 'microsoft.client_secret')
$f$;
revoke all on function app.microsoft_todo_credentials(uuid) from public, anon, authenticated, service_role;

create or replace function app.microsoft_todo_rotated(p_job uuid, p_refresh_token text)
returns boolean
language plpgsql
security definer
set search_path to ''
as $f$
declare v_office uuid;
begin
  select j.office_id into v_office
    from public.jobs j
    join public.microsoft_todo_connections c on c.office_id = j.office_id and c.disconnected_at is null
   where j.job_id = p_job and j.kind = 'tasks.sync';
  if v_office is null or coalesce(btrim(p_refresh_token), '') = '' then
    return false;
  end if;
  perform app.store_secret(app.microsoft_todo_vault_name(v_office), btrim(p_refresh_token),
    format('Microsoft To Do refresh token for one office, rotated %s (1191).', app.now_utc()));
  return true;
end
$f$;
revoke all on function app.microsoft_todo_rotated(uuid, text) from public, anon, authenticated, service_role;

create or replace function app.microsoft_todo_record(p_office uuid, p_ok boolean, p_kind text, p_detail text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
begin
  perform app.require_office(p_office);
  update public.microsoft_todo_connections
     set last_round_at = app.now_utc(),
         last_ok_at = case when p_ok then app.now_utc() else last_ok_at end,
         last_state = case when p_ok then 'ok' else 'down' end,
         last_kind = case when p_ok then null when p_kind in ('unreachable', 'refused', 'failed') then p_kind else 'failed' end,
         last_detail = case when p_ok then null else left(coalesce(p_detail, ''), 300) end
   where office_id = p_office and disconnected_at is null;
  return jsonb_build_object('ok', true);
end
$f$;
revoke all on function app.microsoft_todo_record(uuid, boolean, text, text) from public, anon, authenticated, service_role;

-- ---- the destination is the office's own; two providers live side by side ---------------------------------------------

do $splice$
declare
  v text;
  v_anchor text := E'         where b.key = ''vikunja.base_url'');\n';
begin
  v := pg_get_functiondef('app.destination_audience(uuid,jsonb)'::regprocedure);
  if position('microsoft:todo#' in v) > 0 then
    return;
  end if;
  if position(v_anchor in v) = 0 then
    raise exception '1191: the task_board anchor in app.destination_audience is not where it was';
  end if;
  v := replace(v, v_anchor, v_anchor
    || E'    -- 1191: the office''s own Microsoft To Do, while that office is connected to it, is the office''s own.\n'
    || E'    v_inside := coalesce(v_inside, false)\n'
    || E'      or (p_destination ->> ''board'' = ''microsoft:todo#'' || p_office::text\n'
    || E'          and exists (select 1 from public.microsoft_todo_connections c\n'
    || E'                       where c.office_id = p_office and c.disconnected_at is null));\n');
  execute v;
end
$splice$;

do $splice$
declare
  v text;
  v_anchor text := E'and scope_ref is distinct from p_scope';
begin
  -- An exclusive yes for a task board replaces the earlier board of the SAME provider, not every provider's.
  v := pg_get_functiondef('app.record_destination_authority(uuid,text,uuid,text,text,uuid,text,boolean)'::regprocedure);
  if position('split_part(scope_ref' in v) > 0 then
    return;
  end if;
  if (select count(*) from regexp_matches(v, 'and scope_ref is distinct from p_scope', 'g')) <> 1 then
    raise exception '1191: the exclusive revocation in app.record_destination_authority is not where it was';
  end if;
  v := replace(v, v_anchor, v_anchor
    || E'\n       and (p_tool <> ''task.board.write'' or split_part(scope_ref, '':'', 1) = split_part(p_scope, '':'', 1))');
  execute v;
end
$splice$;

do $splice$
declare
  v text;
  v_duty text := E'update public.responsibilities set enabled = false where office_id = any (app.office_scope(p_office)) and job_kind = ''tasks.sync'';';
  v_auth text := E'where office_id = p_office and tool = ''task.board.write'' and revoked_at is null;';
begin
  v := pg_get_functiondef('app.hq_forget_vikunja(uuid)'::regprocedure);
  if position('microsoft_todo_connections' in v) > 0 then
    return;
  end if;
  if position(v_duty in v) = 0 or position(v_auth in v) = 0 then
    raise exception '1191: app.hq_forget_vikunja is not the function 0742 wrote';
  end if;
  v := replace(v, v_duty,
    E'update public.responsibilities set enabled = false where office_id = any (app.office_scope(p_office)) and job_kind = ''tasks.sync''\n'
    || E'     -- 1191: the duty also keeps Microsoft To Do in step for an office connected to it.\n'
    || E'     and not exists (select 1 from public.microsoft_todo_connections c\n'
    || E'                      where c.office_id = responsibilities.office_id and c.disconnected_at is null);');
  v := replace(v, v_auth,
    E'where office_id = p_office and tool = ''task.board.write'' and revoked_at is null and scope_ref like ''vikunja:%'';');
  execute v;
end
$splice$;

-- ---- drive it, rolled back --------------------------------------------------------------------------------------------

do $drive$
declare
  v_office uuid := app.test_office();
  v jsonb;
begin
  if v_office is null then
    raise notice '1191 drive: no test office on this database, skipped';
    return;
  end if;
  begin
    v := app.hq_microsoft_todo(v_office);
    if (v ->> 'connected')::boolean is not false then
      raise exception '1191: an office never connected reads as connected: %', v;
    end if;
    if public.microsoft_oauth_consume('not-a-state') is not null then
      raise exception '1191: an unknown state was consumed';
    end if;
    if (public.microsoft_todo_store('not-a-state', 'x', '') ->> 'error') is null then
      raise exception '1191: a consent was stored without a consumed state';
    end if;
    if app.microsoft_todo_credentials(gen_random_uuid()) is not null then
      raise exception '1191: credentials were served for a job that does not exist';
    end if;
    if app.destination_audience(v_office, jsonb_build_object('kind', 'task_board', 'board', 'microsoft:todo#' || v_office::text)) <> 'outside' then
      raise exception '1191: a To Do the office is not connected to was judged its own';
    end if;
    raise exception '1191-drive-held';
  exception when others then
    if sqlerrm <> '1191-drive-held' then raise; end if;
  end;
  raise notice '1191 drive: not connected, unknown state refused, no store without a state, no credential without a job';
end
$drive$;

commit;
