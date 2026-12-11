-- 1193 - web search has a key the owner saves, and a status he can read (ADR-0107).
--
-- Live run on the TEST office, 11 December 2026: DuckDuckGo refused the office from Supabase's datacentre (http 202
-- twice, a known and recurring refusal), so GOV.UK's search answered a question about home battery storage with
-- "Check if you need a UK visa" and "Universal Credit". The worker now asks Tavily's Search API first when a key is saved
-- (free: 1,000 searches a month, no card), then DuckDuckGo, then Wikipedia, then GOV.UK only for a government question.
-- This migration is the half that lives in the database: where the key is kept, who may save it, and what Settings shows.
--
-- WHAT THIS ADDS
--
--   app.credential_class: `search.tavily_api_key` is `infra` (beside `openrouter.api_key`: a deployment provider key
--                         the worker reads by name), so check:system-secrets classifies it. 1188's live definition with
--                         exactly that one name added.
--   app.hq_set_search_key(office, key, by)   Settings > Services > Web search's save. The office's own person, the
--                         operator's office only (the key is the deployment's, like the Vercel token, ADR-0102). The
--                         key's shape is checked (tvly-, then letters, digits, _ and -) after the invisible characters a
--                         copied value carries are removed; a value shaped like another service's token is refused
--                         with what it looks like. Stored with app.store_secret; never returned, never echoed.
--   app.hq_web_search(office)   the card's status: whether a key is saved (true or false, never any part of it), whether
--                         this person may save one, and THIS office's last search: which provider answered, when, and
--                         whether it worked. Read from the browsing ledger the worker already writes; never the query.
--   public.hq_set_search_key / public.hq_web_search   the gateway's doors, service_role only.
--
-- The worker reads the key itself (src/browser/search-key.ts, `vault.decrypted_secrets` by name, the way it reads
-- `browser.cloudflare_token`). Nothing here serves the key's value to anyone.
--
-- Proof: scripts/isolated/web-research-quality-1211.ts.

begin;

-- ------------------------------------------------------------------------------------------------ the class

-- 1188's live definition, with exactly `search.tavily_api_key` added to infra, by name.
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
    -- The Vercel token Platform health reads (1188), beside the Supabase management token `supabase.%` already covers.
    -- The Tavily key web search uses (1193, ADR-0107).
    when p_name in ('hq.api_token', 'hq.api_token.previous', 'hq.api_token.previous_until',
                    'openrouter.api_key', 'voice.api_key', 'worker.kick_secret',
                    'github.dispatch_token', 'p4.second_person.password', 'p4.second_person.pin',
                    'vercel.api_token', 'search.tavily_api_key')
      or p_name like 'supabase.%' or p_name like 'backup.%' or p_name like 'browser.cloudflare\_%'
      then 'infra'
    -- One office's credential for one MCP server it registered (1186, #519): served only by app.mcp_provider_bearer,
    -- to a job of that office. Never app.deployment_credential, which serves human_integration alone.
    when p_name ~ '^mcp\.provider\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.bearer$'
      then 'office_integration'
    else null
  end
$function$;

-- ------------------------------------------------------------------------------------------------ the save

create or replace function app.hq_set_search_key(p_office uuid, p_token text, p_by text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
declare
  v text;
begin
  perform app.require_office(p_office);
  if app.office_authority_refusal(p_office, p_by) is not null then
    return jsonb_build_object('error', app.office_authority_refusal(p_office, p_by));
  end if;
  if p_office is distinct from app.operator_office() or app.operator_refusal(p_office) is not null then
    return jsonb_build_object('error',
      'This key is used for every office''s web searches, so only whoever runs this Team HQ can save it.',
      'reason', 'operator_required');
  end if;
  -- Whitespace, no-break space, zero-width characters and the byte-order mark, which a copied value can carry unseen.
  -- Written as chr() so the characters can be read here: U+00A0, U+200B to U+200F, U+FEFF.
  v := regexp_replace(coalesce(p_token, ''),
                      '[[:space:]' || chr(160) || chr(8203) || '-' || chr(8207) || chr(65279) || ']', '', 'g');
  if v = '' then
    return jsonb_build_object('error', 'The key box was empty. Paste the key first.', 'reason', 'empty');
  end if;
  if length(v) > 200 then
    return jsonb_build_object('error', 'That is too long to be a Tavily API key.', 'reason', 'too_long');
  end if;
  if v ~* '^(sbp_|xox|ntn_|secret_|ghp_|github_pat_|sk-)' then
    return jsonb_build_object('error',
      'That looks like a different service''s token, not a Tavily API key. A Tavily key starts with tvly-.',
      'reason', 'wrong_shape');
  end if;
  if v !~ '^tvly-[A-Za-z0-9_-]{16,}$' then
    return jsonb_build_object('error',
      'That is not a Tavily API key. It starts with tvly- and is on app.tavily.com, under API Keys.',
      'reason', 'wrong_shape');
  end if;
  perform app.store_secret('search.tavily_api_key', v,
    'Tavily Search API key for web research, pasted in Team HQ, Settings > Services > Web search (1193, ADR-0107). '
    || 'Read only by the worker.');
  return jsonb_build_object('stored', true, 'service', 'tavily');
end
$f$;

-- ------------------------------------------------------------------------------------------------ the status

create or replace function app.hq_web_search(p_office uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $f$
declare
  v_at timestamptz;
  v_ok boolean;
  v_provider text;
  v_detail text;
  v_saved boolean := exists (select 1 from vault.secrets where name = 'search.tavily_api_key');
begin
  perform app.require_office(p_office);
  -- This office's own last search: which provider answered, when, and whether it worked. Never the query.
  select a.at, a.ok,
         coalesce(nullif(a.found_via ->> 'provider', ''),
                  case when a.url like 'https://api.tavily.com%' then 'tavily'
                       when a.url like 'https://html.duckduckgo.com%' then 'duckduckgo-html'
                       when a.url like 'https://en.wikipedia.org%' then 'wikipedia'
                       when a.url like 'https://www.gov.uk%' then 'gov.uk'
                       else 'unknown' end) as provider,
         left(regexp_replace(a.detail, '^search: ', ''), 300) as detail
    into v_at, v_ok, v_provider, v_detail
    from public.browser_actions a
   where a.office_id = p_office
     and a.verb = 'open'
     and a.found_via ->> 'how' = 'search'
   order by a.at desc
   limit 1;
  return jsonb_build_object(
    'key_saved', v_saved,
    'may_save', p_office is not distinct from app.operator_office() and app.operator_refusal(p_office) is null,
    'order', case when v_saved then jsonb_build_array('tavily', 'duckduckgo-html', 'wikipedia')
                  else jsonb_build_array('duckduckgo-html', 'wikipedia') end,
    'last', case when v_at is null then null
                 else jsonb_build_object('provider', v_provider, 'at', v_at, 'ok', v_ok, 'detail', v_detail) end);
end
$f$;

revoke all on function app.hq_set_search_key(uuid, text, text), app.hq_web_search(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.hq_set_search_key(p_office uuid, p_token text, p_by text) returns jsonb
language sql security definer set search_path to 'public', 'pg_catalog'
as $f$ select app.hq_set_search_key(p_office, p_token, p_by) $f$;

create or replace function public.hq_web_search(p_office uuid) returns jsonb
language sql stable security definer set search_path to 'public', 'pg_catalog'
as $f$ select app.hq_web_search(p_office) $f$;

revoke all on function public.hq_set_search_key(uuid, text, text), public.hq_web_search(uuid)
  from public, anon, authenticated;
grant execute on function public.hq_set_search_key(uuid, text, text), public.hq_web_search(uuid) to service_role;

-- ------------------------------------------------------------------------------------------------ drive it

do $drive$
declare
  v_op uuid := app.operator_office();
  v_other uuid;
  v jsonb;
begin
  if app.credential_class('search.tavily_api_key') is distinct from 'infra'
     or app.credential_class('vercel.api_token') is distinct from 'infra'
     or app.credential_class('search.anything_else') is not null
     or app.credential_class('notion.integration_token') is distinct from 'human_integration' then
    raise exception '1193: the credential classes are not what they were plus search.tavily_api_key';
  end if;
  if v_op is not null then
    v := app.hq_web_search(v_op);
    if jsonb_typeof(v -> 'key_saved') is distinct from 'boolean' or (v ->> 'may_save')::boolean is not true then
      raise exception '1193: the operator''s office was not answered with its status: %', left(v::text, 200);
    end if;
  end if;
  select o.office_id into v_other from public.offices o
   where o.state = 'active' and o.office_id is distinct from v_op limit 1;
  if v_other is not null and (app.hq_web_search(v_other) ->> 'may_save')::boolean is not false then
    raise exception '1193: another office may save the deployment''s search key';
  end if;
end
$drive$;

commit;
