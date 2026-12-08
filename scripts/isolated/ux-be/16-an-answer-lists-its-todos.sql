-- Proof for 1155 (QA W1c): each answer in the chat record carries the to-dos its job made, read from the store.
--
-- 1. A turn whose job made two to-dos: its answer in app.conversation_history lists both, with title, state, date and
--    project, in the order they were made.
-- 2. A cancelled to-do still shows, as cancelled, so the chip can say it was undone.
-- Controls: an answer whose job made nothing has an empty list; a to-do in the same project that no turn made is listed
-- under no answer. Local replica only; rolls back.
\set ON_ERROR_STOP on
begin;
-- Through the real door, as approver-identity and cancelled-owes-a-word do: the chat record leaves out synthetic work.
set local application_name = 'PostgREST 14.5';
do $t$
declare
  a uuid := (select office_id from public.offices where kind = 'person' limit 1);
  p uuid;
  c1 uuid; c2 uuid;
  j1 uuid; j2 uuid;
  t2 uuid;
  rows jsonb;
  mine jsonb;
  none jsonb;
begin
  p := app.unnamed_project(a);
  insert into public.inbound_commands (office_id, project_id, origin_channel, origin_ref, actor, subject, instruction, dedupe_key)
    values (a, p, 'teamhq', 'zz1155chat:a', 'grant', 'grant', 'Add these: book the venue; pay the deposit', 'teamhq:zz:1155.a')
    returning command_id into c1;
  j1 := (app.enqueue_inbound(c1) ->> 'job_id')::uuid;
  insert into public.inbound_commands (office_id, project_id, origin_channel, origin_ref, actor, subject, instruction, dedupe_key)
    values (a, p, 'teamhq', 'zz1155chat:b', 'grant', 'grant', 'What is late?', 'teamhq:zz:1155.b')
    returning command_id into c2;
  j2 := (app.enqueue_inbound(c2) ->> 'job_id')::uuid;
  if j1 is null or j2 is null then
    raise exception 'setup: the two turns were not queued';
  end if;
  update public.jobs set project_id = p where job_id in (j1, j2);

  insert into public.tasks (title, added_by, job_id, office_id, project_id, due_on, created_at)
    values ('Book the venue zz1155', 'the office', j1, a, p, null, now() - interval '2 seconds');
  insert into public.tasks (title, added_by, job_id, office_id, project_id, due_on, created_at)
    values ('Pay the deposit zz1155', 'the office', j1, a, p, date '2026-12-28', now() - interval '1 second')
    returning task_id into t2;
  -- A to-do in the same project that no turn made (added on the page): listed under no answer.
  insert into public.tasks (title, added_by, job_id, office_id, project_id)
    values ('Added on the page zz1155', 'grant', null, a, p);
  update public.tasks set state = 'cancelled' where task_id = t2;

  insert into public.outputs (job_id, staff_id, body, confidence, evidence)
    values (j1, (select staff_id from public.staff limit 1), 'Added 2 to-dos zz1155.', 'high', 'verified');
  insert into public.outputs (job_id, staff_id, body, confidence, evidence)
    values (j2, (select staff_id from public.staff limit 1), 'Nothing is late zz1155.', 'high', 'verified');

  rows := app.conversation_history(a, p, 200, null);
  mine := (select r -> 'changes' from jsonb_array_elements(rows) r
            where r ->> 'kind' = 'answered' and r ->> 'job' = j1::text);
  none := (select r -> 'changes' from jsonb_array_elements(rows) r
            where r ->> 'kind' = 'answered' and r ->> 'job' = j2::text);
  if mine is null or jsonb_array_length(mine) <> 2 then
    raise exception 'the answer did not list its two to-dos: %', mine;
  end if;
  if mine -> 0 ->> 'title' <> 'Book the venue zz1155' or mine -> 1 ->> 'title' <> 'Pay the deposit zz1155' then
    raise exception 'the to-dos are not listed in the order they were made: %', mine;
  end if;
  if mine -> 1 ->> 'due_on' <> '2026-12-28' or mine -> 1 ->> 'state' <> 'cancelled' then
    raise exception 'the second to-do does not carry its date and its cancelled state: %', mine -> 1;
  end if;
  if mine -> 0 ->> 'kind' <> 'todo' or coalesce(mine -> 0 ->> 'project', '') = '' then
    raise exception 'a chip needs its kind and its project slug: %', mine -> 0;
  end if;
  if none is null or jsonb_array_length(none) <> 0 then
    raise exception 'an answer whose job made nothing listed something: %', none;
  end if;
  raise notice 'PASS 16-an-answer-lists-its-todos';
end $t$;
rollback;
