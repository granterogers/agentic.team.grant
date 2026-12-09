-- 1160 — a request the office answered with a question waits on Needs me (#300), and a to-do offered in a reply is
-- made by a yes (#292).
--
-- #300. WHAT WAS WRONG. Over 30 days of real traffic 57 turns ended with a question, and 49 had nothing canonically
-- pending: no blocker, so nothing on Needs me and nothing on the Governance page. Most of those are the office being
-- conversational and must stay off the page. The cut, measured at 5 turns in 30 days and approved by the owner, is three
-- canonical facts, with the prose used only as the last discriminator:
--
--   1. the intent was ACTIONABLE: the turn's routing decision is `direct_command` or `assignment` (he asked for
--      something to happen). A `question` answered with a question is a dialogue; a `thought` or `suggestion` met with
--      "shall I?" is politeness; a turn with no routing decision is usually a greeting.
--   2. NOTHING EXISTS in the correlation family: no task, no document, no blocker, no impediment. A turn that acted is
--      excluded whatever it says.
--   3. the answer ASKS: its last sentence ends with a question mark.
--
-- THE DESIGN, the 1049 pattern:
--   * the item is a BLOCKER with `work_can_continue = true`: Needs me is the surface he already reads, it is per office
--     and harness-filtered through the job, and a continuing blocker files no to-do (`blockers_make_a_task`);
--   * ONE per job, whatever raises it: a unique partial index on the open item, and a job that already had one (open or
--     not) is never raised again;
--   * it CLOSES ITSELF when he writes again in the same conversation (an AFTER INSERT trigger on inbound_commands,
--     threading exactly as app.conversation_before does) or when an effect lands in the family (AFTER INSERT triggers
--     on tasks, documents, blockers and job_impediments): the condition that raised it no longer holds;
--   * the answer is given in the conversation, so the only button is "Leave it", which closes the item and does
--     nothing else. It satisfies check:answerable by the START road (`on_answer` names `request.unanswered`, performed
--     in SQL by app.answer_unanswered_request), and app.open_approval_for_job skips it so the reply that asked is never
--     given Approve/Decline buttons bound to it;
--   * it is raised from the one place an actionable turn ends having done nothing (src/handlers/instruction.ts, the
--     #211 point), and this function decides every condition again from the tables, so a caller cannot widen it.
--
-- #292. A reply to a message the office did not recognise, which names an obligation or two or more pieces of work,
-- ends with a question composed in code ("Shall I make that a to-do: ...?"), asked as a blocker with the plan step's
-- own options (Yes, do it / No, leave it). `on_answer` kind `todo.offer` carries the to-dos as payloads, and
-- app.answer_todo_offer files them on a yes through app.task_add, the function app.hq_task_add itself calls, with the
-- question's own project and job (so a retry cannot file it twice). A no files nothing. Never created without a yes.
--
-- Containment: a harness job raises nothing (`app.harness_job`); every item carries its job's own office, and
-- needs_me_in, hq_answer_blocker and the answer functions are office-scoped. Local replica proof:
-- scripts/isolated/ux-be/21-a-request-answered-with-a-question-waits-on-needs-me.sql.

begin;

-- ---------------------------------------------------------------------------------------------------------------------
-- ONE open item per job, however many things try to raise it at once.
create unique index if not exists blockers_one_open_unanswered_request
  on public.blockers (job_id)
  where state = 'open' and on_answer ->> 'kind' = 'request.unanswered';

-- Does the answer ASK? Its last sentence ends with a question mark (a closing quote, bracket or emphasis may follow).
create or replace function app.answer_asks(p_answer text)
returns boolean
language sql
immutable
set search_path = ''
as $fn$
  select coalesce(btrim(p_answer), '') ~ '\?[[:space:]"''’”»)\]*_]*$'
$fn$;

-- Has anything been DONE in this job's correlation family: a task, a document, a blocker (other than this kind) or an
-- impediment (the office recorded why it could not)?
create or replace function app.unanswered_request_family_acted(p_job uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  with fam as (
    select f.job_id, f.office_id
      from public.jobs j
      join public.jobs f on f.office_id = j.office_id
                        and (f.correlation_id = j.correlation_id or f.job_id = j.job_id)
     where j.job_id = p_job
  )
  select exists (select 1 from public.tasks t join fam on t.job_id = fam.job_id and t.office_id = fam.office_id)
      or exists (select 1 from public.documents d
                   join fam on d.produced_by_job = fam.job_id and d.office_id = fam.office_id)
      or exists (select 1 from public.blockers b
                   join fam on b.job_id = fam.job_id and b.office_id = fam.office_id
                  where coalesce(b.on_answer ->> 'kind', '') <> 'request.unanswered')
      or exists (select 1 from public.job_impediments i join fam on i.job_id = fam.job_id)
$fn$;

-- ---------------------------------------------------------------------------------------------------------------------
-- RAISE. Idempotent; every condition is decided here from the tables. `p_answer` is the reply the handler composed
-- (the output row is written after the handler returns); null reads the job's latest output.
create or replace function app.raise_unanswered_request(p_job uuid, p_answer text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  j public.jobs;
  v_intent text;
  v_answer text;
  v_question text;
  v_asked text;
  v_who text;
  v_project uuid;
  v_id uuid;
begin
  select * into j from public.jobs x where x.job_id = p_job;
  if not found then return null; end if;
  -- A turn he sent, not a colleague's branch of one.
  if j.parent_job_id is not null then return null; end if;
  if coalesce(app.harness_job(j.job_id), false) then return null; end if;

  -- 1. he asked for something to happen
  v_intent := coalesce((select rd.intent_class from public.routing_decisions rd
                         where rd.job_id = j.job_id order by rd.decided_at desc limit 1),
                       j.intent_class);
  if v_intent is null or v_intent not in ('direct_command', 'assignment') then return null; end if;

  -- 3. the answer asks
  v_answer := coalesce(p_answer, (select o.body from public.outputs o
                                   where o.job_id = j.job_id order by o.created_at desc limit 1));
  if not app.answer_asks(v_answer) then return null; end if;

  -- 2. nothing was done
  if app.unanswered_request_family_acted(j.job_id) then return null; end if;

  -- Once per job, whatever became of an earlier one: answered or closed is not raised again.
  if exists (select 1 from public.blockers b
              where b.office_id = j.office_id and b.job_id = j.job_id
                and b.on_answer ->> 'kind' = 'request.unanswered') then
    return null;
  end if;

  v_question := btrim(coalesce(substring(btrim(v_answer) from '([^.!?\n]*\?)[^?]*$'), ''), E' \t\n*_"''');
  if length(v_question) < 3 then v_question := 'It asked you something and is waiting for your answer.'; end if;
  v_question := left(v_question, 400) || case when length(v_question) > 400 then '…' else '' end;

  select coalesce(c.transcript, c.instruction) into v_asked
    from public.inbound_commands c
   where c.office_id = j.office_id
     and (c.job_id = j.job_id or c.command_id = j.origin_command_id)
   order by c.received_at
   limit 1;
  v_asked := coalesce(v_asked, j.pinned_config ->> 'instruction', '');
  v_asked := left(regexp_replace(btrim(v_asked), '\s+', ' ', 'g'), 300)
             || case when length(btrim(v_asked)) > 300 then '…' else '' end;

  select coalesce(nullif(btrim(s.name), ''), 'The office') into v_who
    from public.staff s where s.slug = app.staff_behind_job(j.job_id);
  v_who := coalesce(v_who, 'The office');

  v_project := coalesce(j.project_id,
                        (select p.project_id from public.projects p where p.office_id = j.office_id and p.slug = 'unnamed'));

  insert into public.blockers
    (office_id, project_id, job_id, requested_action, why_needed, consequences_of_delay, approval_options,
     originating_agent, work_can_continue, on_answer)
  values
    (j.office_id, v_project, j.job_id,
     format('Waiting on your answer: %s', v_question),
     case when v_asked = ''
          then format('%s could not do what you asked without your answer, so nothing has been done yet.', v_who)
          else format('You asked: "%s". %s could not do it without your answer, so nothing has been done yet.',
                      v_asked, v_who) end,
     'Nothing happens until you answer. Reply in the same conversation and this closes itself.',
     array['Leave it'], v_who, true,
     jsonb_build_object('kind', 'request.unanswered', 'option', 'Leave it', 'also', '[]'::jsonb,
                        'payloads', jsonb_build_array(jsonb_build_object('job_id', j.job_id))))
  on conflict (job_id) where state = 'open' and on_answer ->> 'kind' = 'request.unanswered'
  do nothing
  returning blocker_id into v_id;
  return v_id;
end;
$fn$;

-- ---------------------------------------------------------------------------------------------------------------------
-- SETTLE: an open item whose family now holds an effect closes itself. Cheap when nothing is open, which is nearly
-- always: the first question is answered from the partial index.
create or replace function app.settle_unanswered_requests(p_job uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_n integer;
begin
  if p_job is null
     or not exists (select 1 from public.blockers b
                     where b.state = 'open' and b.on_answer ->> 'kind' = 'request.unanswered') then
    return 0;
  end if;
  with fam as (
    select f.job_id
      from public.jobs j
      join public.jobs f on f.office_id = j.office_id
                        and (f.correlation_id = j.correlation_id or f.job_id = j.job_id)
     where j.job_id = p_job
  ), closed as (
    update public.blockers b
       set state = 'resolved', resolved_at = app.now_utc(),
           resolution = 'Something was done about it, so it is no longer waiting on you.'
     where b.state = 'open'
       and b.on_answer ->> 'kind' = 'request.unanswered'
       and b.job_id in (select fam.job_id from fam)
       and app.unanswered_request_family_acted(b.job_id)
    returning 1)
  select count(*) into v_n from closed;
  return v_n;
end;
$fn$;

-- An effect landed: the job column is named by the trigger, so one function serves four tables. Never fatal: closing
-- an item must not undo the write that closed it.
create or replace function app.unanswered_request_effect_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  perform app.settle_unanswered_requests(nullif(to_jsonb(new) ->> TG_ARGV[0], '')::uuid);
  return null;
exception when others then
  raise warning '1160: an unanswered request was not settled after a % write: %', TG_TABLE_NAME, left(sqlerrm, 300);
  return null;
end;
$fn$;

drop trigger if exists unanswered_request_settles on public.tasks;
create trigger unanswered_request_settles
  after insert on public.tasks
  for each row when (new.job_id is not null)
  execute function app.unanswered_request_effect_trigger('job_id');

drop trigger if exists unanswered_request_settles on public.documents;
create trigger unanswered_request_settles
  after insert on public.documents
  for each row when (new.produced_by_job is not null)
  execute function app.unanswered_request_effect_trigger('produced_by_job');

drop trigger if exists unanswered_request_settles on public.blockers;
create trigger unanswered_request_settles
  after insert on public.blockers
  -- An item of this kind is not an effect: it is the question itself.
  for each row when (new.job_id is not null and coalesce(new.on_answer ->> 'kind', '') <> 'request.unanswered')
  execute function app.unanswered_request_effect_trigger('job_id');

drop trigger if exists unanswered_request_settles on public.job_impediments;
create trigger unanswered_request_settles
  after insert on public.job_impediments
  for each row when (new.job_id is not null)
  execute function app.unanswered_request_effect_trigger('job_id');

-- He wrote again in the same conversation (same office, door, chat and person, as app.conversation_before threads):
-- whatever he wrote, the question is now in the conversation, not waiting on the page. A button press is not a turn.
create or replace function app.unanswered_request_thread_moved()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  update public.blockers b
     set state = 'resolved', resolved_at = app.now_utc(),
         resolution = 'You wrote again in the same conversation, so it is no longer waiting here.'
   where b.office_id = new.office_id
     and b.state = 'open'
     and b.on_answer ->> 'kind' = 'request.unanswered'
     and exists (
           select 1
             from public.jobs j
             join public.inbound_commands c
               on c.office_id = j.office_id and (c.job_id = j.job_id or c.command_id = j.origin_command_id)
            where j.job_id = b.job_id and j.office_id = b.office_id
              and c.command_id <> new.command_id
              and c.origin_channel = new.origin_channel
              and split_part(coalesce(c.origin_ref, ''), ':', 1) = split_part(coalesce(new.origin_ref, ''), ':', 1)
              and coalesce(c.subject, c.actor) is not distinct from coalesce(new.subject, new.actor)
              and c.received_at <= new.received_at);
  return null;
exception when others then
  raise warning '1160: an unanswered request was not closed by the next message: %', left(sqlerrm, 300);
  return null;
end;
$fn$;

drop trigger if exists unanswered_request_thread_moved on public.inbound_commands;
create trigger unanswered_request_thread_moved
  after insert on public.inbound_commands
  for each row when (new.callback_action is null)
  execute function app.unanswered_request_thread_moved();

-- ---------------------------------------------------------------------------------------------------------------------
-- ANSWER (#300): "Leave it" closes the item and does nothing else. Called by hq_answer_blocker, which has already
-- refused a stranger and checked the answer is one of the offered options.
create or replace function app.answer_unanswered_request(p_office uuid, p_blocker_id uuid, p_answer text, p_by text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  b public.blockers;
begin
  perform app.require_office(p_office);
  select * into b from public.blockers x where x.blocker_id = p_blocker_id and x.office_id = p_office for update;
  if not found or coalesce(b.on_answer ->> 'kind', '') <> 'request.unanswered' then
    return jsonb_build_object('error', 'there is nothing here to answer');
  end if;
  if b.state <> 'open' then
    return jsonb_build_object('ok', false, 'already', true, 'state', b.state::text, 'resolution', b.resolution);
  end if;
  update public.blockers
     set state = 'resolved', resolved_at = coalesce(resolved_at, app.now_utc()),
         resolution = format('%s — answered by %s: nothing was done, and it is not waiting on you any more', p_answer, p_by),
         answered_option = p_answer, answered_by = p_by
   where blocker_id = p_blocker_id and office_id = p_office;
  return jsonb_build_object('ok', true, 'answer', p_answer, 'blocker', p_blocker_id, 'started', 0,
                            'says', 'nothing was done');
end;
$fn$;

-- ANSWER (#292): the offered to-dos are filed on the offer's own option, through app.task_add with the question's
-- project and job; any other answer files nothing. A turn that was called off files nothing either.
create or replace function app.answer_todo_offer(p_office uuid, p_blocker_id uuid, p_answer text, p_by text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  b public.blockers;
  pay jsonb;
  r jsonb;
  v_made integer := 0;
  v_titles text[] := '{}';
  v_errors text[] := '{}';
  v_off boolean;
  v_what text;
begin
  perform app.require_office(p_office);
  select * into b from public.blockers x where x.blocker_id = p_blocker_id and x.office_id = p_office for update;
  if not found or coalesce(b.on_answer ->> 'kind', '') <> 'todo.offer' then
    return jsonb_build_object('error', 'there is nothing here to answer');
  end if;
  if b.state <> 'open' then
    return jsonb_build_object('ok', false, 'already', true, 'state', b.state::text, 'resolution', b.resolution);
  end if;
  v_off := exists (select 1 from public.jobs j where j.job_id = b.job_id and j.office_id = p_office and j.state = 'cancelled');

  if p_answer = (b.on_answer ->> 'option') and not v_off then
    for pay in select x from jsonb_array_elements(coalesce(b.on_answer -> 'payloads', '[]'::jsonb)) as t(x) loop
      r := app.task_add(
        p_office => p_office,
        p_project => b.project_id,
        p_title => pay ->> 'title',
        p_due_on => case when coalesce(pay ->> 'due_on', '') ~ '^\d{4}-\d{2}-\d{2}$'
                         then (pay ->> 'due_on')::date end,
        p_added_by => p_by,
        p_job => b.job_id);
      if r ? 'error' then
        v_errors := v_errors || (r ->> 'error');
      else
        v_made := v_made + 1;
        v_titles := v_titles || (r ->> 'title');
      end if;
    end loop;
    v_what := case when v_made = 0 then 'no to-do could be made' || coalesce(': ' || v_errors[1], '')
                   when v_made = 1 then format('made the to-do "%s"', v_titles[1])
                   else format('made %s to-dos', v_made) end;
  elsif v_off then
    v_what := 'the turn it came from was called off, so nothing was made';
  else
    v_what := 'nothing was made';
  end if;

  update public.blockers
     set state = 'resolved', resolved_at = coalesce(resolved_at, app.now_utc()),
         resolution = format('%s — answered by %s: %s', p_answer, p_by, v_what),
         answered_option = p_answer, answered_by = p_by
   where blocker_id = p_blocker_id and office_id = p_office;

  return jsonb_build_object('ok', true, 'answer', p_answer, 'blocker', p_blocker_id, 'started', v_made,
                            'made', v_made, 'says', v_what);
end;
$fn$;

revoke all on function app.answer_asks(text) from public, anon, authenticated;
revoke all on function app.unanswered_request_family_acted(uuid) from public, anon, authenticated;
revoke all on function app.raise_unanswered_request(uuid, text) from public, anon, authenticated;
revoke all on function app.settle_unanswered_requests(uuid) from public, anon, authenticated;
revoke all on function app.unanswered_request_effect_trigger() from public, anon, authenticated;
revoke all on function app.unanswered_request_thread_moved() from public, anon, authenticated;
revoke all on function app.answer_unanswered_request(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function app.answer_todo_offer(uuid, uuid, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- The reply that asked is never given Approve/Decline buttons bound to the item it raised: the answer is a reply in the
-- conversation, and "approve" would press "Leave it". Every other open question is found exactly as before.
create or replace function app.open_approval_for_job(p_job uuid)
returns uuid
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $function$
  select blocker_id from public.blockers
   where job_id = p_job and state = 'open'
     and office_id = (select j.office_id from public.jobs j where j.job_id = p_job)
     and coalesce(on_answer ->> 'kind', '') <> 'request.unanswered' -- 1160 (#300)
   order by created_at desc limit 1
$function$;

-- ---------------------------------------------------------------------------------------------------------------------
-- hq_answer_blocker, by one exact insertion after the delivery.decide branch (the 1159 pattern; a marker makes a second
-- run a no-op). Both kinds are performed in SQL after the principal, authority, state and option checks, and before
-- anything that reads the job as a parked question.
do $m$
declare
  v text;
  hits int;
  anchor constant text := E'    return app.answer_delivery_attention(p_office, p_blocker_id, v_answer, v_by);\n  end if;\n';
  added constant text := E'    return app.answer_delivery_attention(p_office, p_blocker_id, v_answer, v_by);\n  end if;\n'
    || E'  -- 1160 (#292, #300): an offered to-do is made by a yes; an unanswered request is closed by "Leave it".\n'
    || E'  if coalesce(b.on_answer ->> ''kind'', '''') = ''todo.offer'' then\n'
    || E'    return app.answer_todo_offer(p_office, p_blocker_id, v_answer, v_by);\n  end if;\n'
    || E'  if coalesce(b.on_answer ->> ''kind'', '''') = ''request.unanswered'' then\n'
    || E'    return app.answer_unanswered_request(p_office, p_blocker_id, v_answer, v_by);\n  end if;\n';
begin
  v := pg_get_functiondef('app.hq_answer_blocker(uuid,uuid,text,text)'::regprocedure);
  if position('1160 (#292, #300)' in v) > 0 then
    return;
  end if;
  hits := (length(v) - length(replace(v, anchor, ''))) / length(anchor);
  if hits <> 1 then
    raise exception 'app.hq_answer_blocker: the delivery.decide branch was found % times, expected once', hits;
  end if;
  execute replace(v, anchor, added);
end
$m$;

commit;
