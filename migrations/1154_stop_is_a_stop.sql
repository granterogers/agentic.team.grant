-- 1154 - "stop" is a stop (QA handoff of 7 December 2026, F55)
--
-- "Stop." sent 12 seconds after a request was queued like any other message and was answered 40 seconds later with
-- "To move forward, I need you to tell me which project you'd like to add...": the request it was meant to stop ran
-- anyway, and the stop waited behind it. Two reasons, both here:
--
--   1. A stop was only ever read by the worker, so it queued behind the very turn it was meant to stop.
--   2. app.stop_conversation_work stops the work a conversation HANDED ON (its child jobs), deliberately never a turn
--      itself; a turn still queued or running was not stoppable from the chat at all.
--
-- app.stop_if_asked is asked by the voice door (Team HQ's typed chat and speech) BEFORE anything is queued. When the
-- message is a bare stop ("stop", "cancel that", "stop everything"), it cancels this chat's turns from the last hour
-- that can still be cancelled, and the work they handed on, and returns the sentence to say at once. Anything else
-- returns null and the message goes on exactly as before. The decision is here, in the canonical layer; the door only
-- asks (§5).
--
-- And app.turn_status says 'stopped' for a turn that was cancelled, so the chat's waiting line can say so instead of
-- "The team finished this without writing an answer here".

create or replace function app.stop_if_asked(p_office uuid, p_command_id uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_catalog'
as $function$
declare
  c        record;
  said     text;
  v_job    uuid;
  v_turns  integer := 0;
  v_work   jsonb;
  v_refused integer := 0;
  v_n      integer;
begin
  perform app.require_office(p_office);
  select * into c from public.inbound_commands where command_id = p_command_id and office_id = p_office;
  if not found then
    return null;
  end if;
  said := btrim(coalesce(c.transcript, c.instruction, ''));
  if said !~* '^(?:ok(?:ay)?[,.]?\s+|no[,.]?\s+|wait[,.]?\s+)?(?:please\s+)?(?:stop|cancel|halt|abort)(?:\s+(?:that|it|this|everything|all\s+of\s+it|all|now|please|working|the\s+request|right\s+now))*\s*[.!]*$' then
    return null;
  end if;

  -- 1. The turns of THIS chat (same channel, same chat, same person) from the last hour that can still be cancelled.
  for v_job in
    select j.job_id
      from public.inbound_commands t
      join public.jobs j on j.job_id = t.job_id and j.office_id = p_office
     where t.office_id = p_office
       and t.origin_channel = c.origin_channel
       and split_part(t.origin_ref, ':', 1) = split_part(c.origin_ref, ':', 1)
       and coalesce(t.subject, t.actor) = coalesce(c.subject, c.actor)
       and t.command_id <> c.command_id
       and t.received_at >= c.received_at - interval '1 hour'
       and t.received_at <= c.received_at
       and app.job_is_stoppable(j.state)
  loop
    begin
      update public.jobs
         set state = 'cancelled', finished_at = app.now_utc(),
             state_reason = left('you asked me to stop: ' || said, 500)
       where job_id = v_job and office_id = p_office;
      v_turns := v_turns + 1;
    exception when others then
      v_refused := v_refused + 1;
    end;
  end loop;

  -- 2. And whatever those turns, and the rest of this chat's last hour, handed on.
  v_work := app.stop_conversation_work(p_office, p_command_id, 'you asked me to stop: ' || said, interval '1 hour');
  v_n := v_turns + coalesce((v_work ->> 'stopped')::int, 0);
  v_refused := v_refused + coalesce((v_work ->> 'could_not')::int, 0);

  return jsonb_build_object(
    'kind', 'stop',
    'stopped', v_n,
    'could_not', v_refused,
    'speak',
      case
        when v_n = 0 and v_refused = 0 then
          'There was nothing still waiting or running in this chat, so nothing was stopped. Nothing was changed.'
        when v_n = 1 then
          'Stopped. The request that was still waiting or running in this chat is off now, and nothing more will be done on it.'
        when v_n > 1 then
          format('Stopped. %s pieces of work that were still waiting or running in this chat are off now, and nothing more will be done on them.', v_n)
        else ''
      end
      || case
           when v_refused = 0 then ''
           when v_refused = 1 then ' One was already being written up, so it may still finish.'
           else format(' %s were already being written up, so they may still finish.', v_refused)
         end);
end;
$function$;

revoke all on function app.stop_if_asked(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function public.stop_if_asked(p_office uuid, p_command_id uuid)
 returns jsonb
 language sql
 security definer
 set search_path to 'public', 'pg_catalog'
as $f$ select app.stop_if_asked(p_office, p_command_id) $f$;
revoke all on function public.stop_if_asked(uuid, uuid) from public, anon, authenticated;
grant execute on function public.stop_if_asked(uuid, uuid) to service_role;

comment on function public.stop_if_asked(uuid, uuid) is
  'A bare "stop" in a chat cancels that chat''s turns from the last hour that can still be cancelled, and the work they handed on, and returns what to say (1154, QA F55). Null for any other message. The command must be the office''s own.';

-- turn_status: a cancelled turn is 'stopped', not 'done' (the 1121 pattern: one line that must appear exactly once).
do $m$
declare
  v text;
  hits int;
  old_line constant text := E'           when v_root.state = \'failed\' then \'failed\'';
  new_line constant text := E'           when v_root.state = \'failed\' then \'failed\'\n'
    || E'           when v_root.state = \'cancelled\' then \'stopped\' -- 1154 (F55)';
begin
  v := pg_get_functiondef('app.turn_status(uuid,uuid)'::regprocedure);
  if position('1154 (F55)' in v) > 0 then
    return;
  end if;
  hits := (length(v) - length(replace(v, old_line, ''))) / length(old_line);
  if hits <> 1 then
    raise exception 'app.turn_status: the failed-state line was found % times, expected once', hits;
  end if;
  execute replace(v, old_line, new_line);
end
$m$;
