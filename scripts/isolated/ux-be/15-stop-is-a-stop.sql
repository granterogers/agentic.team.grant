-- Proof for 1154 (QA F55): "Stop." stops the request still queued in this chat, at once.
--
-- 1. A turn queued in a chat, then "Stop." in the same chat: app.stop_if_asked cancels that turn and says so.
-- 2. app.turn_status reports the cancelled turn as 'stopped'.
-- Controls: a queued turn in ANOTHER chat is untouched; "Stop sending me updates every hour" is not a stop (null);
-- a stop with nothing running says nothing was stopped. Local replica only; rolls back.
\set ON_ERROR_STOP on
begin;
do $t$
declare
  a uuid := (select office_id from public.offices where kind = 'person' limit 1);
  c_req uuid; c_other uuid; c_stop uuid; c_rule uuid; c_again uuid;
  j_req uuid; j_other uuid;
  r jsonb;
begin
  insert into public.inbound_commands (office_id, project_id, origin_channel, origin_ref, actor, subject, instruction, dedupe_key)
    values (a, app.unnamed_project(a), 'teamhq', 'zz1154chat:a', 'grant', 'grant', 'Add a to-do to book the van', 'teamhq:zz:1154.a')
    returning command_id into c_req;
  j_req := (app.enqueue_inbound(c_req) ->> 'job_id')::uuid;
  insert into public.inbound_commands (office_id, project_id, origin_channel, origin_ref, actor, subject, instruction, dedupe_key)
    values (a, app.unnamed_project(a), 'teamhq', 'zz1154other:a', 'grant', 'grant', 'Draft the caterer note', 'teamhq:zz:1154.o')
    returning command_id into c_other;
  j_other := (app.enqueue_inbound(c_other) ->> 'job_id')::uuid;
  if j_req is null or j_other is null then
    raise exception 'setup: the two turns were not queued';
  end if;

  insert into public.inbound_commands (office_id, project_id, origin_channel, origin_ref, actor, subject, instruction, dedupe_key, received_at)
    values (a, app.unnamed_project(a), 'teamhq', 'zz1154chat:b', 'grant', 'grant', 'Stop.', 'teamhq:zz:1154.b', now() + interval '1 second')
    returning command_id into c_stop;
  r := app.stop_if_asked(a, c_stop);
  if r is null or (r ->> 'stopped')::int <> 1 or r ->> 'speak' not like 'Stopped.%' then
    raise exception '"Stop." did not stop the queued turn: %', r;
  end if;
  if (select state::text from public.jobs where job_id = j_req) <> 'cancelled' then
    raise exception 'the queued turn is still %', (select state from public.jobs where job_id = j_req);
  end if;
  if app.turn_status(a, j_req) ->> 'state' <> 'stopped' then
    raise exception 'turn_status did not say stopped: %', app.turn_status(a, j_req);
  end if;
  if (select state::text from public.jobs where job_id = j_other) = 'cancelled' then
    raise exception 'a turn in another chat was stopped';
  end if;

  insert into public.inbound_commands (office_id, project_id, origin_channel, origin_ref, actor, subject, instruction, dedupe_key, received_at)
    values (a, app.unnamed_project(a), 'teamhq', 'zz1154chat:c', 'grant', 'grant', 'Stop sending me updates every hour', 'teamhq:zz:1154.c', now() + interval '2 seconds')
    returning command_id into c_rule;
  if app.stop_if_asked(a, c_rule) is not null then
    raise exception 'a rule about updates was read as a stop';
  end if;

  insert into public.inbound_commands (office_id, project_id, origin_channel, origin_ref, actor, subject, instruction, dedupe_key, received_at)
    values (a, app.unnamed_project(a), 'teamhq', 'zz1154chat:d', 'grant', 'grant', 'cancel that', 'teamhq:zz:1154.d', now() + interval '3 seconds')
    returning command_id into c_again;
  r := app.stop_if_asked(a, c_again);
  if (r ->> 'stopped')::int <> 0 or r ->> 'speak' not like 'There was nothing still waiting or running%' then
    raise exception 'a stop with nothing running did not say so: %', r;
  end if;
  raise notice 'PASS 15-stop-is-a-stop';
end $t$;
rollback;
