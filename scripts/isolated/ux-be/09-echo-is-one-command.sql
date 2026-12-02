-- Proof for 1130: the same words sent again while the first is still going out are that one command. Local replica only;
-- rolls back. The concurrent case (three posts at once) is proven by ux-be/09-echo-concurrent.ts.
\set ON_ERROR_STOP on
begin;
set local application_name = 'PostgREST proof';
do $t$
declare
  a uuid := (select office_id from public.offices where kind = 'person' limit 1);
  who text;
  pa uuid; pa2 uuid;
  c1 uuid; c2 uuid; n int; r jsonb;
  w text := 'Add a to-do: ring the venue about the balcony';
begin
  who := app.office_actor(a);
  insert into public.projects (office_id, slug, name) values (a, 'zz-echo', 'Echo') returning project_id into pa;
  insert into public.projects (office_id, slug, name) values (a, 'zz-echo-2', 'Echo two') returning project_id into pa2;

  -- 1. The page posts it, and before the office has acknowledged it, posts it again under a new message id.
  insert into public.inbound_commands (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key, project_id)
    values (a, 'teamhq', 'h:1', who, w, 'voice:turn:s.e1', pa) returning command_id into c1;
  insert into public.inbound_commands (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key, project_id)
    values (a, 'teamhq', 'h:2', who, w, 'voice:turn:s.e2', pa) returning command_id into c2;
  if c2 is not null then raise exception 'the echo was filed as a second command'; end if;
  if (select count(*) from public.inbound_commands where instruction = w) <> 1 then raise exception 'one command for the echo'; end if;
  if app.echoed_command(a, who, 'teamhq', pa, w) is distinct from c1 then raise exception 'the echo is answered with the first command'; end if;
  if public.echoed_command(a, who, 'teamhq', null, 'nothing like it') is not null then raise exception 'other words echo nothing'; end if;

  -- 2. The office acknowledges the first (its job). The same words AFTER that are the person meaning it twice: two commands.
  perform app.enqueue_inbound(c1);
  insert into public.inbound_commands (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key, project_id)
    values (a, 'teamhq', 'h:3', who, w, 'voice:turn:s.e3', pa) returning command_id into c2;
  if c2 is null then raise exception 'after the acknowledgement the same words are a new command (H1)'; end if;

  -- 3. Not the same message: another person, another project, another channel, and Telegram, which numbers its own.
  insert into public.inbound_commands (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key, project_id)
    values (a, 'teamhq', 'h:4', who, 'second words', 'voice:turn:s.f1', pa);
  insert into public.inbound_commands (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key, project_id)
    values (a, 'teamhq', 'h:5', who || '-other', 'second words', 'voice:turn:s.f2', pa) returning command_id into c2;
  if c2 is null then raise exception 'another person is another command'; end if;
  insert into public.inbound_commands (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key, project_id)
    values (a, 'teamhq', 'h:6', who, 'second words', 'voice:turn:s.f3', pa2) returning command_id into c2;
  if c2 is null then raise exception 'another project is another command'; end if;
  insert into public.inbound_commands (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key, project_id)
    values (a, 'voice', 'h:7', who, 'second words', 'voice:turn:s.f4', pa) returning command_id into c2;
  if c2 is null then raise exception 'another channel is another command'; end if;
  insert into public.inbound_commands (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key, project_id, synthetic)
    values (a, 'telegram', '1:1', who, 'telegram words', 'telegram:update:zz1', pa, true);
  insert into public.inbound_commands (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key, project_id, synthetic)
    values (a, 'telegram', '1:2', who, 'telegram words', 'telegram:update:zz2', pa, true) returning command_id into c2;
  if c2 is null then raise exception 'telegram keeps its own numbering'; end if;

  -- 4. Older than three seconds, never acknowledged: a new command.
  insert into public.inbound_commands (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key, project_id, received_at)
    values (a, 'teamhq', 'h:8', who, 'old words', 'voice:turn:s.g1', pa, now() - interval '5 seconds');
  insert into public.inbound_commands (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key, project_id)
    values (a, 'teamhq', 'h:9', who, 'old words', 'voice:turn:s.g2', pa) returning command_id into c2;
  if c2 is null then raise exception 'after three seconds the same words are a new command'; end if;

  -- 5. The same message id replayed is unchanged (1048): its key conflicts and nothing new is filed.
  insert into public.inbound_commands (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key, project_id)
    values (a, 'teamhq', 'h:9', who, 'old words', 'voice:turn:s.g2', pa) on conflict (dedupe_key) do nothing;
  if (select count(*) from public.inbound_commands where instruction = 'old words') <> 2 then raise exception 'replay of one id'; end if;

  -- 6. say_in_project, absorbed by a typed message still going out, answers with that command rather than failing.
  insert into public.inbound_commands (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key, project_id)
    values (a, 'teamhq', 'h:10', who, 'third words', 'voice:turn:s.h1', pa) returning command_id into c1;
  r := app.say_in_project(a, pa, 'third words', null, '{}', who, 'msg-echo-0001');
  if (r ->> 'ok')::boolean is not true or (r ->> 'command')::uuid is distinct from c1 then raise exception 'say_in_project on an echo: %', r; end if;
  if (select count(*) from public.inbound_commands where instruction = 'third words') <> 1 then raise exception 'say_in_project filed a second'; end if;
  raise notice 'PASS 09-echo-is-one-command';
end $t$;
rollback;
