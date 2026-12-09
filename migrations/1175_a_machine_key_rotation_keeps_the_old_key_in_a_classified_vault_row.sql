-- 1175 - a machine key rotation keeps the old key, for its grace window, in a vault row that has a credential class (#512).
--
-- `npm run machine-key:rotate` (src/ops/machine-key-rotation.ts) stores the new key as `hq.api_token`, and for the grace
-- window also `hq.api_token.previous` (the key before it) and `hq.api_token.previous_until` (when that window ends).
-- `--finish` deletes the two after the window. `npm run check:system-secrets` (0648) refuses any vault secret with no
-- credential class, which is right: a secret nobody classified is one nobody decided how to read. Both belong where
-- `hq.api_token` is, with the deployment's own operator secrets (`infra`): read by the rotation only, never by an agent.
--
-- The function is replaced whole (0864's live definition, with exactly those two names added, by name and not by pattern,
-- so `hq.api_token.anything_else` stays unclassified); its signature is unchanged, so this creates no second overload.

begin;

create or replace function app.credential_class(p_name text)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select case
    when p_name in ('google.client_secret', 'google.refresh_token', 'google.revoking_refresh_token',
                    'notion.integration_token', 'vikunja.api_token', 'github.read_token', 'github.token',
                    'notebook.master_token_json', 'notebook.reader_secret', 'notebook.storage_state',
                    'telegram.user_session', 'telegram.api_id', 'telegram.api_hash')
      then 'human_integration'
    -- Posting through the deployment's own bots and Slack app. Reached through app.resolve_secret(ref) by the
    -- channel adapters, behind delivery containment (claim_delivery / may_act_outside), not through this reader.
    -- A Google credential held by an office other than the deployment's own (0800): the name carries the office.
    when p_name ~ '^google\.(refresh_token|revoking_refresh_token)\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then 'human_integration'
    when p_name in ('slack.bot_token', 'slack.client_secret', 'slack.config_refresh_token',
                    'slack.config_token', 'slack.signing_secret', 'telegram.webhook_secret')
      or p_name ~ '^telegram\..+\.bot_token$'
      then 'channel'
    -- The machine key, and during a rotation's grace window the key before it and when that window ends (1175, #512).
    when p_name in ('hq.api_token', 'hq.api_token.previous', 'hq.api_token.previous_until',
                    'openrouter.api_key', 'voice.api_key', 'worker.kick_secret',
                    'github.dispatch_token', 'p4.second_person.password', 'p4.second_person.pin')
      or p_name like 'supabase.%' or p_name like 'backup.%' or p_name like 'browser.cloudflare\_%'
      then 'infra'
    else null
  end
$function$;

-- Drive it: nothing here writes a row.
do $c$
begin
  if app.credential_class('hq.api_token.previous') is distinct from 'infra'
     or app.credential_class('hq.api_token.previous_until') is distinct from 'infra' then
    raise exception '1175: the rotation''s window rows are not classed infra';
  end if;
  if app.credential_class('hq.api_token') is distinct from 'infra' then
    raise exception '1175: the machine key lost its class';
  end if;
  -- By name, not by pattern: a third row under the key's name is still a secret nobody classified.
  if app.credential_class('hq.api_token.next') is not null then
    raise exception '1175: the machine key''s name became a pattern';
  end if;
  -- The rest is 0864's, unchanged.
  if app.credential_class('google.refresh_token') is distinct from 'human_integration'
     or app.credential_class('telegram.chief.bot_token') is distinct from 'channel'
     or app.credential_class('supabase.db_password') is distinct from 'infra'
     or app.credential_class('p4.second_person.password') is distinct from 'infra'
     or app.credential_class('nobody.classified_this') is not null then
    raise exception '1175: a class 0864 gave has changed';
  end if;
end
$c$;

commit;
