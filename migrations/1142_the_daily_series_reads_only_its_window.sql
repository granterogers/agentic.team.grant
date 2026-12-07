-- 1142: the daily series reads only the days it draws.
--
-- app.hq_series (0752) grouped the office's ENTIRE history of inference calls, completed jobs and sent messages by day,
-- and only then joined the result to the last 7 to 90 days. Every call paid for every day there has ever been: on
-- 7 December 2026 it took 20 to 22 seconds for the TEST office (340,653 job transitions are scanned to find the
-- completed ones), so the hq-api `series` section ran past the 8 second statement budget and answered 502
-- ("upstream failed"), and verify:hq's two series checks failed with it.
--
-- Each source is now filtered to the window before it is grouped. The window starts at local midnight of the first day
-- drawn, in the office owner's time zone, which is exactly the set of rows whose local date the old join kept: a row's
-- local date is on or after the first day if and only if its timestamp is on or after that day's local midnight. Rows
-- after today were already dropped by the join and still are. The output is unchanged; the proof is
-- scripts/isolated/hq-series-window.ts (0752's body and this one, on the same rows, give the same answer, and the
-- in-window counts are the seeded ones).
--
-- The completed-jobs leg now starts from (to_state, occurred_at), which job_transitions_state_time_idx already indexes.

create or replace function app.hq_series(p_office uuid, p_days integer DEFAULT 30)
 returns jsonb
 language plpgsql
 STABLE SECURITY DEFINER
 set search_path to ''
as $function$
declare
  v_days  integer := least(greatest(p_days, 7), 90);
  v_tz    text := coalesce(
            (select value #>> '{}' from public.system_config where key = 'grant.timezone'),
            'UTC');
  v_today date;
  v_from  date;
  v_since timestamptz;
begin
  perform app.require_office(p_office);
  v_today := (app.now_utc() at time zone v_tz)::date;
  v_from  := v_today - (v_days - 1);
  v_since := v_from::timestamp at time zone v_tz;
  return (
  with days as (
    select (generate_series(v_from, v_today, interval '1 day'))::date as day
  )
  select jsonb_build_object(
    'timezone', v_tz,
    'days', v_days,
    'inference_cost_usd', coalesce((
      select jsonb_agg(jsonb_build_array(d.day, round(coalesce(u.cost, 0), 6)) order by d.day)
      from days d
      left join (
        select (occurred_at at time zone v_tz)::date as day,
               sum(cost_usd) as cost
        from public.inference_usage
        where office_id = p_office and occurred_at >= v_since
        group by 1
      ) u on u.day = d.day
    ), '[]'::jsonb),
    'inference_calls', coalesce((
      select jsonb_agg(jsonb_build_array(d.day, coalesce(u.n, 0)) order by d.day)
      from days d
      left join (
        select (occurred_at at time zone v_tz)::date as day,
               count(*)::int as n
        from public.inference_usage
        where office_id = p_office and occurred_at >= v_since
        group by 1
      ) u on u.day = d.day
    ), '[]'::jsonb),
    'jobs_completed', coalesce((
      select jsonb_agg(jsonb_build_array(d.day, coalesce(j.n, 0)) order by d.day)
      from days d
      left join (
        select (t.occurred_at at time zone v_tz)::date as day,
               count(*)::int as n
        from public.job_state_transitions t
        join public.jobs jx on jx.job_id = t.job_id
        where t.to_state = 'complete'
          and t.occurred_at >= v_since
          and jx.office_id = p_office
        group by 1
      ) j on j.day = d.day
    ), '[]'::jsonb),
    'messages_sent', coalesce((
      select jsonb_agg(jsonb_build_array(d.day, coalesce(m.n, 0)) order by d.day)
      from days d
      left join (
        select (sent_at at time zone v_tz)::date as day,
               count(*)::int as n
        from public.deliveries
        where office_id = p_office and sent_at >= v_since
        group by 1
      ) m on m.day = d.day
    ), '[]'::jsonb)
  )
  );
end
$function$;
revoke all on function app.hq_series(uuid, integer) from public, anon, authenticated, service_role;
