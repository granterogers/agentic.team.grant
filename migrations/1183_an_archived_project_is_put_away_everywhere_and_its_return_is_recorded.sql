-- 1183 — an archived project is put away everywhere, and bringing it back is recorded (ADR-0098).
--
-- Found by the heavy-project and bulk proofs (scripts/isolated/heavy-project-archive.ts, bulk-operations.ts), which archive
-- a project holding 250 documents and 220 to-dos and drive every list that reads it. Three defects, each fixed here.
--
-- 1. MY TASKS' COUNTS still counted a project he had archived. 1158 (F67) put the to-dos of an archived project away from
--    app.my_tasks, through app.project_live, but app.my_tasks_counts was not among the readers it patched: the list on an
--    archived project's to-dos was empty while Today, Overdue and All still counted them, so a count named to-dos the list
--    did not show. The counts now ask the same app.project_live question in their one boundary CTE. Nothing is changed or
--    deleted, and unarchiving brings the to-dos straight back, as 1158 does for the list.
--
-- 2. ACTIVITY recorded the archive (1105) but not the return, so a project brought back still read "Archived the project"
--    as the last thing that happened to it. app.record_change_activity now records project.unarchived ("Brought back the
--    project ...") when the status leaves 'archived' for a live one. Same trigger, same actor, same shape as the archive
--    record. A move between 'archived' and 'archiving' (1074) is neither.
--
-- 3. REORDERING THE WHOLE DOCS LIST (document_order_set) raised "invalid input syntax for type uuid" when the list held a
--    value that was not an id, so the gateway answered a bare 502 and the order was not saved. It promised the opposite:
--    "only documents that are really on this project ... each once". A value that is not an id is now skipped like an id
--    from another project, and a list with nothing usable in it gets the existing sentence.
--
-- PATCHED IN PLACE (the 1121, 1157, 1158 and 1180 pattern), never replaced from a copy: each function is read live with
-- pg_get_functiondef, one exact text is found the expected number of times (or the migration stops and says so), the
-- replacement is spliced in, and the function is re-created from the result. A later patch to any of them is therefore
-- kept. A marker in each body makes a second run a no-op. create or replace keeps every grant.

do $m$
declare
  v      text;
  hits   int;
  patch  record;
begin
  for patch in
    select * from (values
      -- 1. The counts' boundary gets 1158's question, so a count is always of what the list shows.
      ('app.my_tasks_counts(uuid)',
       E'and t.assigned_to_human and not app.harness_task(t.is_fixture, t.job_id)\n',
       E'and t.assigned_to_human and not app.harness_task(t.is_fixture, t.job_id)\n'
         || E'       and app.project_live(t.project_id) -- 1183 (ADR-0098): the same rule as app.my_tasks (1158)\n',
       1),
      -- 2. The projects branch of the activity trigger gets the way back, ahead of its "nothing to record".
      ('app.record_change_activity()',
       E'    else\n      return NEW;\n    end if;\n\n  elsif TG_TABLE_NAME = ''tasks'' then\n',
       E'    elsif OLD.status = ''archived'' and NEW.status not in (''archived'', ''archiving'') then\n'
         || E'      -- 1183 (ADR-0098): the way back is a change somebody made too; without it the archive was the last word.\n'
         || E'      v_type := ''project.unarchived'';\n'
         || E'      v_sum := format(''Brought back the project %s'', left(NEW.name, 80));\n'
         || E'      v_before := jsonb_build_object(''status'', OLD.status);\n'
         || E'      v_after := jsonb_build_object(''status'', NEW.status);\n'
         || E'    else\n      return NEW;\n    end if;\n\n  elsif TG_TABLE_NAME = ''tasks'' then\n',
       1),
      -- 3. Each cast of a list element to an id is guarded by a CASE, the one construct whose order the planner keeps:
      --    a value that is not an id becomes null, and a null id matches no document, so it is skipped like a foreign one.
      ('app.hq_document_order_set(uuid,text,jsonb)',
       E'(e.value #>> ''{}'')::uuid',
       E'(case when jsonb_typeof(e.value) = ''string'''
         || E' and (e.value #>> ''{}'') ~* ''^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'''
         || E' then (e.value #>> ''{}'')::uuid end /* 1183 (ADR-0098) */)',
       2)
    ) as t(sig, old_text, new_text, expected)
  loop
    v := pg_get_functiondef(patch.sig::regprocedure);
    if position('1183 (ADR-0098)' in v) > 0 then
      continue;
    end if;
    hits := (length(v) - length(replace(v, patch.old_text, ''))) / length(patch.old_text);
    if hits <> patch.expected then
      raise exception '1183: % holds the text to patch % time(s), expected %; it changed since this was written',
        patch.sig, hits, patch.expected;
    end if;
    execute replace(v, patch.old_text, patch.new_text);
  end loop;
end
$m$;

revoke all on function app.record_change_activity() from public, anon, authenticated;

-- ------------------------------------------------------------------------------------------------------------------
-- Drive it, because a migration that applies cleanly is not a function that works. Read-only: nothing is written.
-- ------------------------------------------------------------------------------------------------------------------
do $drive$
declare
  v_office  uuid;
  v_slug    text;
  v_leaked  int := 0;
  v_counted int;
  v_listed  int;
  v_answer  jsonb;
  v_sig     text;
begin
  -- Each function carries the patch, and the patches that came before it are still there.
  foreach v_sig in array array['app.my_tasks_counts(uuid)', 'app.record_change_activity()',
                               'app.hq_document_order_set(uuid,text,jsonb)'] loop
    if position('1183 (ADR-0098)' in pg_get_functiondef(v_sig::regprocedure)) = 0 then
      raise exception '1183: % was not patched', v_sig;
    end if;
  end loop;
  if position('1158 (F67)' in pg_get_functiondef('app.my_tasks(uuid,text,integer,text,text,boolean)'::regprocedure)) = 0
     or position('1157 (F57)' in pg_get_functiondef('app.my_tasks(uuid,text,integer,text,text,boolean)'::regprocedure)) = 0 then
    raise exception '1183: app.my_tasks lost 1157 or 1158';
  end if;

  -- 1. No office's My Tasks lists a to-do on an archived project, and every count agrees with its list.
  -- Live offices only: app.require_office refuses a disabled office by design (production has some; the replica none).
  for v_office in select o.office_id from public.offices o where o.disabled_at is null loop
    select count(*) into v_leaked
      from jsonb_array_elements(app.my_tasks(v_office, 'all', 100000)) j
      join public.tasks t on t.task_id = (j.value ->> 'id')::uuid
      join public.projects p on p.project_id = t.project_id
     where p.status in ('archived', 'archiving');
    if v_leaked > 0 then
      raise exception '1183: My Tasks still lists % to-do(s) on an archived project in office %', v_leaked, v_office;
    end if;
    v_listed := jsonb_array_length(app.my_tasks(v_office, 'all', 100000));
    v_counted := (app.my_tasks_counts(v_office) ->> 'all')::int;
    if v_listed <> v_counted then
      raise exception '1183: office % counts % to-do(s) in My Tasks and lists %', v_office, v_counted, v_listed;
    end if;
  end loop;

  -- 2. The trigger function knows the way back.
  if position('project.unarchived' in pg_get_functiondef('app.record_change_activity()'::regprocedure)) = 0 then
    raise exception '1183: app.record_change_activity does not record a project coming back';
  end if;

  -- 3. A list of values that are not ids is answered with the sentence, not an error, and nothing is saved.
  select p.office_id, p.slug into v_office, v_slug
    from public.projects p join public.offices o on o.office_id = p.office_id and o.disabled_at is null
   order by p.created_at limit 1;
  if v_slug is not null then
    v_answer := app.hq_document_order_set(v_office, v_slug, '["not-an-id", 42, null, {"x": 1}]'::jsonb);
    if v_answer ->> 'error' is distinct from 'none of those documents are on this project' then
      raise exception '1183: a list of non-ids was answered with %', v_answer;
    end if;
  end if;
end
$drive$;
