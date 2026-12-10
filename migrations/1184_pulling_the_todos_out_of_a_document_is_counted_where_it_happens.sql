-- 1184 - pulling the to-dos out of a document is counted where it happens, and every specialist still holds it.
--
-- docs/testing/capability-levels.md rated task.extract "L2, granted to 0, never used for real", and the reason it could
-- not rise was in this table: scripts/levels.ts finds a capability's real uses by reading the job kinds its
-- `delivered_by` names ("job kind X" / "job kinds X and Y"), and task.extract's said only "office.extract_tasks". So
-- every extraction the office ever ran was reported as "no canonical trace is counted for it". The row now names its
-- job kind the way every other row does, and says what the capability does since ADR-0099: it asks the dial first, it
-- writes through the one task writer carrying its job, a to-do already on the project is not written twice, and the
-- batch is taken back by app.undo_tasks_from_job.
--
-- The planner reads `description`, so one sentence is added to it: a repeat adds nothing. Nothing else in it changes.
--
-- The holders (ADR-0090, decision 4): every permanent specialist in every active person office holds task.extract.
-- Re-granted here with 1163's filter, idempotently, so an office made or a specialist added since 1163 by a path that
-- did not grant it is brought into line. Nothing is granted to anybody ADR-0090 did not name, and drive.ingest is not
-- touched (it stays the office's alone).
--
-- Code: src/handlers/extract-tasks.ts, src/agents/extract.ts, src/handlers/instruction.ts. Proof:
-- scripts/isolated/task-extract.ts (gate, extended tier). Decision: ADR-0099.

begin;

update public.tool_permissions
   set delivered_by = 'job kind office.extract_tasks (src/handlers/extract-tasks.ts), started by a sentence '
                   || '(src/agents/extract.ts), the "Extract tasks" action on a document, or a plan step, and only when '
                   || 'the policy says proceed; one undo for the batch (app.undo_tasks_from_job)'
 where tool = 'task.extract'
   and position('job kind office.extract_tasks' in delivered_by) = 0;

update public.tool_permissions
   set description = btrim(description) || ' A to-do already on the project is not added again.'
 where tool = 'task.extract'
   and position('not added again' in description) = 0;

insert into public.staff_tools (office_id, staff_slug, tool, granted_by, note)
select o.office_id, s.slug, 'task.extract', 'migration 1184',
       'every specialist may pull tasks out of a document (ADR-0090, re-applied by 1184)'
  from public.offices o
  cross join public.staff s
 where o.kind = 'person' and o.state = 'active'
   and s.active and s.permanent and not s.is_fixture
   and exists (select 1 from public.tool_permissions tp where tp.tool = 'task.extract' and tp.enabled)
on conflict do nothing;

-- Drive it: the row names its job kind where scripts/levels.ts reads it, the capability is still what ADR-0090 and
-- 0612 made it (enabled, level 1, answered in reply, not one-destination-at-a-time), the reversal the reply offers is
-- one app.hq_undo can perform, and every specialist holds it.
do $drive$
declare
  r         record;
  v_missing int;
begin
  select * into r from public.tool_permissions where tool = 'task.extract';
  if not found then
    raise exception '1184: there is no task.extract row';
  end if;
  if substring(r.delivered_by from 'job kinds?\s+([a-z_.]+)') is distinct from 'office.extract_tasks' then
    raise exception '1184: task.extract does not name its job kind where the capability levels read it: %', r.delivered_by;
  end if;
  if not r.enabled or r.level <> 1 or not r.in_reply or r.scoped then
    raise exception '1184: task.extract is no longer enabled, level 1, in reply and unscoped (enabled %, level %, in_reply %, scoped %)',
      r.enabled, r.level, r.in_reply, r.scoped;
  end if;
  if position('not added again' in r.description) = 0 then
    raise exception '1184: the planner is not told that a repeat adds nothing';
  end if;
  if to_regprocedure('app.undo_tasks_from_job(uuid,uuid)') is null
     or position('tasks_from_job' in pg_get_functiondef('app.hq_undo(uuid,text,text)'::regprocedure)) = 0 then
    raise exception '1184: the undo an extraction offers (tasks_from_job) is not one app.hq_undo can perform';
  end if;
  select count(*) into v_missing
    from public.offices o
    cross join public.staff s
   where o.kind = 'person' and o.state = 'active'
     and s.active and s.permanent and not s.is_fixture
     and not exists (select 1 from public.staff_tools st
                      where st.office_id = o.office_id and st.staff_slug = s.slug and st.tool = 'task.extract');
  if v_missing > 0 then
    raise exception '1184: % specialist(s) in active person offices still lack task.extract', v_missing;
  end if;
end
$drive$;

commit;
