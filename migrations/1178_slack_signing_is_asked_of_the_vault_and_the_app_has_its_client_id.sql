-- 1178 - a Slack reconnect from the page takes effect at once, and the install callback knows the app it is for.
--
-- Grant, 10 December 2026, after regenerating the signing secret and reinstalling the app: the Reconnect Slack form
-- stores the new bot token and signing secret in the vault (app.hq_set_slack_credentials), but the events endpoint
-- verified X-Slack-Signature against SLACK_SIGNING_SECRET, a copy of the vault value made when `npm run deploy:slack`
-- last ran. So a reconnect from the page fixed sending and left every inbound message refused until somebody redeployed:
-- the page said "Slack is back" and a direct message to the bot went nowhere.
--
-- public.slack_signature_ok(timestamp, body, signature) answers whether the vault's CURRENT signing secret signed this
-- request. The endpoint asks it only when its own copy does not match (a rotation since the last deploy), so the usual
-- request costs nothing extra. The secret never leaves the database: the HMAC is computed here. The comparison is of
-- the two digests, so its timing says nothing about how much of a forged signature was right. Shape and the five-minute
-- window are checked here too, not only in the endpoint, so the function is safe to call on its own. service_role only.
--
-- slack.client_id: the app's public Client ID (Basic Information > App Credentials; not a secret, it is printed in every
-- install link). The callback (slack-oauth) and the install link (slack_link_client) read it; it was never stored, so
-- "Connect Slack" was not offered and a callback could not exchange its code. Written only when no value is held.

create or replace function public.slack_signature_ok(p_timestamp text, p_body text, p_signature text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $f$
  select coalesce(
    p_timestamp ~ '^[0-9]{1,12}$'
    and p_signature ~ '^v0=[0-9a-f]{64}$'
    and abs(extract(epoch from now()) - p_timestamp::bigint) <= 300
    and exists (
      select 1
        from vault.decrypted_secrets s
       where s.name = 'slack.signing_secret'
         and nullif(s.decrypted_secret, '') is not null
         and extensions.digest(
               'v0=' || encode(extensions.hmac(convert_to('v0:' || p_timestamp || ':' || coalesce(p_body, ''), 'UTF8'),
                                               convert_to(s.decrypted_secret, 'UTF8'), 'sha256'), 'hex'),
               'sha256')
             = extensions.digest(p_signature, 'sha256')),
    false)
$f$;

revoke all on function public.slack_signature_ok(text, text, text) from public, anon, authenticated;
grant execute on function public.slack_signature_ok(text, text, text) to service_role;

comment on function public.slack_signature_ok(text, text, text) is
  'Whether the vault''s current Slack signing secret signed this request (v0, five-minute window). For slack-events when its deployed copy of the secret is stale (1178). service_role only.';

insert into public.system_config (key, value, description)
values ('slack.client_id', to_jsonb('11964614685523.11967879910693'::text),
        'The AI Team HQ Slack app''s public Client ID (Basic Information > App Credentials). Not a secret: every install link carries it. Read by slack_link_client for the install link and the slack-oauth callback (1178).')
on conflict (key) do update
  set value = excluded.value, description = excluded.description
  where nullif(btrim(public.system_config.value #>> '{}'), '') is null;

-- Drive it: garbage, a stale window and a wrong signature are all refused, whatever the vault holds.
do $drive$
begin
  if public.slack_signature_ok('not-a-number', '{}', 'v0=' || repeat('0', 64)) then
    raise exception '1178: a malformed timestamp was accepted';
  end if;
  if public.slack_signature_ok('1', '{}', 'v0=' || repeat('0', 64)) then
    raise exception '1178: a timestamp from 1970 was accepted';
  end if;
  if public.slack_signature_ok(floor(extract(epoch from now()))::bigint::text, '{}', 'v0=' || repeat('0', 64)) then
    raise exception '1178: an all-zero signature was accepted';
  end if;
  if public.slack_signature_ok(floor(extract(epoch from now()))::bigint::text, '{}', 'v1=abc') then
    raise exception '1178: an unknown signature version was accepted';
  end if;
  if nullif(btrim((select value #>> '{}' from public.system_config where key = 'slack.client_id')), '') is null then
    raise exception '1178: slack.client_id is still empty';
  end if;
end
$drive$;
