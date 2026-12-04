-- 1138 - the old policy asks the office it can prove (#507)
--
-- app.may_act and app.autonomy_for are the policy as it stood before offices (0611 and earlier). Nothing in the
-- product calls them any more (src/agents/approval.ts: "deliberately NO fallback to app.may_act"); about a dozen
-- verification suites and four isolated proofs still do. Both read every office:
--
--   app.autonomy_for(p_project)  for a project with no setting of its own, or for null, answered with the newest
--                                global dial row FROM ANY OFFICE;
--   app.may_act(...)             read the dial that way, and spent a standing yes from any office's
--                                standing_authorizations.
--
-- Their office-aware twins already exist and hold the same logic: app.autonomy_for_in(p_office, p_project) and
-- app.may_act_in(p_office, p_project, p_tool, p_job), which app.authorize_effect uses. The old two become wrappers
-- over them, keeping their signatures so every caller still works, and asking the office the call can PROVE:
--
--   the project's office, else the job's office, else the operator office.
--
-- The last is what "global" meant when there was one office, and it is still the office every suite calling them
-- with null means. A job or project that belongs to another office than the one chosen is ignored by the _in
-- function, never trusted. One copy of the policy instead of two, so they cannot drift again.
--
-- Proof: scripts/isolated/old-policy-office-507.ts.

create or replace function app.autonomy_for(p_project_id uuid default null)
 returns public.autonomy_level
 language sql
 stable security definer
 set search_path to ''
as $f$
  select app.autonomy_for_in(
    coalesce(
      (select p.office_id from public.projects p where p.project_id = p_project_id),
      app.operator_office()
    ),
    p_project_id
  );
$f$;

create or replace function app.may_act(p_project uuid, p_tool text, p_job uuid default null)
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $f$
  select app.may_act_in(
    coalesce(
      (select p.office_id from public.projects p where p.project_id = p_project),
      (select j.office_id from public.jobs j where j.job_id = p_job),
      app.operator_office()
    ),
    p_project,
    p_tool,
    p_job
  );
$f$;

comment on function app.autonomy_for(uuid) is
  'The dial for a project: app.autonomy_for_in in the project''s office, else the operator office (1138, #507).';
comment on function app.may_act(uuid, text, uuid) is
  'The old policy entry point: app.may_act_in in the office the call can prove (project, job, else operator) (1138, #507).';
