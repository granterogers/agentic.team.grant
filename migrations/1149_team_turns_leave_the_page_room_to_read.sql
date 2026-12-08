-- 1149 — team turns leave the page room to read (Team HQ QA handoff, 7 December 2026: F24)
--
-- F24: while several team turns ran, the office API answered in 10 to 30 seconds and then 502. The page's reads did not grow;
-- they waited. Every read in the statement record tops out just under eight seconds (the statement timeout), and the work running
-- beside them was the worker's, on the same small instance. Measured on 8 December with six team turns on the TEST office, two of
-- the worker's statements stood out besides the model ranking (which the worker now reads once per job kind, src/providers/router.ts):
--
-- 1. app.jobs_owing_a_word, asked on every worker pass: about 530 ms. Its window is a parameter, so its plan is generic, and the
--    generic plan walked every failed or cancelled job (7,630) and ran app.owed_a_word on each before asking whether the job had
--    ended within the window. It now starts from the transitions inside the window (an index exists on their time), materialised so
--    no plan can reorder it: 2.4 ms as a forced generic plan on production. Same rows: a job in failed or cancelled whose transition
--    into that state is inside the window.
--
-- 2. Slack's outcome narration (src/slack/narrate.ts) asks for jobs of one office that finished in the last six hours, and the only
--    way in was every routing decision (5,140) and a jobs lookup for each: 140 ms per pass. A partial index on finished jobs by
--    office and finish time lets it start from those six hours.

begin;

create or replace function app.jobs_owing_a_word(p_limit integer default 20, p_window interval default '00:30:00'::interval)
returns table(job_id uuid, correlation_id uuid, project_id uuid, kind text, office_id uuid)
language sql
stable security definer
set search_path to ''
as $function$
  -- 1149: from the transitions inside the window, not from every ended job (F24).
  with recent as materialized (
    select distinct t.job_id, t.to_state
      from public.job_state_transitions t
     where t.occurred_at > now() - p_window
       and t.to_state in ('failed', 'cancelled')
  )
  select j.job_id, j.correlation_id, j.project_id, j.kind::text, j.office_id
    from recent r
    join public.jobs j on j.job_id = r.job_id and j.state = r.to_state
   where exists (select 1 from public.offices o where o.office_id = j.office_id and o.state = 'active')
     and coalesce((j.pinned_config ->> 'last_word_told')::boolean, false) = false
     and coalesce((j.pinned_config ->> 'last_word_tries')::integer, 0) < 3
     and exists (select 1 from app.owed_a_word(j.job_id))
     and not app.harness_job(j.job_id)
   order by j.updated_at
   limit greatest(p_limit, 0)
$function$;

create index if not exists jobs_finished_by_office_idx
  on public.jobs (office_id, finished_at)
  where state in ('complete', 'failed', 'cancelled');

commit;
