-- #510, ADR-0084. The Google card says which permission the live sign-in lacks.
--
-- Google grants permissions at the moment of consent. 1143 added drive.file to what the office asks for; the sign-in
-- made before that stays healthy without it, and Settings offered only "Disconnect Google" because the connection was
-- 'ok'. The owner had no visible way to give the new permission short of disconnecting.
--
-- The health check already records what was granted ("connected; scopes: <addresses>"). This compares that with
-- app.google_scopes_in_use(), the consent the Connect button asks for, and returns the addresses still missing as
-- `missing` (sorted; empty when nothing is missing, when the sign-in is not healthy, or when the check did not record
-- what was granted, so the card never claims a gap it cannot see). Everything else in the answer is unchanged.

begin;

create or replace function app.hq_google_connection(p_office uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare
  r record;
  v_granted text[];
  v_missing text[] := '{}';
begin
  perform app.require_office(p_office);
  select ch.state::text as state, coalesce(ch.detail, '') as detail, ch.checked_at
    into r
    from public.connection_health ch
   where ch.office_id = any (app.office_scope(p_office))
     and ch.service = 'google_calendar'
     and ch.credential = 'oauth_client'
   order by ch.checked_at desc nulls last
   limit 1;
  if r.state is null then
    return jsonb_build_object('state', 'off', 'detail', '', 'checked_at', null, 'missing', '[]'::jsonb);
  end if;
  if r.checked_at < now() - interval '24 hours' then
    return jsonb_build_object('state', 'unchecked', 'detail', '', 'checked_at', r.checked_at, 'missing', '[]'::jsonb);
  end if;
  if r.state = 'ok' and r.detail ~* 'scopes?:' then
    v_granted := regexp_split_to_array(btrim(substring(r.detail from '(?i)scopes?:(.*)$')), '\s+');
    select coalesce(array_agg(w order by w), '{}')
      into v_missing
      from unnest(regexp_split_to_array(btrim(coalesce(app.google_scopes_in_use(), '')), '\s+')) as w
     where w <> ''
       and not (w = any (v_granted));
  end if;
  return jsonb_build_object(
    'state', r.state, 'detail', r.detail, 'checked_at', r.checked_at, 'missing', to_jsonb(v_missing)
  );
end;
$$;

comment on function app.hq_google_connection(uuid) is
  'The one Google sign-in, as the Services tiles for Gmail, Drive and Calendar show it, with the permissions the office now asks for that it was not given (missing). Read by the gateway section google_connection.';

revoke all on function app.hq_google_connection(uuid) from public;
grant execute on function app.hq_google_connection(uuid) to service_role;

commit;
