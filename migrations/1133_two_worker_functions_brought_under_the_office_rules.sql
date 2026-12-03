-- Two worker functions brought under the office rules (check:office-conversion, 3 December 2026).
--
-- Reviewing the twelve functions added since the conversion manifest was written found two that break the recipe
-- (docs/multi-user/P3-CONVERSION-RECIPE.md section 9):
--
-- 1. app.reassign_failed_specialist (1080) kept PostgreSQL's default grant, so PUBLIC (and with it anon and authenticated)
--    held EXECUTE on a SECURITY DEFINER function that enqueues work. Neither browser role has USAGE on the app schema, so it
--    was not reachable, but a worker function is service-only by rule and the override check requires it. The worker calls
--    it as the database owner, which keeps its right.
--
-- 2. app.deliveries_to_redrive (1047) is a deployment scan that moves work toward running (it re-sends a finished answer),
--    and it did not skip an office that is not active, as every other such scan has since 0681. A disabled office's
--    claimed result is now left alone. The body is 1047's otherwise unchanged.

revoke all on function app.reassign_failed_specialist(uuid) from public, anon, authenticated;

create or replace function app.deliveries_to_redrive(p_limit integer default 10)
 returns table(job_id uuid, output_id uuid)
 language sql
 stable security definer
 set search_path to ''
as $function$
  select x.job_id, x.output_id
    from (
      select distinct on (d.job_id) d.job_id, d.lease_expires_at,
             (select o.output_id from public.outputs o where o.job_id = d.job_id
               order by o.created_at desc limit 1) as output_id
        from public.deliveries d
        join public.jobs j on j.job_id = d.job_id and j.office_id = d.office_id
        join public.offices f on f.office_id = d.office_id and f.state = 'active'
       where d.state = 'claimed' and d.lease_expires_at < app.now_utc()
         and d.send_started_at is null
         and d.purpose = 'result'
         and d.dedupe_key like 'job:' || d.job_id::text || ':%'
         and j.state = 'complete' and j.announce
         and not app.harness_job(j.job_id)
       order by d.job_id, d.lease_expires_at
    ) x
   where x.output_id is not null
   order by x.lease_expires_at
   limit greatest(1, least(coalesce(p_limit, 10), 50));
$function$;

do $drive$
begin
  if has_function_privilege('anon', 'app.reassign_failed_specialist(uuid)', 'execute')
     or has_function_privilege('authenticated', 'app.reassign_failed_specialist(uuid)', 'execute')
     or has_function_privilege('public', 'app.reassign_failed_specialist(uuid)', 'execute') then
    raise exception 'a browser role can still execute app.reassign_failed_specialist';
  end if;
  if position('f.state = ''active''' in pg_get_functiondef('app.deliveries_to_redrive(integer)'::regprocedure)) = 0 then
    raise exception 'deliveries_to_redrive still sweeps an office that is not active';
  end if;
end
$drive$;
