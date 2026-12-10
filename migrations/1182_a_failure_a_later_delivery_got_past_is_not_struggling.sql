-- 1182 - a channel whose later deliveries got through is carrying, not struggling.
--
-- Grant's Slack check, 10 December 2026 (#287): the bot answered in a minute and Settings > Messaging said
-- "Struggling - Connected, but the provider is refusing messages". app.conversation_channels (0753) read ANY failed
-- delivery in the last 24 hours as the provider refusing now. Slack had one: invalid_auth at 17:30 UTC, before the
-- reconnect at 19:07 (1179). Every Slack delivery after it was sent. A failure that a later delivery on the same channel
-- got past is history, not a refusal.
--
-- Only the state and its sentence change. The trouble block also counts the failures nothing has got past since
-- (`unrecovered`), and the state reads degraded on THOSE alone. `recent_failures` and `last_error` are unchanged, so
-- "1 could not be delivered today" still says so: that message was never delivered and is not hidden. A channel whose
-- latest delivery failed still reads degraded (control in the proof).
--
-- Spliced from the LIVE definition, as 1180 was. Proof: scripts/isolated/recovered-channel-1182.ts.

begin;

do $splice$
declare
  v_src text;
  v_count_pat constant text := 'count\(\*\) as recent_failures,';
  v_state_pat constant text := 'when coalesce\(tr\.recent_failures, 0\) > 0 then';
  v_hits int;
begin
  select pg_get_functiondef('app.conversation_channels(uuid)'::regprocedure) into v_src;

  -- Idempotent: already spliced, nothing to do.
  if position('as unrecovered' in v_src) > 0 then
    return;
  end if;

  select count(*) into v_hits from regexp_matches(v_src, v_count_pat, 'g');
  if v_hits <> 1 then
    raise exception '1182: expected the failure count once in app.conversation_channels, found it % time(s)', v_hits;
  end if;
  select count(*) into v_hits from regexp_matches(v_src, v_state_pat, 'g');
  if v_hits <> 2 then
    raise exception '1182: expected the failure test twice (state and sentence), found it % time(s)', v_hits;
  end if;

  v_src := regexp_replace(v_src, v_count_pat,
    'count(*) as recent_failures,
           count(*) filter (where not exists (
             select 1 from public.deliveries s
              where s.office_id = d.office_id and s.channel = d.channel
                and s.state = ''sent'' and s.updated_at > d.updated_at)) as unrecovered,');
  v_src := regexp_replace(v_src, v_state_pat, 'when coalesce(tr.unrecovered, 0) > 0 then', 'g');
  execute v_src;
end
$splice$;

-- Drive it: both tests read the unrecovered count, the failure count is still reported.
do $drive$
declare
  v_src text := pg_get_functiondef('app.conversation_channels(uuid)'::regprocedure);
begin
  if (length(v_src) - length(replace(v_src, 'coalesce(tr.unrecovered, 0) > 0', ''))) / length('coalesce(tr.unrecovered, 0) > 0') <> 2 then
    raise exception '1182: the state and its sentence do not both read the unrecovered count';
  end if;
  if position('coalesce(tr.recent_failures, 0) > 0' in v_src) > 0 then
    raise exception '1182: a test still reads every failure of the day';
  end if;
  if position('''recent_failures'', coalesce(tr.recent_failures, 0)' in v_src) = 0 then
    raise exception '1182: the day''s failure count is no longer reported';
  end if;
end
$drive$;

commit;
