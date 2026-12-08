-- Proof for 1152 (QA F50): a spoken or office-level turn of more than one sentence is not a quick question. "This is a
-- QA test project. What's left before move day?" was answered with every project name in the office. The same question
-- asked on its own keeps the quick answer (the positive control). Local replica only; rolls back.
\set ON_ERROR_STOP on
begin;
do $t$
declare
  a uuid := (select office_id from public.offices where kind = 'person' limit 1);
  u uuid;
  c_two uuid; c_one uuid; c_queue uuid;
begin
  select project_id into u from public.projects where office_id = a and slug = 'unnamed';
  if u is null then
    insert into public.projects (office_id, slug, name) values (a, 'unnamed', 'Unnamed') returning project_id into u;
  end if;
  insert into public.inbound_commands (origin_channel, origin_ref, actor, instruction, dedupe_key, project_id, office_id, synthetic)
    values ('voice', 'zz1152:two', 'grant', 'This is a QA test project. What projects have I got?', 'verify:zz:two', u, a, true)
    returning command_id into c_two;
  insert into public.inbound_commands (origin_channel, origin_ref, actor, instruction, dedupe_key, project_id, office_id, synthetic)
    values ('voice', 'zz1152:one', 'grant', 'What projects have I got?', 'verify:zz:one', u, a, true)
    returning command_id into c_one;
  insert into public.inbound_commands (origin_channel, origin_ref, actor, instruction, dedupe_key, project_id, office_id, synthetic)
    values ('teamhq', 'zz1152:queue', 'grant', 'Thanks for that. What is everyone working on?', 'verify:zz:queue', u, a, true)
    returning command_id into c_queue;

  if app.voice_answer(a, c_two) is not null then
    raise exception 'a two-sentence turn took a quick answer: %', app.voice_answer(a, c_two);
  end if;
  if app.voice_answer(a, c_queue) is not null then
    raise exception 'a two-sentence office-level typed turn took the queue answer: %', app.voice_answer(a, c_queue);
  end if;
  if coalesce(app.voice_answer(a, c_one) ->> 'speak', '') = '' then
    raise exception 'the positive control: the question on its own keeps the quick answer';
  end if;
  raise notice 'PASS 13-one-sentence-quick-answer';
end $t$;
rollback;
