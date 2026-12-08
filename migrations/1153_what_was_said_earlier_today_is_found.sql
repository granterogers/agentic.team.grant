-- 1153: what was said earlier today in a project's chat is found when it is asked about (QA F39, 7 December 2026).
--
-- "I have no record of what you told me about email approvals today", with "No, draft only. Don't send anything." six
-- messages up the same project chat, an hour earlier. Two causes, both here:
--
-- 1. `recall_conversation` matched with plainto_tsquery, which ANDs every word of the question: "what did I tell you about
--    email approvals today" needed tell AND email AND approval AND today in one turn, so it found nothing. It now falls
--    back to ANY of the words when ALL of them match nothing, ranked the same way.
-- 2. Nothing returned a day's turns as a list to quote from. The working window (one day, twelve turns) shows recent
--    turns as conversation, and the reply still said there was no record. `conversation_today` returns this thread's
--    typed turns from the office's midnight, each with its local time, for a question about "today" or "earlier" (the
--    worker asks only then), so the turn can be put in front of the team as the answer's source, and written in code when
--    the reply still denies it.
--
-- Both read one office's thread exactly as `conversation_before` does (office, channel, thread, speaker), and both
-- require the office.

create or replace function app.recall_conversation(p_office uuid, p_command_id uuid, p_query text, p_limit integer default 3)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_catalog'
as $function$
declare
  q_all tsquery := plainto_tsquery('english', coalesce(nullif(btrim(p_query), ''), 'x'));
  q_any tsquery;
begin
  perform app.require_office(p_office);
  -- ANY of the question's words, for when ALL of them are in no turn (1153). An empty query stays the 'x' no turn has.
  q_any := nullif(replace(q_all::text, ' & ', ' | '), '')::tsquery;
  if q_any is null then q_any := q_all; end if;
  return (
  with self as (
    select origin_channel, split_part(origin_ref, ':', 1) as chat,
           coalesce(subject, actor) as who, received_at
      from public.inbound_commands
     where command_id = p_command_id and office_id = p_office
  ),
  edge as (
    select self.received_at - make_interval(mins => coalesce(
             (select value::text::integer from public.system_config
               where key = 'conversation.window_minutes'), 30)) as older_than
      from self
  ),
  older as (
    select c.received_at,
           coalesce(c.transcript, c.instruction) as said,
           (select left(o.body, 600) from public.outputs o
             where o.job_id = c.job_id order by o.created_at desc limit 1) as answered
      from public.inbound_commands c, self, edge
     where c.office_id = p_office
       and c.origin_channel = self.origin_channel
       and split_part(c.origin_ref, ':', 1) = self.chat
       and coalesce(c.subject, c.actor) = self.who
       and c.callback_action is null
       and c.command_id <> p_command_id
       and c.received_at < edge.older_than
  ),
  docs as (
    select o.*, to_tsvector('english', coalesce(o.said, '') || ' ' || coalesce(o.answered, '')) as v from older o
  ),
  all_words as (
    select d.received_at, d.said, d.answered, ts_rank(d.v, q_all) as rank from docs d where d.v @@ q_all
  ),
  any_word as (
    select d.received_at, d.said, d.answered, ts_rank(d.v, q_any) as rank
      from docs d
     where d.v @@ q_any and not exists (select 1 from all_words)
  ),
  matched as (
    select * from (select * from all_words union all select * from any_word) m
     order by rank desc, received_at desc
     limit greatest(coalesce(p_limit, 3), 1)
  )
  select coalesce(
    jsonb_agg(jsonb_build_object(
      'at', received_at,
      'minutes_ago', round(extract(epoch from (app.now_utc() - received_at)) / 60)::int,
      'said', said,
      'answered', answered
    ) order by received_at asc),
    '[]'::jsonb)
    from matched
  );
end;
$function$;

create or replace function app.conversation_today(p_office uuid, p_command_id uuid, p_limit integer default 30)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_catalog'
as $function$
declare
  v_tz text := app.office_timezone(p_office);
begin
  perform app.require_office(p_office);
  return (
  with self as (
    select origin_channel, split_part(origin_ref, ':', 1) as chat,
           coalesce(subject, actor) as who, received_at
      from public.inbound_commands
     where command_id = p_command_id and office_id = p_office
  ),
  bounds as (
    select (date_trunc('day', self.received_at at time zone coalesce(v_tz, 'UTC')) at time zone coalesce(v_tz, 'UTC')) as midnight
      from self
  ),
  today as (
    select c.received_at,
           coalesce(c.transcript, c.instruction) as said,
           (select left(o.body, 400) from public.outputs o
             where o.job_id = c.job_id order by o.created_at desc limit 1) as answered
      from public.inbound_commands c, self, bounds
     where c.office_id = p_office
       and c.origin_channel = self.origin_channel
       and split_part(c.origin_ref, ':', 1) = self.chat
       and coalesce(c.subject, c.actor) = self.who
       and c.callback_action is null
       and c.command_id <> p_command_id
       and c.received_at >= bounds.midnight
       and c.received_at < self.received_at
       and coalesce(btrim(coalesce(c.transcript, c.instruction)), '') <> ''
     order by c.received_at desc
     limit greatest(least(coalesce(p_limit, 30), 60), 1)
  )
  select coalesce(
    jsonb_agg(jsonb_build_object(
      'at', received_at,
      'local', to_char(received_at at time zone coalesce(v_tz, 'UTC'), 'HH24:MI'),
      'minutes_ago', round(extract(epoch from (app.now_utc() - received_at)) / 60)::int,
      'said', said,
      'answered', answered
    ) order by received_at asc),
    '[]'::jsonb)
    from today
  );
end;
$function$;

-- The worker reads these over its own connection, as it does every conversation function (0783).
revoke all on function app.recall_conversation(uuid, uuid, text, integer) from public, anon, authenticated, service_role;
revoke all on function app.conversation_today(uuid, uuid, integer) from public, anon, authenticated, service_role;
