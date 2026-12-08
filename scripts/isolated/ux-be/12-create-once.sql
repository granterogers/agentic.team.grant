-- Proof for 1150 (Team HQ QA F27, F22): one request makes one project however often it is sent; an exact duplicate name is
-- numbered; a create with no request id still works. Local replica only; rolls back.
\set ON_ERROR_STOP on
begin;
do $t$
declare
  a uuid := (select office_id from public.offices where kind = 'person' limit 1);
  first_ jsonb; again jsonb; forced jsonb; plain jsonb; other jsonb;
begin
  first_ := app.hq_create_project(a, 'Zz Create Once', 'upload', 'direct-upload:zz-create-once', null, false, null, 'req-zz-1');
  if first_ ? 'error' or first_ ? 'candidates' then raise exception 'the first create did not make a project: %', first_; end if;

  -- The same request again, even forced, is the same project.
  again := app.hq_create_project(a, 'Zz Create Once', 'upload', 'direct-upload:zz-create-once', null, true, null, 'req-zz-1');
  if again ->> 'project_id' <> first_ ->> 'project_id' or coalesce((again ->> 'repeat')::boolean, false) is not true then
    raise exception 'a repeated request made another project: % then %', first_, again;
  end if;
  if (select count(*) from public.projects where office_id = a and name like 'Zz Create Once%') <> 1 then
    raise exception 'a repeated request left more than one project';
  end if;

  -- A new request for the same name, forced, is a new project with a numbered name.
  forced := app.hq_create_project(a, 'Zz Create Once', 'upload', 'direct-upload:zz-create-once', null, true, null, 'req-zz-2');
  if forced ->> 'name' <> 'Zz Create Once (2)' then raise exception 'an exact duplicate name was not numbered: %', forced; end if;
  other := app.hq_create_project(a, 'zz create once', 'upload', 'direct-upload:zz-create-once', null, true, null, 'req-zz-3');
  if other ->> 'name' <> 'zz create once (3)' then raise exception 'a duplicate differing only in case was not numbered: %', other; end if;

  -- Not forced, a near match is still a question and makes nothing.
  plain := app.hq_create_project(a, 'Zz Create Once', 'upload', 'direct-upload:zz-create-once', null, false, null, 'req-zz-4');
  if not (plain ? 'candidates') then raise exception 'a near match without force did not ask: %', plain; end if;

  -- No request id: the old door still works.
  plain := app.hq_create_project(a, 'Zz Different Name', 'upload', 'direct-upload:zz-different');
  if plain ? 'error' or plain ->> 'name' <> 'Zz Different Name' then raise exception 'a create with no request id failed: %', plain; end if;

  -- The wrapper is the service role's only.
  if has_function_privilege('anon', 'public.hq_create_project(uuid,text,text,text,text,boolean,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.hq_create_project(uuid,text,text,text,text,boolean,text,text)', 'execute')
     or not has_function_privilege('service_role', 'public.hq_create_project(uuid,text,text,text,text,boolean,text,text)', 'execute') then
    raise exception 'the wrapper grant changed';
  end if;
  if (select count(*) from pg_proc where proname = 'hq_create_project') <> 2 then
    raise exception 'an old overload is still there';
  end if;
  raise notice 'PASS 12-create-once';
end $t$;
rollback;
