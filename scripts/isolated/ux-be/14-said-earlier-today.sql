-- Proof for 1153 (QA F39): what was said earlier in a project's chat is found when asked about.
--
-- 1. `conversation_today` returns the thread's typed turns from the office's midnight, each with its local time.
-- 2. `recall_conversation` reaches an older turn when only SOME of the question's words are in it (it needed all).
-- Controls: a turn in ANOTHER thread is never returned, and a turn from yesterday is not "today". Local replica only;
-- rolls back.
\set ON_ERROR_STOP on
begin;
do $t$
declare
  a uuid := (select office_id from public.offices where kind = 'person' limit 1);
  tz text := app.office_timezone(a);
  c_now uuid;
  r jsonb; d jsonb;
  local_now timestamp := now() at time zone coalesce(tz, 'UTC');
begin
  -- Earlier today in this thread (never before the office's midnight, whatever the hour the proof runs).
  insert into public.inbound_commands (origin_channel, origin_ref, actor, instruction, dedupe_key, office_id, synthetic, received_at)
    values ('teamhq', 'zz1153thread:a', 'grant', 'No, draft only. Don''t send anything.', 'verify:zz:said', a, true,
            greatest(now() - interval '20 minutes', (date_trunc('day', local_now) at time zone coalesce(tz, 'UTC')) + interval '1 second'));
  insert into public.inbound_commands (origin_channel, origin_ref, actor, instruction, dedupe_key, office_id, synthetic, received_at)
    values ('teamhq', 'zz1153other:a', 'grant', 'Draft the other thread note.', 'verify:zz:other', a, true, now() - interval '20 minutes');
  -- Older than the one-day window, in this thread: only recall can reach it.
  insert into public.inbound_commands (origin_channel, origin_ref, actor, instruction, dedupe_key, office_id, synthetic, received_at)
    values ('teamhq', 'zz1153thread:b', 'grant', 'Draft the agenda for yesterday.', 'verify:zz:old', a, true, now() - interval '30 hours');
  insert into public.inbound_commands (origin_channel, origin_ref, actor, instruction, dedupe_key, office_id, synthetic)
    values ('teamhq', 'zz1153thread:c', 'grant', 'What did I tell you about drafts today?', 'verify:zz:now', a, true)
    returning command_id into c_now;

  -- 1. The day.
  d := app.conversation_today(a, c_now, 30);
  if not exists (select 1 from jsonb_array_elements(d) e
                  where e ->> 'said' = 'No, draft only. Don''t send anything.' and e ->> 'local' ~ '^\d\d:\d\d$') then
    raise exception 'the day did not return the earlier turn with its local time: %', d;
  end if;
  if exists (select 1 from jsonb_array_elements(d) e where e ->> 'said' like '%other thread%') then
    raise exception 'the day returned a turn from another thread: %', d;
  end if;
  if exists (select 1 from jsonb_array_elements(d) e where e ->> 'said' like '%yesterday%') then
    raise exception 'the day returned yesterday''s turn: %', d;
  end if;
  if exists (select 1 from jsonb_array_elements(d) e where e ->> 'said' like 'What did I tell you%') then
    raise exception 'the day returned the question itself: %', d;
  end if;

  -- 2. Recall: tell, draft and today are in no single turn; draft alone is in the 30-hour-old one.
  r := app.recall_conversation(a, c_now, 'What did I tell you about drafts today?', 5);
  if not exists (select 1 from jsonb_array_elements(r) e where e ->> 'said' = 'Draft the agenda for yesterday.') then
    raise exception 'recall did not reach the older turn on some of the words: %', r;
  end if;
  if exists (select 1 from jsonb_array_elements(r) e where e ->> 'said' like '%other thread%') then
    raise exception 'recall returned a turn from another thread: %', r;
  end if;
  raise notice 'PASS 14-said-earlier-today';
end $t$;
rollback;
