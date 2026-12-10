-- 1180 - a channel row in Settings > Messaging is judged by the credential its messages ride on.
--
-- Grant, 10 December 2026: Slack was reconnected through Slack's consent screen (1179), the bot answered a test DM in
-- seconds, and the Slack row still read "Needs attention - the sign-in has expired". The row took the WORST of Slack's
-- connection_health rows, and Slack has two: the bot token (ok, what every message rides on) and the 12-hour configuration
-- token (dead since 18 September, used only by the scripts that edit the app's settings). 0590 classified that second row
-- `purpose = 'maintains'` and taught the capability index to prefer an acting credential; the Messaging row, which answers
-- the same question ("are messages being carried?"), was never given the same ordering.
--
-- Only the channels block of app.hq_studio_settings changes: its lateral prefers a credential that acts, then the worst
-- state, exactly as 0590's. Its connections block is untouched, and the health list (app.hq_connections, Usage and health)
-- keeps every credential, deliberately (#363): the dead configuration token is a real problem and stays visible there. A
-- service whose only credentials maintain still shows its worst row (ORDER BY, not WHERE), so nothing can read healthy by
-- being reclassified.
--
-- Spliced from the LIVE definition, as 0590 was. Proof: scripts/isolated/channel-acting-credential-1180.ts.

begin;

do $splice$
declare
  v_src text;
  v_pat constant text := 'and ch\.service = c\.service(\s+)order by case ch\.state';
  v_hits int;
begin
  select pg_get_functiondef('app.hq_studio_settings(uuid)'::regprocedure) into v_src;

  -- Idempotent: already spliced, nothing to do.
  if v_src ~ 'and ch\.service = c\.service\s+order by \(ch\.purpose = ''maintains''\), case ch\.state' then
    return;
  end if;

  select count(*) into v_hits from regexp_matches(v_src, v_pat, 'g');
  if v_hits <> 1 then
    raise exception '1180: expected the channels ordering once in app.hq_studio_settings, found it % time(s)', v_hits;
  end if;
  execute regexp_replace(v_src, v_pat, 'and ch.service = c.service\1order by (ch.purpose = ''maintains''), case ch.state');
end
$splice$;

-- Drive it: the channels lateral prefers an acting credential, and the connections lateral is untouched.
do $drive$
declare
  v_src text := pg_get_functiondef('app.hq_studio_settings(uuid)'::regprocedure);
begin
  if position('order by (ch.purpose = ''maintains''), case ch.state' in v_src) = 0 then
    raise exception '1180: the channels ordering was not changed';
  end if;
  if (length(v_src) - length(replace(v_src, '(ch.purpose = ''maintains'')', ''))) / length('(ch.purpose = ''maintains'')') <> 1 then
    raise exception '1180: the acting-credential preference reached more than the channels block';
  end if;
end
$drive$;

commit;
