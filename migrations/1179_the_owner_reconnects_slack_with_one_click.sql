-- 1179 - the office owner reconnects Slack with Slack's own consent screen, and the signing secret has a box of its own.
--
-- Grant, 10 December 2026: the Reconnect Slack form kept answering "no bot token among those - neither of them" to values
-- he had checked in the page. The boxes were type="password", his password manager filled them when he pressed the
-- button, and the database received two values that were neither a token nor a secret. Pasting a bot token is the
-- fragile step, so it is replaced: "Add to Slack" sends the owner to Slack's authorise page for the same app, and the
-- callback (slack-oauth, which already exchanges codes for other offices' installs, ADR-0065) stores the new bot token.
--
--   app.slack_reconnect_begin(office, by)   the operator's office only, its own person only (app.office_authority_refusal),
--                                           and only once the app's Client ID is held. Mints the same single-use,
--                                           ten-minute, hashed state 0891 mints, in the same table, under the same
--                                           five-an-hour limit.
--   app.slack_reconnect_redeem(...)         the callback's half. The office is the STATE ROW's (the operator's), and the
--                                           workspace must be the one the deployment's app is registered in
--                                           (slack_app_credentials.team_id), and the app the same app: anything else is
--                                           refused, so one workspace still belongs to one office. Stores the token as
--                                           slack.bot_token, points the credentials row at it, re-enables it and says the
--                                           bot token is ok. The signing secret is not touched (Slack never sends it).
--   public.slack_link_redeem                now a dispatcher: a state minted for the operator's office goes to the
--                                           reconnect, every other state to 0891's app.slack_install_redeem, unchanged.
--   app.hq_set_slack_signing_secret(...)    the signing secret alone (32 hex characters), for the same owner, through the
--                                           same checks as the pair. A rotation is honoured at once by slack-events (1178).
--
-- Proof: scripts/isolated/slack-reconnect-1179.ts.

begin;

create function app.slack_reconnect_begin(p_office uuid, p_by text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
declare
  v_state text;
  v_expires timestamptz;
  v_client text;
begin
  perform app.require_office(p_office);
  if app.office_authority_refusal(p_office, p_by) is not null then
    return jsonb_build_object('ok', false, 'error', app.office_authority_refusal(p_office, p_by));
  end if;
  if p_office <> app.operator_office() then
    return jsonb_build_object('ok', false, 'error', 'not_operator',
      'message', 'This reconnects the deployment''s own Slack app. Connect your own workspace from the Slack section instead.');
  end if;
  if not exists (select 1 from public.slack_app_credentials c where c.office_id = p_office) then
    return jsonb_build_object('ok', false, 'error', 'no_app', 'message', 'There is no Slack app registered for this office.');
  end if;
  select nullif(btrim(c.value #>> '{}'), '') into v_client from public.system_config c where c.key = 'slack.client_id';
  if v_client is null then
    return jsonb_build_object('ok', false, 'error', 'not_enabled', 'message', 'The Slack app''s Client ID is not stored yet.');
  end if;
  if (select count(*) from public.channel_link_challenges c
       where c.office_id = p_office and c.channel = 'slack' and c.created_at > app.now_utc() - interval '1 hour') >= 5 then
    return jsonb_build_object('ok', false, 'error', 'too_many', 'message', 'Too many attempts in the last hour. Try again later.');
  end if;

  update public.channel_link_challenges c
     set revoked_at = app.now_utc()
   where c.office_id = p_office and c.channel = 'slack'
     and c.used_at is null and c.revoked_at is null and c.expires_at > app.now_utc();

  v_state := encode(extensions.gen_random_bytes(18), 'hex');
  v_expires := app.now_utc() + interval '10 minutes';
  insert into public.channel_link_challenges (office_id, channel, token_sha256, expires_at)
  values (p_office, 'slack', encode(sha256(convert_to(v_state, 'utf8')), 'hex'), v_expires);

  return jsonb_build_object('ok', true, 'state', v_state, 'client_id', v_client, 'expires_at', v_expires);
end
$f$;

create function app.slack_reconnect_redeem(
  p_state text, p_team_id text, p_team_name text, p_bot_user_id text, p_app_id text, p_user_id text, p_bot_token text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
declare
  v_row public.channel_link_challenges;
  v_cred public.slack_app_credentials;
  v_ref uuid;
begin
  if p_state is null or p_state !~ '^[0-9a-f]{36}$'
     or p_team_id is null or p_team_id !~ '^T[A-Z0-9]{8,}$'
     or p_user_id is null or p_user_id !~ '^[UW][A-Z0-9]{8,}$'
     or p_bot_user_id is null or p_bot_user_id !~ '^[UW][A-Z0-9]{8,}$'
     or p_bot_token is null or p_bot_token !~ '^xoxb-[A-Za-z0-9-]{10,}$' then
    return jsonb_build_object('ok', false, 'error', 'invalid');
  end if;

  select * into v_row from public.channel_link_challenges c
   where c.token_sha256 = encode(sha256(convert_to(p_state, 'utf8')), 'hex') and c.channel = 'slack' for update;
  if not found or v_row.used_at is not null or v_row.revoked_at is not null or v_row.expires_at <= app.now_utc()
     or v_row.office_id <> app.operator_office() then
    return jsonb_build_object('ok', false, 'error', 'invalid');
  end if;

  -- The workspace and the app the deployment is registered with, and no other: a reconnect never moves Slack elsewhere.
  select * into v_cred from public.slack_app_credentials c where c.office_id = v_row.office_id limit 1 for update;
  if not found or v_cred.team_id is distinct from p_team_id
     or (nullif(btrim(coalesce(p_app_id, '')), '') is not null and v_cred.slack_app_id is distinct from btrim(p_app_id)) then
    return jsonb_build_object('ok', false, 'error', 'other_workspace');
  end if;

  v_ref := app.store_secret('slack.bot_token', p_bot_token,
                            'Bot user OAuth token for the AI Team HQ app, from Slack''s consent screen (1179)')::uuid;

  update public.slack_app_credentials
     set bot_token_ref = v_ref,
         enabled = true,
         disabled_reason = null,
         revoked_at = null,
         installed_at = app.now_utc(),
         updated_at = app.now_utc()
   where slack_app_id = v_cred.slack_app_id;

  update public.slack_workspaces
     set bot_user_id = p_bot_user_id,
         team_name = coalesce(nullif(left(btrim(coalesce(p_team_name, '')), 120), ''), team_name),
         installed = true, uninstalled_at = null, revocation_reason = null, updated_at = app.now_utc()
   where team_id = p_team_id and office_id = v_row.office_id;

  update public.connection_health
     set state = 'ok', detail = 'reconnected through Slack''s consent screen', action = '', checked_at = app.now_utc()
   where office_id = any (app.office_scope(v_row.office_id)) and service = 'Slack' and credential = 'bot token';

  update public.channel_link_challenges c
     set used_at = app.now_utc(), used_by_actor = p_user_id
   where c.challenge_id = v_row.challenge_id;

  -- Names only: never the token, never an id of the vault.
  return jsonb_build_object('ok', true, 'team_name', left(btrim(coalesce(p_team_name, '')), 120), 'reconnected', true);
end
$f$;

-- The callback's door: the state's office decides which half answers. 0891's install half is called exactly as before.
create or replace function public.slack_link_redeem(
  p_state text, p_team_id text, p_team_name text, p_bot_user_id text, p_app_id text, p_user_id text, p_bot_token text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $f$
begin
  if p_state ~ '^[0-9a-f]{36}$' and exists (
       select 1 from public.channel_link_challenges c
        where c.token_sha256 = encode(sha256(convert_to(p_state, 'utf8')), 'hex')
          and c.channel = 'slack' and c.office_id = app.operator_office()) then
    return app.slack_reconnect_redeem(p_state, p_team_id, p_team_name, p_bot_user_id, p_app_id, p_user_id, p_bot_token);
  end if;
  return app.slack_install_redeem(p_state, p_team_id, p_team_name, p_bot_user_id, p_app_id, p_user_id, p_bot_token);
end
$f$;

create function public.slack_reconnect_begin(p_office uuid, p_by text) returns jsonb
language sql security definer set search_path to 'public', 'pg_catalog'
as $f$ select app.slack_reconnect_begin(p_office, p_by) $f$;

create function app.hq_set_slack_signing_secret(p_office uuid, p_signing_secret text, p_by text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
declare
  v_sig text;
  v_ref uuid;
begin
  perform app.require_office(p_office);
  if app.office_authority_refusal(p_office, p_by) is not null then
    return jsonb_build_object('error', app.office_authority_refusal(p_office, p_by));
  end if;
  if app.operator_refusal(p_office) is not null then
    return jsonb_build_object('error', app.operator_refusal(p_office));
  end if;
  -- Whitespace, no-break space, zero-width characters and the byte-order mark, which a copied value can carry unseen.
  v_sig := lower(regexp_replace(coalesce(p_signing_secret, ''), '[\s ​-‏﻿]', '', 'g'));
  if v_sig = '' then
    return jsonb_build_object('error', 'the signing secret is empty', 'reason', 'empty');
  end if;
  if v_sig ~* '^xox' then
    return jsonb_build_object('error', 'that is a Slack token, not the signing secret. The signing secret is under Basic Information, App Credentials.', 'reason', 'token_given');
  end if;
  if length(v_sig) <> 32 then
    return jsonb_build_object('error', format('the signing secret is 32 characters; this is %s', length(v_sig)), 'reason', 'wrong_length');
  end if;
  if v_sig !~ '^[0-9a-f]{32}$' then
    return jsonb_build_object('error', 'the signing secret is 32 characters of 0-9 and a-f; this has other characters', 'reason', 'not_hex');
  end if;
  if not exists (select 1 from public.slack_app_credentials c where c.office_id = any (app.office_scope(p_office))) then
    return jsonb_build_object('error', 'there is no Slack app registered for this office', 'reason', 'no_app');
  end if;

  v_ref := app.store_secret('slack.signing_secret', v_sig,
                            'Slack request signing secret, entered on the web front end (1179)')::uuid;
  update public.slack_app_credentials
     set signing_secret_ref = v_ref, updated_at = app.now_utc()
   where office_id = any (app.office_scope(p_office));
  return jsonb_build_object('stored', true);
end
$f$;

create function public.hq_set_slack_signing_secret(p_office uuid, p_signing_secret text, p_by text) returns jsonb
language sql security definer set search_path to 'public', 'pg_catalog'
as $f$ select app.hq_set_slack_signing_secret(p_office, p_signing_secret, p_by) $f$;

revoke all on function app.slack_reconnect_begin(uuid, text), app.slack_reconnect_redeem(text, text, text, text, text, text, text),
  app.hq_set_slack_signing_secret(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.slack_reconnect_begin(uuid, text), public.hq_set_slack_signing_secret(uuid, text, text),
  public.slack_link_redeem(text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.slack_reconnect_begin(uuid, text), public.hq_set_slack_signing_secret(uuid, text, text),
  public.slack_link_redeem(text, text, text, text, text, text, text) to service_role;

-- Drive it: garbage is refused by both halves, and nobody without a state gets anything.
do $drive$
begin
  if (public.slack_link_redeem('nope', 'T0', 'x', 'U0', null, 'U0', 'x') ->> 'ok')::boolean then
    raise exception '1179: the dispatcher accepted garbage';
  end if;
  if (app.slack_reconnect_redeem(repeat('a', 36), 'TAAAAAAAAA', 'x', 'UAAAAAAAAA', null, 'UAAAAAAAAA', 'xo' || 'xb-aaaaaaaaaaaa') ->> 'ok')::boolean then
    raise exception '1179: the reconnect accepted a state nobody minted';
  end if;
end
$drive$;

commit;
