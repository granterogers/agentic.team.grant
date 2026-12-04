-- 1137 - a standing yes asks whose office it is (#390, the three doors 1136 did not reach)
--
-- 1136 made every deciding door ask app.office_authority_refusal: not only "is this a principal the office knows, and
-- may a test principal decide this" (app.authority_refusal) but also "is this person the person THIS office belongs
-- to". Three doors still asked only the first question:
--
--   public.hq_grant_standing    gives a standing yes: the strongest permission an office holds (#389)
--   public.hq_revoke_standing   takes one away
--   app.hq_answer_blocker       answers a question, and an answer can grant a standing yes (0618)
--
-- The gateway takes p_office from the session and the chat paths take it from the job, so no caller is known to pass
-- another office's id; this is the same defence in depth 1136 gave the rest (ADR-0082). A non-person principal (a
-- test principal, a duty, the office itself) is judged exactly as before: office_authority_refusal adds its check
-- only for a person.
--
-- The wrappers are short SQL and are replaced whole. app.hq_answer_blocker is rewritten in place from its stored
-- definition (the 1074 / 1124 / 1136 pattern): every rewrite must find exactly the text it replaces, or this stops.
-- Proof: scripts/isolated/authority-setters-390.ts.

create or replace function pg_temp.rewrite_1137(p_fn regprocedure, p_pairs text[])
 returns void
 language plpgsql
as $f$
declare
  v_def text := pg_get_functiondef(p_fn);
  v_n   integer;
  i     integer;
begin
  if coalesce(array_length(p_pairs, 1), 0) % 2 <> 0 then
    raise exception '1137: % was given an odd number of texts', p_fn;
  end if;
  for i in 1 .. coalesce(array_length(p_pairs, 1), 0) / 2 loop
    v_n := (length(v_def) - length(replace(v_def, p_pairs[2 * i - 1], ''))) / length(p_pairs[2 * i - 1]);
    if v_n <> 1 then
      raise exception '1137: % holds % copies of the text rewrite % replaces, not one', p_fn, v_n, i;
    end if;
    v_def := replace(v_def, p_pairs[2 * i - 1], p_pairs[2 * i]);
  end loop;
  execute v_def;
end
$f$;

-- ==== 1. answering a question ======================================================================================

select pg_temp.rewrite_1137('app.hq_answer_blocker(uuid, uuid, text, text)', array[
$o$  v_refusal := app.authority_refusal(v_by, b.job_id, b.project_id);
$o$,
$n$  -- 1137 (#390): and the person answering is the person this office belongs to.
  v_refusal := app.office_authority_refusal(p_office, v_by, b.job_id, b.project_id);
$n$,
$o$    v_refusal := app.authority_refusal(v_by, null, b.project_id);
$o$,
$n$    v_refusal := app.office_authority_refusal(p_office, v_by, null, b.project_id);
$n$]);

-- ==== 2. giving and taking away a standing yes =====================================================================

create or replace function public.hq_grant_standing(p_office uuid, p_tool text, p_reason text,
                                                    p_project uuid default null,
                                                    p_until timestamp with time zone default null,
                                                    p_by text default null)
 returns jsonb
 language sql
 security definer
 set search_path to ''
as $function$
  -- 1137 (#390): the office check, not only the principal check.
  select case when app.office_authority_refusal(p_office, p_by, null, p_project) is not null
              then jsonb_build_object('error', app.office_authority_refusal(p_office, p_by, null, p_project))
              else app.grant_standing(p_office, p_tool, p_project, p_reason, btrim(p_by), p_until) end
$function$;

create or replace function public.hq_revoke_standing(p_office uuid, p_authorization uuid,
                                                     p_reason text default null, p_by text default null)
 returns jsonb
 language sql
 security definer
 set search_path to ''
as $function$
  -- 1137 (#390): the office check, not only the principal check.
  select case when app.office_authority_refusal(p_office, p_by, null,
                     (select project_id from public.standing_authorizations
                       where authorization_id = p_authorization and office_id = p_office)) is not null
              then jsonb_build_object('error', app.office_authority_refusal(p_office, p_by, null,
                     (select project_id from public.standing_authorizations
                       where authorization_id = p_authorization and office_id = p_office)))
              else app.revoke_standing(p_office, p_authorization, p_reason) end
$function$;
