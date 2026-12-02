-- 1130 — the same words, sent again while the first is still going out, are that one command (2 December 2026)
--
-- B4-28: a triple press filed three commands and made three to-dos. The browser now holds a second identical send while the
-- first is going out (web/studio/chat.js), but anything else that posts twice (a second tab, an old page, a retry that
-- names a new message id) still reached the office as several commands, because the office treated the same words under two
-- message ids as two commands.
--
-- Now the office makes the browser's rule its own. A plain message from the SAME person, in the SAME office, project and
-- channel, with the SAME words, arriving within three seconds of one the office has not yet acknowledged (no job, not
-- processed), is not filed: it is that earlier command, and the caller answers with it. Only the two dashboard channels are
-- covered ('teamhq', typed; 'voice'): Telegram and Slack number their own deliveries and keep their own dedupe keys.
-- `say_in_project` files and acknowledges in one transaction, so it has no "going out" moment of its own; it is covered
-- when its words echo a typed message the voice route is still sending.
--
-- What stays two commands, and is proven so (scripts/isolated/e2e-convergence.ts, H1, and ux-be/09-echo-is-one-command):
--   * the same words sent again once the first has been answered or has its job (a person meaning it twice);
--   * the same words from another person, in another project, or on another channel;
--   * anything after three seconds.
-- A replay of the SAME message id is unchanged (1048): its key conflicts, as before.
--
-- Concurrency: the check holds a transaction advisory lock on (office, person, channel, project, words), so three posts
-- landing together are serialised and the second and third see the first. The first insert's own transaction ends at once
-- (one PostgREST insert), so the lock is held for milliseconds. The lookup uses inbound_commands_by_project.

begin;

/* The command these words already made: the newest identical one in the last ten seconds, for a caller whose insert was
   absorbed. Ten, not three, so a slow caller still finds the command the trigger matched a moment ago. */
create or replace function app.echoed_command(
  p_office uuid, p_actor text, p_channel text, p_project uuid, p_instruction text
)
returns uuid
language sql
volatile
security definer
set search_path to ''
as $$
  select c.command_id
    from public.inbound_commands c
   where c.project_id = coalesce(p_project, app.unnamed_project(p_office))
     and c.office_id = p_office
     and c.actor = p_actor
     and c.origin_channel = p_channel
     and c.instruction = p_instruction
     and c.received_at >= now() - interval '10 seconds'
   order by c.received_at desc, c.command_id
   limit 1
$$;

create or replace function public.echoed_command(
  p_office uuid, p_actor text, p_channel text, p_project uuid, p_instruction text
)
returns uuid
language sql
volatile
security definer
set search_path to ''
as $$ select app.echoed_command(p_office, p_actor, p_channel, p_project, p_instruction) $$;

revoke all on function app.echoed_command(uuid, text, text, uuid, text) from public, anon, authenticated;
revoke all on function public.echoed_command(uuid, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.echoed_command(uuid, text, text, uuid, text) to service_role;

create or replace function app.an_echo_is_the_command_it_echoes()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  /*
    Only a plain message is ever absorbed: what a person types or says, carrying no job, pairing, callback or compensation.
    A row carrying any of those is a different act whose own checks must run (office-ownership refuses A's command on B's
    job; absorbing it would turn that refusal into a silent no-op). The trigger is also named to run LAST among the BEFORE
    triggers, so every earlier one has had its say.
  */
  if new.origin_channel not in ('teamhq', 'voice') or new.instruction is null or new.office_id is null
     or new.project_id is null or length(new.instruction) > 4000
     or new.job_id is not null or new.paired_with is not null or new.callback_action is not null
     or new.compensates_event_id is not null or new.voice_file_id is not null then
    return new;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    pg_catalog.concat_ws('|', 'echo', new.office_id, new.actor, new.origin_channel, new.project_id, new.instruction), 0));
  if exists (
    select 1
      from public.inbound_commands c
     where c.project_id = new.project_id
       and c.office_id = new.office_id
       and c.actor = new.actor
       and c.origin_channel = new.origin_channel
       and c.instruction = new.instruction
       and c.received_at >= pg_catalog.now() - interval '3 seconds'
       -- Still going out: the office has not acknowledged it (no job, not processed). Read after the lock, so a post that
       -- waited sees the one it waited for. Not a clock comparison: proofs move app.now_utc, which stamps processed_at.
       and c.job_id is null
       and c.processed_at is null
       and c.dedupe_key is distinct from new.dedupe_key
  ) then
    return null;
  end if;
  return new;
end
$$;

revoke all on function app.an_echo_is_the_command_it_echoes() from public, anon, authenticated;

-- Named to fire LAST among the BEFORE INSERT triggers (they fire in name order): after a0_project_default, so the project
-- compared is the one the row will carry, and after every check that can refuse the row.
drop trigger if exists z9_an_echo_is_the_command_it_echoes on public.inbound_commands;
create trigger z9_an_echo_is_the_command_it_echoes
  before insert on public.inbound_commands
  for each row execute function app.an_echo_is_the_command_it_echoes();

-- say_in_project (1048) answers an absorbed insert with the command it echoed. Otherwise unchanged.
create or replace function app.say_in_project(
  p_office uuid,
  p_project_id uuid,
  p_text text,
  p_addressed_to text default null::text,
  p_addressed_also text[] default '{}'::text[],
  p_by text default null::text,
  p_message_id text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare
  v_said     text := nullif(btrim(coalesce(p_text, '')), '');
  v_to       text := nullif(btrim(coalesce(p_addressed_to, '')), '');
  v_also     text[];
  v_asked    text[] := coalesce(p_addressed_also, '{}');
  v_dropped  text[] := '{}';
  v_key      text;
  v_command  uuid;
  v_queued   jsonb;
  v_refusal  text;
  v_already  boolean := false;
begin
  perform app.require_office(p_office);
  -- The project first, inside the office: a project of another office and one that does not exist answer
  -- alike, whoever is asking.
  if p_project_id is null
     or not exists (select 1 from public.projects where project_id = p_project_id and office_id = p_office) then
    return jsonb_build_object('ok', false, 'error', 'no such project');
  end if;

  p_by := coalesce(nullif(btrim(p_by), ''), app.office_actor(p_office));
  -- 0618: who may say something WHERE: a test principal speaks only in a fixture project.
  v_refusal := app.authority_refusal(p_by, null, p_project_id);
  if v_refusal is not null then
    return jsonb_build_object('ok', false, 'error', v_refusal);
  end if;

  if v_said is null then
    return jsonb_build_object('ok', false, 'error', 'there is nothing to say');
  end if;

  /*
    Who was asked and could not be found, gathered BEFORE anything is dropped.

    The old version returned a single `addressee_dropped`. A composer that
    quietly ignores who you picked is worse than one that says it could not
    find them, and with a selection there can be more than one - so it is a
    list now, and it names every one.
  */
  select coalesce(array_agg(t.slug order by t.slug), '{}')
    into v_dropped
    from unnest(array_remove(array_append(v_asked, v_to), null)) as t(slug)
   where not exists (select 1 from public.staff s where s.slug = t.slug and s.active);

  if v_to is not null
     and not exists (select 1 from public.staff where slug = v_to and active) then
    v_to := null;
  end if;

  /*
    Everybody real that Grant picked, minus whoever is answering.

    If he picked three and named no answerer, the FIRST becomes the answerer
    and the rest are convened - because somebody has to speak, and choosing
    for him here is better than a reply attributed to nobody.
  */
  select coalesce(array_agg(distinct s.slug order by s.slug), '{}')
    into v_also
    from unnest(v_asked) as t(slug)
    join public.staff s on s.slug = t.slug and s.active;

  if v_to is null and cardinality(v_also) > 0 then
    v_to := v_also[1];
  end if;
  v_also := array_remove(v_also, v_to);

  if p_message_id is not null and p_message_id ~ '^[A-Za-z0-9_-]{8,64}$' then
    -- Named by the page: the same message again is the same key. Scoped to office, speaker and project.
    v_key := 'teamhq:message:' || md5(
      p_office::text || '|' || btrim(p_by) || '|' || p_project_id::text || '|' || p_message_id);
  else
    v_key := 'teamhq:message:' || replace(gen_random_uuid()::text, '-', '');
  end if;

  insert into public.inbound_commands
    (office_id, origin_channel, origin_ref, actor, instruction, addressed_to, addressed_also,
     dedupe_key, project_id, context)
  values (p_office, 'teamhq', v_key, btrim(p_by), v_said, v_to, v_also, v_key, p_project_id,
          jsonb_build_object('project_id', p_project_id))
  on conflict (dedupe_key) do nothing
  returning command_id into v_command;

  if v_command is null then
    -- A replay: the command that key already names, in this office. Never another office's (the key carries it).
    select c.command_id into v_command
      from public.inbound_commands c
     where c.dedupe_key = v_key and c.office_id = p_office;
    v_already := true;
    -- 1130: no row and no key of its own means the insert was an echo of these words, still going out; it is that command.
    if v_command is null then
      v_command := app.echoed_command(p_office, btrim(p_by), 'teamhq', p_project_id, v_said);
    end if;
    if v_command is null then
      return jsonb_build_object('ok', false, 'error', 'could not record what you said');
    end if;
  end if;

  -- Idempotent: a command already turned into work answers with its job.
  v_queued := app.enqueue_inbound(v_command);

  return jsonb_build_object(
    'ok', true,
    'command', v_command,
    'job', v_queued->>'job_id',
    'project', p_project_id,
    'addressed_to', v_to,
    'addressed_also', to_jsonb(v_also),
    -- Named rather than silent, and all of them rather than the first.
    'addressee_dropped', to_jsonb(v_dropped),
    'replayed', v_already);
end;
$function$;

commit;
