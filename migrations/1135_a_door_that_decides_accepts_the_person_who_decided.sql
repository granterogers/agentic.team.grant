-- 1135 - a door that decides accepts the person who decided (#390, step 1 of 2)
--
-- Run 3 (#385) put the database's own principal check, app.authority_refusal, on the functions through which a person
-- answers a question, grants reach or speaks. Sixteen other doors that decide something were still guarded ONLY by the
-- gateway: the gateway required a signed-in person, but the function never asked who, so service-role code or a
-- future gateway bug could reach them as nobody. Several of them also filled a missing principal in for the caller
-- (coalesce(p_by, app.office_actor(p_office))), which is a default principal by another name.
--
-- Closing that is a change to what the deployed gateway sends, so it is done in two migrations and one deploy, in this
-- order, and no moment in between is less safe than today:
--
--   1135 (this file)  the doors ACCEPT the person. Each public function the gateway calls for these actions takes
--                     p_by (default null). When the gateway sends it, it must be the office's own person (or the
--                     deployment's operator, for the two deployment-wide Google credentials); when it does not send it,
--                     the function behaves exactly as before. The deployed gateway keeps working unchanged.
--   deploy hq-api     the gateway's `by: 'p_by'` entries for these actions supply the verified principal, and discard
--                     whatever a page sent under that name (before this, a page could put any name in p_by on the five
--                     actions that already carried the argument).
--   1136              the doors ASK. The app functions refuse a missing, unknown, test or other office's principal,
--                     with the job or project each can prove, and no function fills a principal in any more.
--
-- Applying 1136 before the gateway is deployed does not open anything: the old gateway sends no p_by for these actions,
-- so they would be refused by name until the deploy. Deploying the gateway before this file would break the sixteen
-- actions (PostgREST finds no function with a p_by argument), so this file goes first.
--
-- A test principal (a harness session) never reached these actions through the gateway, because none of them carried
-- `by`. Adding `by` lets it reach them, so until 1136 judges it by the job or project concerned, this step refuses it
-- outright: with no context, app.authority_refusal refuses every test principal.

-- WHO IS ANSWERING, FOR WHICH OFFICE. app.authority_refusal says what KIND of principal may decide (a person; a test
-- principal only on test traffic; never a guest or an unknown). It does not say whose office: a person of office A was
-- accepted by a function acting in office B. An office belongs to one person (offices.auth_user_id), and
-- app.office_actor names them, so a person who is not that person is refused here.
create or replace function app.office_authority_refusal(
  p_office uuid, p_by text, p_job uuid default null, p_project uuid default null)
 returns text
 language sql
 stable security definer
 set search_path to ''
as $function$
  select coalesce(
    app.authority_refusal(p_by, p_job, p_project),
    case when app.principal_kind(p_by) = 'person'
              and app.office_actor(p_office) is distinct from btrim(p_by)
         then 'That is not the person this office belongs to, so this was not done.' end)
$function$;

-- A change shared by the whole deployment (the bare Google client credential, deployment settings, the staff list) is
-- the deployment operator's. The gateway already refuses anyone else (OPERATOR_ONLY); this is the same rule asked by the
-- function itself, of the principal the gateway names.
create or replace function app.deployment_authority_refusal(p_by text)
 returns text
 language sql
 stable security definer
 set search_path to ''
as $function$
  select coalesce(
    app.authority_refusal(p_by, null, null),
    case when not public.deployment_operator(p_by)
         then 'This changes something shared by the whole deployment, so only its operator can do it.' end)
$function$;

revoke all on function app.office_authority_refusal(uuid, text, uuid, uuid) from public, anon, authenticated;
revoke all on function app.deployment_authority_refusal(text) from public, anon, authenticated;

-- ---- the doors whose public function did not take p_by: a new signature, the old one dropped ---------------------------

drop function if exists public.decide_output(uuid, uuid, text, text);
create function public.decide_output(p_office uuid, p_output uuid, p_verdict text, p_why text default null,
                                     p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$
  select case when p_by is not null and app.office_authority_refusal(p_office, p_by) is not null
              then jsonb_build_object('ok', false, 'error', app.office_authority_refusal(p_office, p_by))
              else app.decide_output(p_office, p_output, p_verdict, p_why) end
$function$;

drop function if exists public.hq_undo(uuid, text);
create function public.hq_undo(p_office uuid, p_action_id text, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$
  select case when p_by is not null and app.office_authority_refusal(p_office, p_by) is not null
              then jsonb_build_object('error', app.office_authority_refusal(p_office, p_by))
              else app.hq_undo(p_office, p_action_id) end
$function$;

drop function if exists public.hq_set_google_secret(text);
create function public.hq_set_google_secret(p_secret text, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$
  select case when p_by is not null and app.deployment_authority_refusal(p_by) is not null
              then jsonb_build_object('error', app.deployment_authority_refusal(p_by))
              else app.hq_set_google_secret(p_secret) end
$function$;

drop function if exists public.hq_set_google_credentials(text, text);
create function public.hq_set_google_credentials(p_client_id text, p_secret text, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$
  select case when p_by is not null and app.deployment_authority_refusal(p_by) is not null
              then jsonb_build_object('error', app.deployment_authority_refusal(p_by))
              else app.hq_set_google_credentials(p_client_id, p_secret) end
$function$;

drop function if exists public.hq_set_slack_credentials(uuid, text, text);
create function public.hq_set_slack_credentials(p_office uuid, p_bot_token text, p_signing_secret text,
                                                p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$
  select case when p_by is not null and app.office_authority_refusal(p_office, p_by) is not null
              then jsonb_build_object('error', app.office_authority_refusal(p_office, p_by))
              else app.hq_set_slack_credentials(p_office, p_bot_token, p_signing_secret) end
$function$;

drop function if exists public.hq_forget_google(uuid);
create function public.hq_forget_google(p_office uuid, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$
  select case when p_by is not null and app.office_authority_refusal(p_office, p_by) is not null
              then jsonb_build_object('error', app.office_authority_refusal(p_office, p_by))
              else app.hq_forget_google(p_office) end
$function$;

drop function if exists public.hq_disconnect(uuid, text);
create function public.hq_disconnect(p_office uuid, p_service text, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$
  select case when p_by is not null and app.office_authority_refusal(p_office, p_by) is not null
              then jsonb_build_object('error', app.office_authority_refusal(p_office, p_by))
              else app.hq_disconnect_recording(p_office, p_service) end
$function$;

drop function if exists public.set_automation(uuid, text, boolean);
create function public.set_automation(p_office uuid, p_automation text, p_on boolean, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$
  select case when p_by is not null and app.office_authority_refusal(p_office, p_by) is not null
              then jsonb_build_object('ok', false, 'error', app.office_authority_refusal(p_office, p_by))
              else app.set_automation(p_office, p_automation, p_on) end
$function$;

drop function if exists public.remove_automation(uuid, text);
create function public.remove_automation(p_office uuid, p_automation text, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$
  select case when p_by is not null and app.office_authority_refusal(p_office, p_by) is not null
              then jsonb_build_object('ok', false, 'error', app.office_authority_refusal(p_office, p_by))
              else app.remove_automation(p_office, p_automation) end
$function$;

-- ---- the doors that already took p_by but never had it from the gateway: same signature, the name now checked ---------

create or replace function public.decide_proposal(p_office uuid, p_proposal_id uuid, p_state text,
                                                  p_note text default null, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$
  select case when p_by is not null and app.office_authority_refusal(p_office, p_by) is not null
              then jsonb_build_object('error', app.office_authority_refusal(p_office, p_by))
              else app.decide_proposal(p_office, p_proposal_id, p_state, p_note, p_by) end
$function$;

create or replace function public.decide_suggestion(p_office uuid, p_suggestion_id uuid, p_accept boolean,
                                                    p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$
  select case when p_by is not null and app.office_authority_refusal(p_office, p_by) is not null
              then jsonb_build_object('error', app.office_authority_refusal(p_office, p_by))
              else app.decide_suggestion(p_office, p_suggestion_id, p_accept, p_by) end
$function$;

create or replace function public.retract_lesson(p_office uuid, p_lesson_id uuid, p_why text default null,
                                                 p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$
  select case when p_by is not null and app.office_authority_refusal(p_office, p_by) is not null
              then jsonb_build_object('error', app.office_authority_refusal(p_office, p_by))
              else app.retract_lesson(p_office, p_lesson_id, p_why, p_by) end
$function$;

create or replace function public.browser_session_establish(p_office uuid, p_project uuid, p_site text,
                                                            p_purpose text, p_jar text, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$
  select case when p_by is not null and app.office_authority_refusal(p_office, p_by) is not null
              then jsonb_build_object('error', app.office_authority_refusal(p_office, p_by))
              else app.browser_session_establish(p_office, p_project, p_site, p_purpose, p_jar, p_by) end
$function$;

create or replace function public.set_project_staff(p_office uuid, p_slug text, p_staff_slug text, p_on boolean,
                                                    p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$
  select case when p_by is not null and app.office_authority_refusal(p_office, p_by) is not null
              then jsonb_build_object('ok', false, 'error', app.office_authority_refusal(p_office, p_by))
              else app.set_project_staff(p_office, p_slug, p_staff_slug, p_on, p_by) end
$function$;

create or replace function public.set_project_instruction(p_office uuid, p_slug text, p_staff_slug text,
                                                          p_instruction text default '', p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$
  select case when p_by is not null and app.office_authority_refusal(p_office, p_by) is not null
              then jsonb_build_object('ok', false, 'error', app.office_authority_refusal(p_office, p_by))
              else app.set_project_instruction(p_office, p_slug, p_staff_slug, p_instruction, p_by) end
$function$;

create or replace function public.create_automation(p_office uuid, p_slug text, p_instruction text,
                                                    p_every_minutes integer default 1440, p_at_time text default null,
                                                    p_who text default null, p_by text default null)
 returns jsonb language sql security definer set search_path to 'public', 'pg_catalog'
as $function$
  select case when p_by is not null and app.office_authority_refusal(p_office, p_by) is not null
              then jsonb_build_object('ok', false, 'error', app.office_authority_refusal(p_office, p_by))
              else app.create_automation(p_office, p_slug, p_instruction, p_every_minutes, p_at_time, p_who, p_by) end
$function$;

-- ---- grants: exactly as before. The gateway's key (service_role) and the owner; never a browser role -----------------

do $grants$
declare
  f text;
begin
  foreach f in array array[
    'public.decide_output(uuid, uuid, text, text, text)',
    'public.hq_undo(uuid, text, text)',
    'public.hq_set_google_secret(text, text)',
    'public.hq_set_google_credentials(text, text, text)',
    'public.hq_set_slack_credentials(uuid, text, text, text)',
    'public.hq_forget_google(uuid, text)',
    'public.hq_disconnect(uuid, text, text)',
    'public.set_automation(uuid, text, boolean, text)',
    'public.remove_automation(uuid, text, text)',
    'public.decide_proposal(uuid, uuid, text, text, text)',
    'public.decide_suggestion(uuid, uuid, boolean, text)',
    'public.retract_lesson(uuid, uuid, text, text)',
    'public.browser_session_establish(uuid, uuid, text, text, text, text)',
    'public.set_project_staff(uuid, text, text, boolean, text)',
    'public.set_project_instruction(uuid, text, text, text, text)',
    'public.create_automation(uuid, text, text, integer, text, text, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute') then
      raise exception '% is reachable by a browser role', f;
    end if;
  end loop;
end
$grants$;

notify pgrst, 'reload schema';
