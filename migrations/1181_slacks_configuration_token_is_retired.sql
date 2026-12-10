-- 1181 - Slack's 12-hour configuration token is retired: the duty that renewed it stops, and its health row is parked.
--
-- Grant, 10 December 2026 ("Do all of it"), on the option offered after Slack was reconnected. The configuration token is
-- the app-administration pair (`config_token_ref`, `config_refresh_ref`) that `npm run slack:rotate` renewed every twelve hours
-- so scripts could edit the app's own settings (scopes, redirects, event subscriptions). Its single-use refresh token died on
-- 18 September 2026, and the `slack-rotation` duty has failed every run since. Nothing that carries messages uses it: the
-- bot token does (1179 renews that through Slack's consent screen), and 1180 already judges the Messaging row by it.
--
-- So the duty is switched off (it cannot succeed without a new pair from the Slack console, and a duty that only fails is
-- noise), and the health row says `parked` with the reason, as the Cloud TTS row does, instead of `dead`. The vault rows and
-- slack_app_credentials' references are left as they are; nothing is deleted. To bring it back: generate a new pair at
-- https://api.slack.com/apps (Your App Configuration Tokens), store it with the vault helpers, and re-enable the duty.
-- `npm run inventory` still probes the token and will report it truthfully if it is run.

begin;

update public.responsibilities
   set enabled = false,
       description =
         'RETIRED 10 December 2026 (1181): renewed the Slack app configuration tokens (twelve hours, single-use refresh). '
         'The refresh token died on 18 September 2026 and nothing that carries messages uses it. To revive: a new pair from '
         'the Slack console, then re-enable this duty. Channel archiving is NOT this duty - that is npm run slack:tidy -- --go.'
 where slug = 'slack-rotation';

update public.connection_health
   set state = 'parked',
       detail = 'retired: only scripts that edit the app settings used it',
       action = '',
       checked_at = app.now_utc()
 where service = 'Slack' and credential = 'config token (12h)';

do $drive$
begin
  if exists (select 1 from public.responsibilities where slug = 'slack-rotation' and enabled) then
    raise exception '1181: slack-rotation is still enabled';
  end if;
  if exists (select 1 from public.connection_health
              where service = 'Slack' and credential = 'config token (12h)' and state <> 'parked') then
    raise exception '1181: the configuration token row was not parked';
  end if;
end
$drive$;

commit;
