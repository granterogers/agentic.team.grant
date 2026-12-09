-- 1168 - an MCP consent is a sign-in with an email and a PIN, and the code it issues belongs to the office of the person
-- who signed in (#511, ADR-0091).
--
-- Before: the consent page (supabase/functions/mcp/index.ts) asked for a pasted secret. A pasted Supabase session was
-- resolved to its login's office, and the machine key consented into the TEST office. Either way a person had to find and
-- paste a token, and the edge function then handed ANY office it liked to public.mcp_issue_code(p_office, ...): the
-- database trusted the office it was named.
--
-- Now the consent page asks for the same email and PIN the page signs in with (public.sign_in_pins, 1073; the PIN is hashed
-- with PBKDF2-SHA256 by src/auth/pin.ts, the code the signin function uses). The edge function hashes the typed PIN with
-- the login's salt and hands the HASH to app.mcp_consent_with_pin, which:
--
--   * refuses anything that is not the shape of a PIN hash, so a pasted session token, a machine key or a password is no
--     answer at all and is not counted as a try;
--   * compares the hash with the stored one under a row lock and keeps the SAME wrong-try counter the signin function
--     keeps (five wrong PINs lock the login for fifteen minutes; a right PIN clears the count; a locked login is refused
--     without counting) - so the consent page is not a second, uncounted place to guess a PIN;
--   * resolves the office FROM THE LOGIN (auth.users by address, then public.resolve_office, exactly the gateway's rule)
--     and requires the address to be a member the office works for (a guest, or a person with no owner key, is not);
--   * refuses a client already bound to another office before issuing anything;
--   * issues the code through app.mcp_issue_code with the office IT resolved. No argument names an office.
--
-- public.mcp_issue_code(p_office uuid, ...) is DROPPED: it was the door through which a caller could name the office a
-- code is issued for, and it has no caller left. app.mcp_issue_code stays as the internal writer and is closed to every
-- role but its owner.
--
-- Deploy order: apply this migration, then deploy the mcp function at once. Between the two, the old consent page can
-- issue no code (its door is gone), which fails closed.
--
-- The counter rules restate src/auth/pin.ts (MAX_WRONG_TRIES 5, LOCK_MS 15 minutes) for the one table both functions
-- write; tests/mcp/consent.test.ts holds the two together.

begin;

-- The salt to hash a typed PIN with. An address with no PIN gets a decoy derived from the address, so the edge function
-- does the same work for a stranger as for a member. The salt never leaves the edge function.
create function app.mcp_consent_pin_salt(p_email text)
returns text
language sql
stable
security definer
set search_path to ''
as $f$
  select coalesce(
    (select p.salt from public.sign_in_pins p where p.email = lower(btrim(coalesce(p_email, '')))),
    left(encode(pg_catalog.sha256(convert_to('mcp-consent-decoy:' || lower(btrim(coalesce(p_email, ''))), 'UTF8')), 'hex'), 32)
  )
$f$;

comment on function app.mcp_consent_pin_salt(text) is
  '1168 (#511): the salt the MCP consent page hashes a typed PIN with; a decoy for an address with no PIN. Service role only, through public.mcp_consent_pin_salt.';

create function app.mcp_consent_with_pin(
  p_email text,
  p_pin_hash text,
  p_client_id text,
  p_redirect_uri text,
  p_code_sha256 text,
  p_code_challenge text,
  p_resource text default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_pin public.sign_in_pins;
  v_fails integer;
  v_users integer;
  v_auth uuid;
  v_ok boolean;
  v_owner_key text;
  v_kind text;
  v_resolved jsonb;
  v_office uuid;
begin
  -- A PIN hash is 64 lowercase hex characters. A session token, a machine key or a password is not one, and is refused
  -- before any login is looked at or any try is counted.
  if p_pin_hash is null or p_pin_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'reason', 'refused');
  end if;

  select * into v_pin from public.sign_in_pins p where p.email = v_email for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'refused');
  end if;
  if v_pin.locked_until is not null and v_pin.locked_until > now() then
    return jsonb_build_object('ok', false, 'reason', 'locked');
  end if;

  -- The counter, as src/auth/pin.ts nextAttempt keeps it: a right PIN clears it; the fifth wrong one locks the login for
  -- fifteen minutes and starts the count again.
  if v_pin.hash <> p_pin_hash then
    v_fails := v_pin.fails + 1;
    update public.sign_in_pins p
       set fails = case when v_fails >= 5 then 0 else v_fails end,
           locked_until = case when v_fails >= 5 then now() + interval '15 minutes' else null end,
           updated_at = now()
     where p.email = v_email;
    return jsonb_build_object('ok', false, 'reason', 'refused');
  end if;
  update public.sign_in_pins p
     set fails = 0, locked_until = null, updated_at = now()
   where p.email = v_email;

  -- WHO signed in decides WHICH office: a member the office works for, whose login resolves to exactly one active office.
  select m.ok, m.owner_key, m.kind into v_ok, v_owner_key, v_kind from app.office_member(v_email) m limit 1;
  if v_ok is not true
     or v_kind is null
     or v_kind not in ('person', 'harness')
     or (v_kind = 'person' and btrim(coalesce(v_owner_key, '')) = '') then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  select count(*), min(u.id::text)::uuid into v_users, v_auth from auth.users u where lower(u.email) = v_email;
  if v_users <> 1 then
    return jsonb_build_object('ok', false, 'reason', 'no_office');
  end if;
  v_resolved := public.resolve_office(v_auth);
  if (v_resolved ->> 'ok') is distinct from 'true' then
    return jsonb_build_object('ok', false, 'reason', 'no_office');
  end if;
  v_office := (v_resolved ->> 'office_id')::uuid;

  -- A client belongs to one office for life. Another office's consent is refused here, before a code exists (redeeming
  -- would refuse it too, as app.mcp_redeem_code always has).
  if exists (select 1 from public.mcp_clients k where k.client_id = p_client_id and k.office_id <> v_office) then
    return jsonb_build_object('ok', false, 'reason', 'client_of_another_office');
  end if;

  return app.mcp_issue_code(v_office, p_client_id, p_redirect_uri, p_code_sha256, p_code_challenge, p_resource);
end
$f$;

comment on function app.mcp_consent_with_pin(text, text, text, text, text, text, text) is
  '1168 (#511): an MCP consent is a PIN sign-in. Checks the PBKDF2 hash of the typed PIN against public.sign_in_pins with '
  'the signin function''s wrong-try counter, resolves the office from the login (never from an argument), refuses a client '
  'bound to another office, and issues the code for the resolved office. Service role only, through the public door.';

revoke all on function app.mcp_consent_pin_salt(text) from public, anon, authenticated, service_role;
revoke all on function app.mcp_consent_with_pin(text, text, text, text, text, text, text)
  from public, anon, authenticated, service_role;

create function public.mcp_consent_pin_salt(p_email text)
returns text
language sql stable security definer set search_path to ''
as $f$ select app.mcp_consent_pin_salt(p_email) $f$;

create function public.mcp_consent_with_pin(
  p_email text,
  p_pin_hash text,
  p_client_id text,
  p_redirect_uri text,
  p_code_sha256 text,
  p_code_challenge text,
  p_resource text default null
)
returns jsonb
language sql security definer set search_path to ''
as $f$
  select app.mcp_consent_with_pin(p_email, p_pin_hash, p_client_id, p_redirect_uri, p_code_sha256, p_code_challenge, p_resource)
$f$;

revoke all on function public.mcp_consent_pin_salt(text) from public, anon, authenticated;
grant execute on function public.mcp_consent_pin_salt(text) to service_role;
revoke all on function public.mcp_consent_with_pin(text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.mcp_consent_with_pin(text, text, text, text, text, text, text) to service_role;

-- The door that let a caller name the office is gone; the internal writer answers only its owner.
drop function public.mcp_issue_code(uuid, text, text, text, text, text);
revoke all on function app.mcp_issue_code(uuid, text, text, text, text, text) from public, anon, authenticated, service_role;

-- Drive it: nothing here writes a row.
do $c$
declare
  v jsonb;
  v_def text := pg_get_functiondef('app.mcp_consent_with_pin(text,text,text,text,text,text,text)'::regprocedure);
begin
  -- A pasted session token (three dot-separated parts, as a session is) is not a PIN hash.
  v := app.mcp_consent_with_pin('nobody@example.invalid',
         repeat('h', 24) || '.' || repeat('p', 40) || '.' || repeat('s', 24),
         'no-client', 'https://no.invalid/cb', repeat('a', 64), 'challenge');
  if v ->> 'reason' is distinct from 'refused' then
    raise exception '1168: a pasted session token was not refused: %', v;
  end if;
  -- A well-formed hash for an address with no PIN is refused the same way.
  v := app.mcp_consent_with_pin('nobody@example.invalid', repeat('0', 64),
         'no-client', 'https://no.invalid/cb', repeat('a', 64), 'challenge');
  if v ->> 'reason' is distinct from 'refused' then
    raise exception '1168: an address with no PIN was not refused: %', v;
  end if;
  if app.mcp_consent_pin_salt('nobody@example.invalid') !~ '^[0-9a-f]{32}$' then
    raise exception '1168: the decoy salt is not the shape of a salt';
  end if;
  -- The office comes from the login, and the code is issued for that office only.
  if position('public.resolve_office(v_auth)' in v_def) = 0
     or position('app.mcp_issue_code(v_office,' in v_def) = 0 then
    raise exception '1168: the consent does not issue for the office its login resolved to';
  end if;
  if to_regprocedure('public.mcp_issue_code(uuid,text,text,text,text,text)') is not null then
    raise exception '1168: a caller can still name the office a code is issued for';
  end if;
  if has_function_privilege('service_role', 'app.mcp_issue_code(uuid,text,text,text,text,text)', 'execute')
     or not has_function_privilege('service_role', 'public.mcp_consent_with_pin(text,text,text,text,text,text,text)', 'execute')
     or has_function_privilege('anon', 'public.mcp_consent_with_pin(text,text,text,text,text,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.mcp_consent_pin_salt(text)', 'execute') then
    raise exception '1168: the consent doors are not service-role only';
  end if;
end
$c$;

commit;
