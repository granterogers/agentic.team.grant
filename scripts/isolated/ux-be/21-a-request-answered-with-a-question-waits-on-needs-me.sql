-- Proof for 1160 (#300, #292): a request the office answered with a question waits on Needs me, and an offered to-do is
-- made by a yes.
--
-- #300
-- 1. A direct command answered with a question, with nothing done: ONE item is raised (a second raise adds nothing), on
--    Needs me, continuing work, and the reply that asked is not given buttons bound to it.
-- 2. He writes again in the same conversation: the item closes itself. A message in another chat closes nothing.
-- 3. An effect lands in the family (a task on the job): the item closes itself.
-- 4. "Leave it" closes it through hq_answer_blocker and does nothing else.
-- Controls, each raising nothing: a question-intent turn answered with a question; a turn that acted (a task exists); a
-- greeting (no routing decision); a harness job; an actionable turn whose answer reports rather than asks.
-- #292
-- 5. An offered to-do answered "Yes, do it" is filed once, through task_add, with its date and the question's job; a
--    second answer is "already". "No, leave it" files nothing.
-- Before 1160 none of these functions exist, so this proof fails on a database without it. Local replica only; rolls back.
\set ON_ERROR_STOP on
begin;

-- One turn: his message, the job it made, and the routing decision (or none, for a greeting).
create function pg_temp.turn(a uuid, p uuid, chat text, said text, intent text, harness boolean default false)
returns uuid
language plpgsql
as $f$
declare
  c uuid;
  j uuid;
begin
  insert into public.inbound_commands (office_id, project_id, origin_channel, origin_ref, actor, instruction, dedupe_key)
    values (a, p, 'telegram', chat || ':' || substr(md5(random()::text), 1, 8), 'grant', said,
            'telegram:message:zz1160' || substr(md5(random()::text), 1, 12))
    returning command_id into c;
  insert into public.jobs (office_id, correlation_id, project_id, idempotency_key, kind, requested_by, pinned_config)
    values (a, gen_random_uuid(), p, 'zz1160-' || gen_random_uuid(), 'office.instruction', 'grant',
            jsonb_build_object('instruction', said, 'command_id', c)
              || case when harness then jsonb_build_object('origin_namespace', 'verify') else '{}'::jsonb end)
    returning job_id into j;
  update public.inbound_commands set job_id = j where command_id = c;
  if intent is not null then
    insert into public.routing_decisions (job_id, intent_class, confident, intent_reason, subject_terms,
                                          duplicate_resolution, roster_reason)
      values (j, intent, true, 'zz1160', array['zz1160'], 'none_found', 'the chief of staff answers it herself');
  end if;
  return j;
end
$f$;

do $t$
declare
  a uuid := (select office_id from public.offices where kind = 'person' order by created_at limit 1);
  p uuid;
  j1 uuid;
  j2 uuid;
  j3 uuid;
  b1 uuid;
  b2 uuid;
  b3 uuid;
  jo uuid;
  offer uuid;
  offer_no uuid;
  r jsonb;
  n int;
  asks constant text := 'I can book it, but which venue did you mean, the Hartley or the Grange?';
begin
  p := app.unnamed_project(a);

  -- 1. raised once, on Needs me, continuing, and never the reply's own buttons
  j1 := pg_temp.turn(a, p, 'zz1160chatA', 'book the venue for the launch', 'direct_command');
  b1 := app.raise_unanswered_request(j1, asks);
  if b1 is null then
    raise exception 'a direct command answered with a question, with nothing done, raised nothing';
  end if;
  if app.raise_unanswered_request(j1, asks) is not null then
    raise exception 'a second raise for the same job added a second item';
  end if;
  if (select count(*) from public.blockers where job_id = j1) <> 1 then
    raise exception 'the job has % items, expected one', (select count(*) from public.blockers where job_id = j1);
  end if;
  if not exists (select 1 from app.needs_me_in(a) x where x.blocker_id = b1 and x.work_can_continue
                    and x.approval_options = array['Leave it']
                    and x.requested_action like 'Waiting on your answer: %the Hartley or the Grange?') then
    raise exception 'the item is not on Needs me as a continuing question that asks it: %',
      (select row_to_json(x) from app.needs_me_in(a) x where x.blocker_id = b1);
  end if;
  if app.open_approval_for_job(j1) is not null then
    raise exception 'the reply that asked would be given buttons bound to its own item';
  end if;

  -- 2. the next message in the same conversation closes it; one in another chat closes nothing
  j2 := pg_temp.turn(a, p, 'zz1160chatB', 'send the deck to the printers', 'assignment');
  b2 := app.raise_unanswered_request(j2, 'Which printers - the usual ones or the new place?');
  if b2 is null then
    raise exception 'an assignment answered with a question, with nothing done, raised nothing';
  end if;
  perform pg_temp.turn(a, p, 'zz1160chatC', 'something else entirely', 'direct_command');
  if (select state from public.blockers where blocker_id = b2) <> 'open' then
    raise exception 'a message in another chat closed the item';
  end if;
  perform pg_temp.turn(a, p, 'zz1160chatA', 'the Hartley', 'direct_command');
  if (select state from public.blockers where blocker_id = b1) <> 'resolved' then
    raise exception 'the next message in the same conversation did not close the item';
  end if;

  -- 3. an effect landing in the family closes it
  insert into public.tasks (office_id, project_id, title, job_id, added_by)
    values (a, p, 'Send the deck zz1160', j2, 'the office');
  if (select state from public.blockers where blocker_id = b2) <> 'resolved' then
    raise exception 'a task on the job did not close the item';
  end if;

  -- 4. "Leave it" closes it and does nothing else
  j3 := pg_temp.turn(a, p, 'zz1160chatD', 'chase the insurer', 'direct_command');
  b3 := app.raise_unanswered_request(j3, 'Do you mean the van insurance or the building cover?');
  r := app.hq_answer_blocker(a, b3, 'Leave it', 'grant');
  if (r ->> 'ok')::boolean is not true or (select state from public.blockers where blocker_id = b3) <> 'resolved' then
    raise exception '"Leave it" did not close the item: %', r;
  end if;
  if exists (select 1 from public.tasks where job_id = j3) or exists (select 1 from public.jobs where parent_job_id = j3) then
    raise exception '"Leave it" started or filed something';
  end if;

  -- Controls: none of these raises anything.
  jo := pg_temp.turn(a, p, 'zz1160chatE', 'what time is the launch', 'question');
  if app.raise_unanswered_request(jo, 'Do you mean the soft launch or the public one?') is not null then
    raise exception 'control: a question answered with a question raised an item';
  end if;
  jo := pg_temp.turn(a, p, 'zz1160chatF', 'add a to-do to ring the venue', 'direct_command');
  insert into public.tasks (office_id, project_id, title, job_id, added_by) values (a, p, 'Ring the venue zz1160', jo, 'the office');
  if app.raise_unanswered_request(jo, 'Done. Anything else?') is not null then
    raise exception 'control: a turn that acted raised an item';
  end if;
  jo := pg_temp.turn(a, p, 'zz1160chatG', 'hi', null);
  if app.raise_unanswered_request(jo, 'Hi Grant, what do you need?') is not null then
    raise exception 'control: a greeting raised an item';
  end if;
  jo := pg_temp.turn(a, p, 'zz1160chatH', 'book the venue for the launch', 'direct_command', true);
  if app.raise_unanswered_request(jo, asks) is not null then
    raise exception 'control: a harness job raised an item';
  end if;
  jo := pg_temp.turn(a, p, 'zz1160chatI', 'book the venue for the launch', 'direct_command');
  if app.raise_unanswered_request(jo, 'I could not book it: the venue has no free dates in March.') is not null then
    raise exception 'control: an answer that reports raised an item';
  end if;

  -- 5. #292: an offered to-do is made by a yes, once; a no makes nothing
  jo := pg_temp.turn(a, p, 'zz1160chatJ', 'the funding officer is going to want that paperwork before the tenth', 'thought');
  insert into public.blockers (office_id, project_id, job_id, requested_action, why_needed, consequences_of_delay,
                               approval_options, originating_agent, work_can_continue, on_answer, action_fingerprint,
                               decline_option)
    values (a, p, jo, 'Shall I make that a to-do: send the funding officer the paperwork, due the 10th?',
            'You mentioned it and nothing has been filed.', 'Nothing. Until you answer, no to-do is made.',
            array['Yes, do it', 'No, leave it'], 'Claire', true,
            jsonb_build_object('kind', 'todo.offer', 'option', 'Yes, do it', 'also', '[]'::jsonb,
                               'payloads', jsonb_build_array(jsonb_build_object(
                                 'title', 'Send the funding officer the paperwork zz1160', 'due_on', '2026-12-10'))),
            'todo.offer', 'No, leave it')
    returning blocker_id into offer;
  r := app.hq_answer_blocker(a, offer, 'Yes, do it', 'grant');
  if (r ->> 'ok')::boolean is not true then
    raise exception 'the yes was refused: %', r;
  end if;
  select count(*) into n from public.tasks
   where office_id = a and job_id = jo and title = 'Send the funding officer the paperwork zz1160' and due_on = date '2026-12-10';
  if n <> 1 then
    raise exception 'the yes filed % to-dos with the offered title and date, expected one', n;
  end if;
  r := app.hq_answer_blocker(a, offer, 'Yes, do it', 'grant');
  if (r ->> 'already')::boolean is not true
     or (select count(*) from public.tasks where job_id = jo) <> 1 then
    raise exception 'a second yes was not "already", or filed again: %', r;
  end if;

  jo := pg_temp.turn(a, p, 'zz1160chatK', 'we still owe the board the report and the tenth is coming up', 'thought');
  insert into public.blockers (office_id, project_id, job_id, requested_action, why_needed, consequences_of_delay,
                               approval_options, originating_agent, work_can_continue, on_answer, action_fingerprint,
                               decline_option)
    values (a, p, jo, 'Shall I make that a to-do: send the board the report, due the 10th?',
            'You mentioned it and nothing has been filed.', 'Nothing. Until you answer, no to-do is made.',
            array['Yes, do it', 'No, leave it'], 'Claire', true,
            jsonb_build_object('kind', 'todo.offer', 'option', 'Yes, do it', 'also', '[]'::jsonb,
                               'payloads', jsonb_build_array(jsonb_build_object('title', 'Send the board the report zz1160'))),
            'todo.offer', 'No, leave it')
    returning blocker_id into offer_no;
  r := app.hq_answer_blocker(a, offer_no, 'No, leave it', 'grant');
  if (r ->> 'ok')::boolean is not true or exists (select 1 from public.tasks where job_id = jo) then
    raise exception 'a no was refused, or filed a to-do: %', r;
  end if;
  if exists (select 1 from public.jobs where parent_job_id = jo) then
    raise exception 'an answer to an offer started a child job';
  end if;

  raise notice 'PASS 21-a-request-answered-with-a-question-waits-on-needs-me';
end $t$;
rollback;
