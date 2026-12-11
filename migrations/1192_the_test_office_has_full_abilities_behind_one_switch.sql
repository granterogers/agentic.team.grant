-- 1192 - the TEST office has full abilities, behind one switch the owner can turn off (ADR-0105).
--
-- Grant, 11 December 2026, after a live run of scripts/live/agent-work-test-office.ts was contained at every outward
-- door: "no I dont like this. give the test office full abilities".
--
-- WHAT WAS TRUE. Everything a script sends through the Management API is stamped synthetic (0541), so all of its work is
-- harness work, and harness work is contained wherever it would reach outside the office: the worker cancels a job of an
-- outward kind (src/jobs/containment.ts, asking app.job_origin), web.research and the plan's web.search refuse to search
-- (app.harness_browsing), a delivery is refused (app.claim_delivery -> app.delivery_refusal -> app.deliverable_to ->
-- app.may_act_outside), and a credential is refused (app.deployment_credential -> app.job_may_use_deployment_integration).
-- The page's chat hides harness turns (app.conversation_history), and the TEST office's harness member may decide only in
-- a fixture project (app.authority_refusal).
--
-- WHAT IS TRUE NOW, while the switch is on:
--   * public.system_config 'test.office_full_abilities' (true, self_adjustable false: the office can never change it;
--     the key's first part cannot hold an underscore, system_config_key_format).
--     Inserted ON, because that is his decision. Setting it to false restores the containment above exactly.
--   * app.test_office_full_abilities(office): the switch is on AND the office is app.test_office() AND it is the one
--     active office of kind 'test'. Every other office, Grant's and the Sample's included, answers false whatever the
--     switch says. app.job_has_full_abilities(job) asks it of the job's own office, and leaves out a fixture job and a
--     job in a fixture project (the suites' rows stay suites' rows).
--   * The two outward predicates in SQL ask it: app.may_act_outside (so deliveries) and
--     app.job_may_use_deployment_integration (so credentials). And work that reaches outside only because of the switch
--     may address only a destination no other office holds (app.destination_held_by_another_office, which before asked
--     this only of a person's or the Sample's office): never Grant's Telegram chat or Slack channel. The worker's containment and the two web-search doors ask
--     it in code (src/jobs/full-abilities.ts), and check the office there too, so a TEST-office exemption cannot reach any
--     other office through either side. app.job_origin, app.harness_job and app.harness_browsing are NOT changed: they
--     say what the work IS, and the views that keep harness rows out of real lists still read them.
--   * The credentials are the ones the TEST office already reaches: its own Google token (google_vault_name of its own
--     office), and the deployment's integrations, which the TEST office has always seen (app.office_sees_the_deployment,
--     'system' and 'test').
--   * The TEST office's harness member may decide in any non-fixture TEST-office project or job (app.authority_refusal),
--     and those turns show in that project's chat (app.conversation_history, for the TEST office only).
--
-- PATCHED IN PLACE (the 1121, 1157, 1158, 1180 and 1183 pattern): each function is read live with pg_get_functiondef,
-- one exact text is found the expected number of times (or the migration stops), and the function is re-created from
-- the result. A marker in each body makes a second run a no-op. create or replace keeps every grant.

begin;

insert into public.system_config (key, value, description, self_adjustable)
values ('test.office_full_abilities', 'true'::jsonb,
        '1192 (ADR-0105): true lets work in the TEST office (app.test_office()), synthetic or harness, reach the outside '
        'world as any office does (web search, NotebookLM, mail, Slack, Telegram, Drive, calendar), with the TEST '
        'office''s own connections. false restores containment. Never affects any other office. Grant''s decision, '
        '11 December 2026; only the owner changes it.',
        false)
on conflict (key) do nothing;

-- ------------------------------------------------------------------------------------------------------------------
-- The one question, and its job form.
-- ------------------------------------------------------------------------------------------------------------------
create or replace function app.test_office_full_abilities(p_office uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $f$
  -- 1192 (ADR-0105). Only the TEST office, only while the owner's switch is on. A null office, any other office, a
  -- deployment with no single active TEST office, a switch that is missing or anything but JSON true: false.
  select coalesce(
    p_office is not null
    and p_office = app.test_office()
    and exists (select 1 from public.offices o
                 where o.office_id = p_office and o.kind = 'test' and o.state = 'active')
    and exists (select 1 from public.system_config c
                 where c.key = 'test.office_full_abilities' and c.value = 'true'::jsonb),
    false)
$f$;

comment on function app.test_office_full_abilities(uuid) is
  '1192 (ADR-0105): true only for app.test_office() while system_config test.office_full_abilities is JSON true.';

create or replace function app.job_has_full_abilities(p_job uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $f$
  -- 1192 (ADR-0105). The job's OWN office decides, never a parameter; a fixture job or a job in a fixture project is
  -- left out, so the suites' rows stay contained. A job that does not exist: false.
  select coalesce((
    select app.test_office_full_abilities(j.office_id)
           and not coalesce(j.is_fixture, false)
           and not coalesce(p.is_fixture, false)
      from public.jobs j
      left join public.projects p on p.project_id = j.project_id
     where j.job_id = p_job), false)
$f$;

comment on function app.job_has_full_abilities(uuid) is
  '1192 (ADR-0105): the job is in the TEST office, the switch is on, and neither the job nor its project is a fixture.';

revoke all on function app.test_office_full_abilities(uuid) from public, anon, authenticated, service_role;
revoke all on function app.job_has_full_abilities(uuid) from public, anon, authenticated, service_role;

-- ------------------------------------------------------------------------------------------------------------------
-- The SQL twins, patched in place.
-- ------------------------------------------------------------------------------------------------------------------
do $m$
declare
  v      text;
  hits   int;
  patch  record;
begin
  for patch in
    select * from (values
      -- Deliveries: the one definition of "may this work reach a destination" (0627).
      ('app.may_act_outside(uuid)',
       E'select app.job_origin(p_job_id) in (''trusted'', ''internal'')\n',
       E'select app.job_origin(p_job_id) in (''trusted'', ''internal'')\n'
         || E'      or app.job_has_full_abilities(p_job_id) -- 1192 (ADR-0105): the TEST office, while the switch is on\n',
       1),
      -- Its own destinations only. This check asked only of a person's or the Sample's office, so a TEST-office job could
      -- address a chat or channel another office holds; harness work never got that far. Work that reaches outside ONLY
      -- because of the switch is held to it too: Grant's Telegram chat or Slack channel is refused to it.
      ('app.destination_held_by_another_office(uuid,text,text)',
       E'    select o.kind in (''person'', ''sample'')\n',
       E'    select (o.kind in (''person'', ''sample'')\n'
         || E'            -- 1192 (ADR-0105): work that reaches outside only by the TEST office''s switch\n'
         || E'            or (app.job_has_full_abilities(j.job_id)\n'
         || E'                and coalesce(app.job_origin(j.job_id), ''unknown'') not in (''trusted'', ''internal'')))\n',
       1),
      -- Credentials: the TEST office's work may use what the TEST office already sees.
      ('app.job_may_use_deployment_integration(uuid)',
       E'  select case app.job_origin(p_job)\n',
       E'  select app.job_has_full_abilities(p_job) -- 1192 (ADR-0105): the TEST office, while the switch is on\n'
         || E'      or case app.job_origin(p_job)\n',
       1),
      -- The harness member decides in the TEST office's own (non-fixture) projects and jobs.
      ('app.authority_refusal(text,uuid,uuid)',
       E'                or (p_project is not null and app.fixture_project(p_project))\n',
       E'                or (p_project is not null and app.fixture_project(p_project))\n'
         || E'                -- 1192 (ADR-0105): the TEST office, while the switch is on\n'
         || E'                or (p_project is not null and exists (\n'
         || E'                      select 1 from public.projects x\n'
         || E'                       where x.project_id = p_project and not coalesce(x.is_fixture, false)\n'
         || E'                         and app.test_office_full_abilities(x.office_id)))\n'
         || E'                or (p_job is not null and app.job_has_full_abilities(p_job))\n',
       1),
      -- The chat shows the TEST office's own harness turns (both sides of the conversation).
      ('app.conversation_history(uuid,uuid,integer,timestamp with time zone)',
       E'       and (c.job_id is null or not app.harness_job(c.job_id))\n',
       E'       and (c.job_id is null or not app.harness_job(c.job_id)\n'
         || E'            or app.job_has_full_abilities(c.job_id)) -- 1192 (ADR-0105)\n',
       1),
      ('app.conversation_history(uuid,uuid,integer,timestamp with time zone)',
       E'       and not app.harness_job(j.job_id)\n',
       E'       and (not app.harness_job(j.job_id) or app.job_has_full_abilities(j.job_id)) -- 1192 (ADR-0105)\n',
       1)
    ) as t(sig, old_text, new_text, expected)
  loop
    v := pg_get_functiondef(patch.sig::regprocedure);
    if position(patch.new_text in v) > 0 then
      continue;
    end if;
    hits := (length(v) - length(replace(v, patch.old_text, ''))) / length(patch.old_text);
    if hits <> patch.expected then
      raise exception '1192: % holds the text to patch % time(s), expected %; it changed since this was written',
        patch.sig, hits, patch.expected;
    end if;
    execute replace(v, patch.old_text, patch.new_text);
  end loop;
end
$m$;

-- ------------------------------------------------------------------------------------------------------------------
-- Drive it. Read-only: nothing is written. Every other office answers false whatever the switch says.
-- ------------------------------------------------------------------------------------------------------------------
do $drive$
declare
  v_sig text;
begin
  foreach v_sig in array array['app.may_act_outside(uuid)', 'app.job_may_use_deployment_integration(uuid)',
                               'app.destination_held_by_another_office(uuid,text,text)',
                               'app.authority_refusal(text,uuid,uuid)',
                               'app.conversation_history(uuid,uuid,integer,timestamp with time zone)'] loop
    if position('1192 (ADR-0105)' in pg_get_functiondef(v_sig::regprocedure)) = 0 then
      raise exception '1192: % was not patched', v_sig;
    end if;
  end loop;
  if app.test_office_full_abilities(null) then
    raise exception '1192: a null office has full abilities';
  end if;
  if exists (select 1 from public.offices o
              where o.office_id is distinct from app.test_office() and app.test_office_full_abilities(o.office_id)) then
    raise exception '1192: an office other than the TEST office has full abilities';
  end if;
  if app.job_has_full_abilities(null) or app.job_has_full_abilities('00000000-0000-0000-0000-000000000000'::uuid) then
    raise exception '1192: a job that does not exist has full abilities';
  end if;
  if not exists (select 1 from public.system_config c
                  where c.key = 'test.office_full_abilities' and not c.self_adjustable) then
    raise exception '1192: the switch is missing or self-adjustable';
  end if;
end
$drive$;

commit;
