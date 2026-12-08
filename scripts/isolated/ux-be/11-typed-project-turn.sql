-- Proof for 1148 (Team HQ QA F43, F50, F38, F32): a turn typed in a project goes to the team; a spoken turn and an
-- office-level typed turn keep the quick answer; the conversation record's said rows carry the job they started.
-- Local replica only; rolls back.
\set ON_ERROR_STOP on
begin;
do $t$
declare
  a uuid := (select office_id from public.offices where kind = 'person' limit 1);
  p uuid;
  u uuid;
  c_typed uuid; c_spoken uuid; c_office uuid; c_now uuid;
  h jsonb;
begin
  insert into public.projects (office_id, slug, name) values (a, 'zz-1148', 'Typed turns') returning project_id into p;
  select project_id into u from public.projects where office_id = a and slug = 'unnamed';
  if u is null then
    insert into public.projects (office_id, slug, name) values (a, 'unnamed', 'Unnamed') returning project_id into u;
  end if;

  insert into public.inbound_commands (origin_channel, origin_ref, actor, instruction, dedupe_key, project_id, office_id, synthetic)
    values ('teamhq', 'zz1148:typed', 'grant', 'what is everyone working on', 'verify:zz:typed', p, a, true)
    returning command_id into c_typed;
  insert into public.inbound_commands (origin_channel, origin_ref, actor, instruction, dedupe_key, project_id, office_id, synthetic)
    values ('voice', 'zz1148:spoken', 'grant', 'what is everyone working on', 'verify:zz:spoken', p, a, true)
    returning command_id into c_spoken;
  insert into public.inbound_commands (origin_channel, origin_ref, actor, instruction, dedupe_key, project_id, office_id, synthetic)
    values ('teamhq', 'zz1148:office', 'grant', 'what is everyone working on', 'verify:zz:office', u, a, true)
    returning command_id into c_office;
  insert into public.inbound_commands (origin_channel, origin_ref, actor, instruction, dedupe_key, project_id, office_id, synthetic)
    values ('voice', 'zz1148:now', 'grant', 'what should I do right now', 'verify:zz:now', p, a, true)
    returning command_id into c_now;

  if app.voice_answer(a, c_typed) is not null then
    raise exception 'a turn typed in a project was answered from canned office state: %', app.voice_answer(a, c_typed);
  end if;
  if coalesce(app.voice_answer(a, c_spoken) ->> 'speak', '') = '' then
    raise exception 'the positive control: the same words spoken keep the quick answer';
  end if;
  if coalesce(app.voice_answer(a, c_office) ->> 'speak', '') = '' then
    raise exception 'the positive control: the same words typed outside a project keep the quick answer';
  end if;
  if coalesce(app.voice_answer(a, c_now) ->> 'speak', '') like 'Nothing is in hand%' then
    raise exception '"right now" on its own still takes the queue branch';
  end if;

  h := app.conversation_history(a, p, 10);
  if jsonb_array_length(h) < 3 then raise exception 'the record lost said rows: %', h; end if;
  if exists (select 1 from jsonb_array_elements(h) r where r ->> 'kind' = 'said' and not (r ? 'job')) then
    raise exception 'a said row carries no job key';
  end if;
  raise notice 'PASS 11-typed-project-turn';
end $t$;
rollback;
