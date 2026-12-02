-- 1124 — a personal task keeps the project it was asked in (QA round of 2 December 2026, B4-28)
--
-- "Add a to-do: call the caterers by Friday" was asked in the QA project's chat. The handler passed the project's slug,
-- app.my_task_add found the project, and the task was still filed with NO project, so the project's To-dos page and its
-- search never showed it, and the office's "That is on your list" read as a claim with nothing behind it.
--
-- The cause is one line of the duplicate check added in 0592:
--
--     select t.task_id, t.project_id into v_id, v_project from public.tasks t where … limit 1;
--
-- In PL/pgSQL a SELECT INTO that finds no row sets EVERY target to null. A new task finds no duplicate, so the project
-- the writer had just resolved was wiped, and the insert used null. The branch that finds a duplicate returns before it
-- uses v_project, so the column was never needed there. It is taken out of the INTO list and nothing else changes.
--
-- Rewritten in place from the stored definition (the 1074 pattern), so whatever else the live function holds is kept.
-- Nothing is written to any table. Existing rows are left as they are: a task with no project may be one he made from
-- the home chat, and the office cannot tell the two apart after the fact.

begin;

do $$
declare
  f record;
  def text;
  fixed text;
begin
  select p.oid into f
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'app' and p.proname = 'my_task_add' and p.prokind = 'f';
  if f.oid is null then
    raise exception 'app.my_task_add is not there to repair';
  end if;

  def := pg_get_functiondef(f.oid);
  fixed := regexp_replace(
    def,
    $re$select\s+t\.task_id\s*,\s*t\.project_id\s+into\s+v_id\s*,\s*v_project\s+from\s+public\.tasks\s+t$re$,
    'select t.task_id into v_id from public.tasks t',
    'i'
  );
  if fixed = def then
    raise exception 'app.my_task_add does not hold the duplicate check 1124 repairs';
  end if;
  execute fixed;

  -- The control: no SELECT INTO in the writer may write v_project except the two that resolve it.
  if pg_get_functiondef(f.oid) ~* $re$into\s+v_id\s*,\s*v_project$re$ then
    raise exception 'app.my_task_add still overwrites the project in its duplicate check after 1124';
  end if;
end;
$$;

-- The proof, inside the migration: a task added with a project slug and a job is filed in that project. Rolled back by
-- the savepoint whatever happens, so nothing it makes survives. Skipped when the office has no active project to use.
do $$
declare
  v_office uuid;
  v_slug   text;
  v_project uuid;
  v_job    uuid;
  v_got    jsonb;
  v_filed  uuid;
begin
  -- The public Sample Office first, so the proof (rolled back either way) is never run in a person's own office.
  select p.office_id, p.slug, p.project_id into v_office, v_slug, v_project
    from public.projects p
    join public.offices o on o.office_id = p.office_id and o.state = 'active'
   where p.status = 'active'
     and exists (select 1 from public.jobs j where j.office_id = p.office_id)
   order by (p.office_id = '205669cc-c270-4f11-ad63-b7ac4f994340'::uuid) desc, p.created_at
   limit 1;
  select j.job_id into v_job from public.jobs j where j.office_id = v_office order by j.created_at desc limit 1;
  if v_office is null or v_job is null then
    raise notice '1124: no active project and job to prove the repair with; skipped';
    return;
  end if;
  begin
    v_got := app.my_task_add(
      p_office => v_office,
      p_title => '1124 proof ' || extensions.gen_random_uuid()::text,
      p_project => v_slug,
      p_job => v_job);
    if coalesce((v_got ->> 'ok')::boolean, false) is not true then
      raise exception '1124 proof: the writer refused: %', v_got;
    end if;
    select t.project_id into v_filed from public.tasks t where t.task_id = (v_got ->> 'id')::uuid;
    if v_filed is distinct from v_project then
      raise exception '1124 proof: the task was filed in % and not in %', v_filed, v_project;
    end if;
    raise exception using errcode = 'P0001', message = '1124-proof-ok';
  exception when others then
    if sqlerrm <> '1124-proof-ok' then
      raise;
    end if;
  end;
end;
$$;

commit;
