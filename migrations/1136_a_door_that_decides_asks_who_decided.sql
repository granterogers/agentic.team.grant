-- 1136 - a door that decides asks who decided (#390, step 2 of 2)
--
-- APPLY AFTER hq-api IS DEPLOYED with the `by: 'p_by'` entries 1135 prepared for. Before that deploy the gateway sends
-- no p_by for sixteen of these actions, and this file refuses them by name ("I cannot tell who is answering") until it
-- does. Nothing is opened in either order; see 1135's header.
--
-- What changes. Every function below now ASKS who is acting, through app.office_authority_refusal (1135): a missing or
-- unknown principal, a sample visitor, a test principal outside test traffic, or a person who is not the person this
-- office belongs to is refused, and nothing is written. Each asks with the context it can prove: the job of the output it
-- decides, the project of the setting it changes, the job and project a lesson or a suggestion came from. The two
-- deployment-wide Google credential setters ask app.deployment_authority_refusal instead (the deployment's operator).
--
-- And no function fills a principal in any more. Fourteen of them did: coalesce(p_by, app.office_actor(p_office)),
-- so a caller that named nobody acted as the office's own person (the anti-pattern 0608 removed for 'grant', one
-- abstraction up). A caller now names who is acting or is refused.
--
--   approve_tool, decline_tool, revoke_tool, hq_staff_tool_set, hq_autonomy_set, say_in_project, send_to_agent,
--   browser_session_establish, browser_session_open        lose the default; the office check is asked by the app
--                                                           function itself, not only by its public wrapper
--   decide_output, decide_proposal, decide_suggestion, retract_lesson, hq_undo
--   hq_set_google_secret, hq_set_google_credentials, hq_set_slack_credentials, hq_forget_google, hq_disconnect
--   set_project_staff, set_project_instruction, create_automation, set_automation, remove_automation
--                                                           take p_by and ask
--
-- A test principal keeps exactly the reach it had: test traffic only. Two narrow cases keep 0614's existing reading:
-- granting or revoking a tool for a staff member whose slug is a harness label (the wrappers already allowed it), and
-- retracting a lesson the database already marks is_fixture. A proposal raised by a harness-labelled staff member or
-- delivered by a harness job is test traffic in the same sense.
--
-- Rewritten in place from the stored definitions (the 1074 / 1124 pattern), so whatever else each live function holds is
-- kept; every rewrite must find exactly the text it replaces or the migration stops. The bodies are otherwise unchanged.
-- Proof: scripts/isolated/authority-setters-390.ts.

create or replace function pg_temp.rewrite_390(p_fn regprocedure, p_pairs text[])
 returns void
 language plpgsql
as $f$
declare
  v_def text := pg_get_functiondef(p_fn);
  v_n   integer;
  i     integer;
begin
  if coalesce(array_length(p_pairs, 1), 0) % 2 <> 0 then
    raise exception '1136: % was given an odd number of texts', p_fn;
  end if;
  for i in 1 .. coalesce(array_length(p_pairs, 1), 0) / 2 loop
    v_n := (length(v_def) - length(replace(v_def, p_pairs[2 * i - 1], ''))) / length(p_pairs[2 * i - 1]);
    if v_n <> 1 then
      raise exception '1136: % holds % copies of the text rewrite % replaces, not one', p_fn, v_n, i;
    end if;
    v_def := replace(v_def, p_pairs[2 * i - 1], p_pairs[2 * i]);
  end loop;
  execute v_def;
end
$f$;

-- ==== 1. the doors that already asked in their wrapper: the app function asks too, and fills nobody in ===============

select pg_temp.rewrite_390('app.approve_tool(uuid, uuid, text, jsonb)', array[
$o$  p_by := coalesce(nullif(btrim(p_by), ''), app.office_actor(p_office));
$o$,
$n$  -- 1136 (#390): who approves is the caller's to prove. Nobody named is nobody, never the office's own person.
  if app.office_authority_refusal(p_office, p_by) is not null then
    return jsonb_build_object('error', app.office_authority_refusal(p_office, p_by));
  end if;
  p_by := btrim(p_by);
$n$]);

select pg_temp.rewrite_390('app.decline_tool(uuid, uuid, text, text)', array[
$o$  p_by := coalesce(nullif(btrim(p_by), ''), app.office_actor(p_office));
$o$,
$n$  -- 1136 (#390): who declines is the caller's to prove. Nobody named is nobody, never the office's own person.
  if app.office_authority_refusal(p_office, p_by) is not null then
    return jsonb_build_object('error', app.office_authority_refusal(p_office, p_by));
  end if;
  p_by := btrim(p_by);
$n$]);

select pg_temp.rewrite_390('app.revoke_tool(uuid, text, text, text)', array[
$o$  p_by := coalesce(nullif(btrim(p_by), ''), app.office_actor(p_office));
$o$,
$n$  -- 1136 (#390): who revokes is the caller's to prove. A test principal may revoke only from a test staff member (0614).
  if not (app.principal_kind(p_by) = 'harness' and app.harness_label(p_slug))
     and app.office_authority_refusal(p_office, p_by) is not null then
    return jsonb_build_object('error', app.office_authority_refusal(p_office, p_by));
  end if;
  p_by := btrim(p_by);
$n$]);

select pg_temp.rewrite_390('app.hq_staff_tool_set(uuid, text, text, boolean, text)', array[
$o$  p_by := coalesce(nullif(btrim(p_by), ''), app.office_actor(p_office));
$o$,
$n$  -- 1136 (#390): who grants is the caller's to prove. A test principal may change only a test staff member's tools (0614).
  if not (app.principal_kind(p_by) = 'harness' and app.harness_label(p_slug))
     and app.office_authority_refusal(p_office, p_by) is not null then
    return jsonb_build_object('error', app.office_authority_refusal(p_office, p_by));
  end if;
  p_by := btrim(p_by);
$n$]);

select pg_temp.rewrite_390('app.hq_autonomy_set(uuid, text, uuid, text, text)', array[
$o$  p_by := coalesce(nullif(btrim(p_by), ''), app.office_actor(p_office));
$o$,
$n$  -- 1136 (#390): who changes how much the office may do is the caller's to prove; a test principal only in a fixture.
  if app.office_authority_refusal(p_office, p_by, null, p_project_id) is not null then
    return jsonb_build_object('error', app.office_authority_refusal(p_office, p_by, null, p_project_id));
  end if;
  p_by := btrim(p_by);
$n$]);

select pg_temp.rewrite_390(
  'app.say_in_project(uuid, uuid, text, text, text[], text, text)', array[
$o$  p_by := coalesce(nullif(btrim(p_by), ''), app.office_actor(p_office));
  -- 0618: who may say something WHERE: a test principal speaks only in a fixture project.
  v_refusal := app.authority_refusal(p_by, null, p_project_id);
$o$,
$n$  -- 1136 (#390): who is speaking is the caller's to prove. Nobody named is nobody, never the office's own person.
  -- 0618: who may say something WHERE: a test principal speaks only in a fixture project.
  v_refusal := app.office_authority_refusal(p_office, p_by, null, p_project_id);
$n$]);

select pg_temp.rewrite_390(
  'app.send_to_agent(uuid, text, uuid, text, text, uuid, text, text)', array[
$o$  -- Nobody named means the office's own person, never a hard-coded one.
  v_by := coalesce(nullif(btrim(p_by), ''), app.office_actor(p_office));
$o$,
$n$  -- 1136 (#390): nobody named is nobody. Neither a hard-coded name nor the office's own person is filled in.
  v_by := btrim(coalesce(p_by, ''));
$n$,
$o$  v_refusal := app.authority_refusal(v_by, null, v_project);
$o$,
$n$  v_refusal := app.office_authority_refusal(p_office, v_by, null, v_project);
$n$]);

select pg_temp.rewrite_390(
  'app.browser_session_establish(uuid, uuid, text, text, text, text)', array[
$o$  perform app.require_office(p_office);
$o$,
$n$  perform app.require_office(p_office);
  -- 1136 (#390): who keeps a signed-in session for a project is the caller's to prove; a test principal only in a fixture.
  if app.office_authority_refusal(p_office, p_by, null, p_project) is not null then
    return jsonb_build_object('error', app.office_authority_refusal(p_office, p_by, null, p_project));
  end if;
$n$,
$o$coalesce(nullif(btrim(p_by), ''), app.office_actor(p_office))$o$,
$n$btrim(p_by)$n$]);

select pg_temp.rewrite_390(
  'app.browser_session_open(uuid, uuid, text, text, app.vault_secret_ref, text)', array[
$o$  perform app.require_office(p_office);
$o$,
$n$  perform app.require_office(p_office);
  -- 1136 (#390): the same question as browser_session_establish, asked by this door too.
  if app.office_authority_refusal(p_office, p_by, null, p_project) is not null then
    return jsonb_build_object('error', app.office_authority_refusal(p_office, p_by, null, p_project));
  end if;
$n$,
$o$coalesce(nullif(trim(coalesce(p_by, '')), ''), app.office_actor(p_office))$o$,
$n$btrim(p_by)$n$]);

-- ==== 2. decisions: an output, a proposal, a suggestion, a lesson, an undo ============================================

select pg_temp.rewrite_390('app.decide_output(uuid, uuid, text, text)', array[
$o$p_why text DEFAULT NULL::text)$o$,
$n$p_why text DEFAULT NULL::text, p_by text DEFAULT NULL::text)$n$,
$o$  perform app.require_office(p_office);
$o$,
$n$  perform app.require_office(p_office);
  -- 1136 (#390): refused before anything is read when nobody (or nobody known) is deciding.
  if app.principal_refusal(p_by) is not null then
    return jsonb_build_object('ok', false, 'error', app.principal_refusal(p_by));
  end if;
$n$,
$o$  if v_now is null then
    return jsonb_build_object('ok', false, 'error', 'no such output');
  end if;
$o$,
$n$  if v_now is null then
    return jsonb_build_object('ok', false, 'error', 'no such output');
  end if;
  -- 1136 (#390): and judged by the output's own job: a test principal decides only a test job's output.
  if app.office_authority_refusal(p_office, p_by, v_job) is not null then
    return jsonb_build_object('ok', false, 'error', app.office_authority_refusal(p_office, p_by, v_job));
  end if;
$n$]);

select pg_temp.rewrite_390('app.decide_proposal(uuid, uuid, text, text, text)', array[
$o$  v_argument text;
begin
$o$,
$n$  v_argument text;
  v_staff    text;
  v_job      uuid;
begin
$n$,
$o$  p_by := coalesce(nullif(btrim(p_by), ''), app.office_actor(p_office));
  select state, title, remedy, argument
    into v_was, v_title, v_remedy, v_argument
$o$,
$n$  -- 1136 (#390): refused before anything is read when nobody (or nobody known) is deciding.
  if app.principal_refusal(p_by) is not null then
    return jsonb_build_object('error', app.principal_refusal(p_by));
  end if;
  p_by := btrim(p_by);
  select state, title, remedy, argument, staff_slug, delivered_by_job
    into v_was, v_title, v_remedy, v_argument, v_staff, v_job
$n$,
$o$  if v_was is null then
    return jsonb_build_object('error', 'there is no such proposal');
  end if;
$o$,
$n$  if v_was is null then
    return jsonb_build_object('error', 'there is no such proposal');
  end if;
  -- 1136 (#390): a test principal decides only a proposal that is test traffic (a harness job or a harness staff member).
  if not (app.principal_kind(p_by) = 'harness' and app.harness_label(v_staff))
     and app.office_authority_refusal(p_office, p_by, v_job) is not null then
    return jsonb_build_object('error', app.office_authority_refusal(p_office, p_by, v_job));
  end if;
$n$]);

select pg_temp.rewrite_390('app.decide_suggestion(uuid, uuid, boolean, text)', array[
$o$  p_by := coalesce(nullif(btrim(p_by), ''), app.office_actor(p_office));
$o$,
$n$  -- 1136 (#390): refused before anything is read when nobody (or nobody known) is deciding.
  if app.principal_refusal(p_by) is not null then
    return jsonb_build_object('error', app.principal_refusal(p_by));
  end if;
  p_by := btrim(p_by);
$n$,
$o$  if s.suggestion_id is null then
    return jsonb_build_object('error', 'there is no such suggestion');
  end if;
$o$,
$n$  if s.suggestion_id is null then
    return jsonb_build_object('error', 'there is no such suggestion');
  end if;
  -- 1136 (#390): judged by where the suggestion came from: a test principal accepts only test traffic's suggestion.
  if app.office_authority_refusal(
       p_office, p_by,
       case when coalesce(s.offer_args ->> 'from_job', '') ~ '^[0-9a-fA-F-]{36}$' then (s.offer_args ->> 'from_job')::uuid end,
       coalesce(s.project_id,
                case when coalesce(s.offer_args ->> 'project_id', '') ~ '^[0-9a-fA-F-]{36}$'
                     then (s.offer_args ->> 'project_id')::uuid end)) is not null then
    return jsonb_build_object('error', app.office_authority_refusal(
       p_office, p_by,
       case when coalesce(s.offer_args ->> 'from_job', '') ~ '^[0-9a-fA-F-]{36}$' then (s.offer_args ->> 'from_job')::uuid end,
       coalesce(s.project_id,
                case when coalesce(s.offer_args ->> 'project_id', '') ~ '^[0-9a-fA-F-]{36}$'
                     then (s.offer_args ->> 'project_id')::uuid end)));
  end if;
$n$]);

select pg_temp.rewrite_390('app.retract_lesson(uuid, uuid, text, text)', array[
$o$  p_by := coalesce(nullif(btrim(p_by), ''), app.office_actor(p_office));
$o$,
$n$  -- 1136 (#390): refused before anything is read when nobody (or nobody known) is retracting.
  if app.principal_refusal(p_by) is not null then
    return jsonb_build_object('error', app.principal_refusal(p_by));
  end if;
  p_by := btrim(p_by);
$n$,
$o$  if not found then
    return jsonb_build_object('error', 'there is no such lesson');
  end if;
$o$,
$n$  if not found then
    return jsonb_build_object('error', 'there is no such lesson');
  end if;
  -- 1136 (#390): judged by the lesson's own job and project. A lesson the database marks as a fixture is test traffic.
  if not (app.principal_kind(p_by) = 'harness' and l.is_fixture)
     and app.office_authority_refusal(p_office, p_by, l.from_job, l.project_id) is not null then
    return jsonb_build_object('error', app.office_authority_refusal(p_office, p_by, l.from_job, l.project_id));
  end if;
$n$]);

select pg_temp.rewrite_390('app.hq_undo(uuid, text)', array[
$o$(p_office uuid, p_action_id text)$o$,
$n$(p_office uuid, p_action_id text, p_by text)$n$,
$o$  perform app.require_office(p_office);
$o$,
$n$  perform app.require_office(p_office);
  -- 1136 (#390): refused before anything is read when nobody (or nobody known) is asking.
  if app.principal_refusal(p_by) is not null then
    return jsonb_build_object('error', app.principal_refusal(p_by));
  end if;
$n$,
$o$    return jsonb_build_object('error', 'there is nothing here to undo');
  end if;
$o$,
$n$    return jsonb_build_object('error', 'there is nothing here to undo');
  end if;
  -- 1136 (#390): judged by the job that did it; a test principal undoes only test work.
  if app.office_authority_refusal(p_office, p_by, v_action.job_id) is not null then
    return jsonb_build_object('error', app.office_authority_refusal(p_office, p_by, v_action.job_id));
  end if;
$n$,
$o$app.request_undo(p_office, v_id, app.office_actor(p_office), 'studio')$o$,
$n$app.request_undo(p_office, v_id, btrim(p_by), 'studio')$n$]);

-- ==== 3. the credential setters ========================================================================================

select pg_temp.rewrite_390('app.hq_set_google_secret(text)', array[
$o$(p_secret text)$o$,
$n$(p_secret text, p_by text)$n$,
$o$  if v_secret = '' then
$o$,
$n$  -- 1136 (#390): the deployment's Google client secret is its operator's to set, asked here as well as at the gateway.
  if app.deployment_authority_refusal(p_by) is not null then
    return jsonb_build_object('error', app.deployment_authority_refusal(p_by));
  end if;
  if v_secret = '' then
$n$]);

select pg_temp.rewrite_390('app.hq_set_google_credentials(text, text)', array[
$o$(p_client_id text, p_secret text)$o$,
$n$(p_client_id text, p_secret text, p_by text)$n$,
$o$  if v_a = '' and v_b = '' then
$o$,
$n$  -- 1136 (#390): the deployment's Google client is its operator's to set, asked here as well as at the gateway.
  if app.deployment_authority_refusal(p_by) is not null then
    return jsonb_build_object('error', app.deployment_authority_refusal(p_by));
  end if;
  if v_a = '' and v_b = '' then
$n$]);

select pg_temp.rewrite_390('app.hq_set_slack_credentials(uuid, text, text)', array[
$o$p_signing_secret text)$o$,
$n$p_signing_secret text, p_by text)$n$,
$o$  if app.operator_refusal(p_office) is not null then
$o$,
$n$  -- 1136 (#390): the office's own person, asked of the principal - not only of whose office this is.
  if app.office_authority_refusal(p_office, p_by) is not null then
    return jsonb_build_object('error', app.office_authority_refusal(p_office, p_by));
  end if;
  if app.operator_refusal(p_office) is not null then
$n$]);

select pg_temp.rewrite_390('app.hq_forget_google(uuid)', array[
$o$(p_office uuid)$o$,
$n$(p_office uuid, p_by text)$n$,
$o$  if app.operator_refusal(p_office) is not null then
$o$,
$n$  -- 1136 (#390): the office's own person, asked of the principal - not only of whose office this is.
  if app.office_authority_refusal(p_office, p_by) is not null then
    return jsonb_build_object('error', app.office_authority_refusal(p_office, p_by));
  end if;
  if app.operator_refusal(p_office) is not null then
$n$]);

select pg_temp.rewrite_390('app.hq_disconnect(uuid, text)', array[
$o$(p_office uuid, p_service text)$o$,
$n$(p_office uuid, p_service text, p_by text)$n$,
$o$  if app.operator_refusal(p_office) is not null then
$o$,
$n$  -- 1136 (#390): the office's own person, asked of the principal - not only of whose office this is.
  if app.office_authority_refusal(p_office, p_by) is not null then
    return jsonb_build_object('error', app.office_authority_refusal(p_office, p_by));
  end if;
  if app.operator_refusal(p_office) is not null then
$n$,
$o$    perform app.hq_forget_google(p_office);
$o$,
$n$    perform app.hq_forget_google(p_office, p_by);
$n$]);

select pg_temp.rewrite_390('app.hq_disconnect_recording(uuid, text)', array[
$o$(p_office uuid, p_service text)$o$,
$n$(p_office uuid, p_service text, p_by text)$n$,
$o$  v_result := app.hq_disconnect(p_office, p_service);
$o$,
$n$  v_result := app.hq_disconnect(p_office, p_service, p_by);
$n$]);

-- ==== 4. what a project's team is told and when: staff, briefs, automations =============================================

select pg_temp.rewrite_390('app.set_project_staff(uuid, text, text, boolean, text)', array[
$o$  p_by := coalesce(nullif(btrim(p_by), ''), app.office_actor(p_office));
$o$,
$n$  -- 1136 (#390): refused before anything is read when nobody (or nobody known) is deciding.
  if app.principal_refusal(p_by) is not null then
    return jsonb_build_object('ok', false, 'error', app.principal_refusal(p_by));
  end if;
  p_by := btrim(p_by);
$n$,
$o$    return jsonb_build_object('ok', false, 'error', format('no active project called %s', p_slug));
  end if;
$o$,
$n$    return jsonb_build_object('ok', false, 'error', format('no active project called %s', p_slug));
  end if;
  -- 1136 (#390): judged by the project: a test principal changes only a fixture project's team.
  if app.office_authority_refusal(p_office, p_by, null, v_project) is not null then
    return jsonb_build_object('ok', false, 'error', app.office_authority_refusal(p_office, p_by, null, v_project));
  end if;
$n$]);

select pg_temp.rewrite_390('app.set_project_instruction(uuid, text, text, text, text)', array[
$o$  p_by := coalesce(nullif(btrim(p_by), ''), app.office_actor(p_office));
$o$,
$n$  -- 1136 (#390): refused before anything is read when nobody (or nobody known) is deciding.
  if app.principal_refusal(p_by) is not null then
    return jsonb_build_object('ok', false, 'error', app.principal_refusal(p_by));
  end if;
  p_by := btrim(p_by);
$n$,
$o$    return jsonb_build_object('ok', false, 'error', format('no active project called %s', p_slug));
  end if;
$o$,
$n$    return jsonb_build_object('ok', false, 'error', format('no active project called %s', p_slug));
  end if;
  -- 1136 (#390): judged by the project: a test principal briefs only a fixture project's team.
  if app.office_authority_refusal(p_office, p_by, null, v_project) is not null then
    return jsonb_build_object('ok', false, 'error', app.office_authority_refusal(p_office, p_by, null, v_project));
  end if;
$n$]);

select pg_temp.rewrite_390('app.create_automation(uuid, text, text, integer, text, text, text)', array[
$o$  p_by := coalesce(nullif(btrim(p_by), ''), app.office_actor(p_office));
$o$,
$n$  -- 1136 (#390): refused before anything is read when nobody (or nobody known) is deciding.
  if app.principal_refusal(p_by) is not null then
    return jsonb_build_object('ok', false, 'error', app.principal_refusal(p_by));
  end if;
  p_by := btrim(p_by);
$n$,
$o$    return jsonb_build_object('ok', false, 'error', format('no active project called %s', p_slug));
  end if;
$o$,
$n$    return jsonb_build_object('ok', false, 'error', format('no active project called %s', p_slug));
  end if;
  -- 1136 (#390): judged by the project: a test principal schedules work only in a fixture project.
  if app.office_authority_refusal(p_office, p_by, null, v_project) is not null then
    return jsonb_build_object('ok', false, 'error', app.office_authority_refusal(p_office, p_by, null, v_project));
  end if;
$n$]);

select pg_temp.rewrite_390('app.set_automation(uuid, text, boolean)', array[
$o$(p_office uuid, p_automation text, p_on boolean)$o$,
$n$(p_office uuid, p_automation text, p_on boolean, p_by text)$n$,
$o$declare v_kind text; v_by text;
$o$,
$n$declare v_kind text; v_by text; v_project uuid;
$n$,
$o$  select job_kind, created_by into v_kind, v_by
$o$,
$n$  -- 1136 (#390): refused before anything is read when nobody (or nobody known) is deciding.
  if app.principal_refusal(p_by) is not null then
    return jsonb_build_object('ok', false, 'error', app.principal_refusal(p_by));
  end if;
  select job_kind, created_by, project_id into v_kind, v_by, v_project
$n$,
$o$    return jsonb_build_object('ok', false, 'error', format('no automation called %s', p_automation));
  end if;
$o$,
$n$    return jsonb_build_object('ok', false, 'error', format('no automation called %s', p_automation));
  end if;
  -- 1136 (#390): judged by the automation's project: a test principal switches only a fixture project's.
  if app.office_authority_refusal(p_office, p_by, null, v_project) is not null then
    return jsonb_build_object('ok', false, 'error', app.office_authority_refusal(p_office, p_by, null, v_project));
  end if;
$n$]);

select pg_temp.rewrite_390('app.remove_automation(uuid, text)', array[
$o$(p_office uuid, p_automation text)$o$,
$n$(p_office uuid, p_automation text, p_by text)$n$,
$o$declare v_by text; v_kind text; v_what text;
$o$,
$n$declare v_by text; v_kind text; v_what text; v_project uuid;
$n$,
$o$  select created_by, job_kind, description into v_by, v_kind, v_what
$o$,
$n$  -- 1136 (#390): refused before anything is read when nobody (or nobody known) is deciding.
  if app.principal_refusal(p_by) is not null then
    return jsonb_build_object('ok', false, 'error', app.principal_refusal(p_by));
  end if;
  select created_by, job_kind, description, project_id into v_by, v_kind, v_what, v_project
$n$,
$o$    return jsonb_build_object('ok', false, 'error', format('no automation called %s', p_automation));
  end if;
$o$,
$n$    return jsonb_build_object('ok', false, 'error', format('no automation called %s', p_automation));
  end if;
  -- 1136 (#390): judged by the automation's project: a test principal removes only a fixture project's.
  if app.office_authority_refusal(p_office, p_by, null, v_project) is not null then
    return jsonb_build_object('ok', false, 'error', app.office_authority_refusal(p_office, p_by, null, v_project));
  end if;
$n$]);

-- ==== 5. the old signatures go, so nothing can reach a door that does not ask ========================================

drop function app.decide_output(uuid, uuid, text, text);
drop function app.hq_undo(uuid, text);
drop function app.hq_set_google_secret(text);
drop function app.hq_set_google_credentials(text, text);
drop function app.hq_set_slack_credentials(uuid, text, text);
drop function app.hq_forget_google(uuid);
drop function app.hq_disconnect(uuid, text);
drop function app.hq_disconnect_recording(uuid, text);
drop function app.set_automation(uuid, text, boolean);
drop function app.remove_automation(uuid, text);

-- A function made by CREATE carries PostgreSQL's default grant (EXECUTE to PUBLIC). The app functions are the owner's
-- alone, as their predecessors were (the worker calls them as the owner); the public ones are the gateway's.
do $grants$
declare
  f text;
begin
  foreach f in array array[
    'app.decide_output(uuid, uuid, text, text, text)',
    'app.hq_undo(uuid, text, text)',
    'app.hq_set_google_secret(text, text)',
    'app.hq_set_google_credentials(text, text, text)',
    'app.hq_set_slack_credentials(uuid, text, text, text)',
    'app.hq_forget_google(uuid, text)',
    'app.hq_disconnect(uuid, text, text)',
    'app.hq_disconnect_recording(uuid, text, text)',
    'app.set_automation(uuid, text, boolean, text)',
    'app.remove_automation(uuid, text, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
end
$grants$;

-- ==== 6. the public doors pass the person through; the app function asks ================================================

create or replace function public.decide_output(p_office uuid, p_output uuid, p_verdict text, p_why text default null,
                                                p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$ select app.decide_output(p_office, p_output, p_verdict, p_why, p_by) $function$;

create or replace function public.hq_undo(p_office uuid, p_action_id text, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$ select app.hq_undo(p_office, p_action_id, p_by) $function$;

create or replace function public.hq_set_google_secret(p_secret text, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$ select app.hq_set_google_secret(p_secret, p_by) $function$;

create or replace function public.hq_set_google_credentials(p_client_id text, p_secret text, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$ select app.hq_set_google_credentials(p_client_id, p_secret, p_by) $function$;

create or replace function public.hq_set_slack_credentials(p_office uuid, p_bot_token text, p_signing_secret text,
                                                           p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$ select app.hq_set_slack_credentials(p_office, p_bot_token, p_signing_secret, p_by) $function$;

create or replace function public.hq_forget_google(p_office uuid, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$ select app.hq_forget_google(p_office, p_by) $function$;

create or replace function public.hq_disconnect(p_office uuid, p_service text, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$ select app.hq_disconnect_recording(p_office, p_service, p_by) $function$;

create or replace function public.set_automation(p_office uuid, p_automation text, p_on boolean, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$ select app.set_automation(p_office, p_automation, p_on, p_by) $function$;

create or replace function public.remove_automation(p_office uuid, p_automation text, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$ select app.remove_automation(p_office, p_automation, p_by) $function$;

create or replace function public.decide_proposal(p_office uuid, p_proposal_id uuid, p_state text,
                                                  p_note text default null, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$ select app.decide_proposal(p_office, p_proposal_id, p_state, p_note, p_by) $function$;

create or replace function public.decide_suggestion(p_office uuid, p_suggestion_id uuid, p_accept boolean,
                                                    p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$ select app.decide_suggestion(p_office, p_suggestion_id, p_accept, p_by) $function$;

create or replace function public.retract_lesson(p_office uuid, p_lesson_id uuid, p_why text default null,
                                                 p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$ select app.retract_lesson(p_office, p_lesson_id, p_why, p_by) $function$;

create or replace function public.browser_session_establish(p_office uuid, p_project uuid, p_site text,
                                                            p_purpose text, p_jar text, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$ select app.browser_session_establish(p_office, p_project, p_site, p_purpose, p_jar, p_by) $function$;

create or replace function public.set_project_staff(p_office uuid, p_slug text, p_staff_slug text, p_on boolean,
                                                    p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$ select app.set_project_staff(p_office, p_slug, p_staff_slug, p_on, p_by) $function$;

create or replace function public.set_project_instruction(p_office uuid, p_slug text, p_staff_slug text,
                                                          p_instruction text default '', p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$ select app.set_project_instruction(p_office, p_slug, p_staff_slug, p_instruction, p_by) $function$;

create or replace function public.create_automation(p_office uuid, p_slug text, p_instruction text,
                                                    p_every_minutes integer default 1440, p_at_time text default null,
                                                    p_who text default null, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$ select app.create_automation(p_office, p_slug, p_instruction, p_every_minutes, p_at_time, p_who, p_by) $function$;

-- ==== 7. the controls, inside the migration ============================================================================

do $controls$
declare
  f text;
  v_def text;
begin
  -- Every door named above asks, in its app function.
  foreach f in array array[
    'app.approve_tool(uuid, uuid, text, jsonb)',
    'app.decline_tool(uuid, uuid, text, text)',
    'app.revoke_tool(uuid, text, text, text)',
    'app.hq_staff_tool_set(uuid, text, text, boolean, text)',
    'app.hq_autonomy_set(uuid, text, uuid, text, text)',
    'app.say_in_project(uuid, uuid, text, text, text[], text, text)',
    'app.send_to_agent(uuid, text, uuid, text, text, uuid, text, text)',
    'app.browser_session_establish(uuid, uuid, text, text, text, text)',
    'app.browser_session_open(uuid, uuid, text, text, app.vault_secret_ref, text)',
    'app.decide_output(uuid, uuid, text, text, text)',
    'app.decide_proposal(uuid, uuid, text, text, text)',
    'app.decide_suggestion(uuid, uuid, boolean, text)',
    'app.retract_lesson(uuid, uuid, text, text)',
    'app.hq_undo(uuid, text, text)',
    'app.hq_set_google_secret(text, text)',
    'app.hq_set_google_credentials(text, text, text)',
    'app.hq_set_slack_credentials(uuid, text, text, text)',
    'app.hq_forget_google(uuid, text)',
    'app.hq_disconnect(uuid, text, text)',
    'app.set_project_staff(uuid, text, text, boolean, text)',
    'app.set_project_instruction(uuid, text, text, text, text)',
    'app.create_automation(uuid, text, text, integer, text, text, text)',
    'app.set_automation(uuid, text, boolean, text)',
    'app.remove_automation(uuid, text, text)'
  ] loop
    v_def := pg_get_functiondef(f::regprocedure);
    if v_def !~ '(office|deployment)_authority_refusal\(' then
      raise exception '1136: % does not ask who is acting', f;
    end if;
    if v_def ~* 'coalesce\(\s*nullif\(\s*b?trim\([^;]*office_actor' or v_def ~ 'office_actor\(p_office\), ''studio''' then
      raise exception '1136: % still fills in a principal for its caller', f;
    end if;
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute')
       or has_function_privilege('service_role', f, 'execute') then
      raise exception '1136: % is reachable by a role other than its owner', f;
    end if;
  end loop;
  -- No argument of any function here defaults to a person.
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('app', 'public') and p.prokind in ('f', 'p')
                and pg_get_function_arguments(p.oid) ~ '\mp_(by|who|actor|answered_by|decided_by)\M[^,]*DEFAULT ''') then
    raise exception '1136: a principal argument still has a default';
  end if;
end
$controls$;

notify pgrst, 'reload schema';
