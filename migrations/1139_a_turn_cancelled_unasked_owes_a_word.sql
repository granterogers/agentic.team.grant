-- 1139 - a turn cancelled without his asking owes him a word (#365)
--
-- 0571 / 1024 made a turn that dies owe the person who asked a sentence, and the worker sweeps
-- app.jobs_owing_a_word every tick, so a death SQL caused is told as well as one the worker caused. Only `failed`
-- counted. On 13 September a dashboard turn went queued -> cancelled fifteen seconds after he asked: no reason, no stop
-- request, no delivery. He asked, and the office said nothing at all.
--
-- Who asked for a stop is already recorded: app.request_stop sets stop_requested_at / stop_requested_by. Its sibling
-- app.stop_conversation_work does not, and needs nothing here: it cancels only the work a turn HANDED ON (descendants,
-- never the turns themselves, app.conversation_work's `handed_on`), and a child step is never owed a word.
--
-- A cancellation owes a word when ALL of these hold:
--   * it is a root turn (the existing root-only rule; a branch or step is answered by its parent),
--   * nobody asked for it (stop_requested_at and stop_requested_by are both null),
--   * it carries NO stated reason (state_reason blank). Every deliberate canceller in this repository states one: a
--     suite teardown, purge:fixtures, closure scripts, app.cancel_group, the branch trigger. Production holds
--     hundreds of reasoned cancels of test traffic that app.harness_job does not recognise ("verify-boundary
--     teardown", "verify:knowledge fixture retired"); speaking for those would send an apology to a real chat for a
--     test. A cancel with no reason is the #365 shape exactly: indistinguishable from work silently destroyed.
--   * it is not harness traffic, and nothing was delivered for it (unchanged).
--
-- The sweep keeps its 30-minute window, so applying this tells nobody about an old cancellation. Measured on
-- production before writing it: three unasked, unreasoned root cancels with a real origin ever, the newest 3 October.
--
-- Proof: scripts/isolated/cancelled-owes-a-word-365.ts.

-- ==== 1. who is owed a word =========================================================================================

create or replace function app.owed_a_word(p_job_id uuid)
 returns table(channel text, account_ref text, target_ref text, thread_ref text, kind text)
 language sql
 stable security definer
 set search_path to ''
as $function$
  select c.origin_channel::text,
         split_part(c.origin_ref, ':', 1)::text,
         split_part(c.origin_ref, ':', 1)::text,
         nullif(split_part(c.origin_ref, ':', 2), '')::text,
         j.kind::text
    from public.jobs j
    join public.inbound_commands c
      on c.command_id = coalesce(nullif(j.pinned_config ->> 'command_id', '')::uuid,
                                 (select ic.command_id from public.inbound_commands ic
                                   where ic.job_id = coalesce(j.root_job_id, j.job_id) limit 1))
     -- the command a job points at is data; it is owed a word only on a command of the job's OWN office
     and c.office_id = j.office_id
   where j.job_id = p_job_id
     and (j.state = 'failed'
          or (j.state = 'paused'
              and exists (select 1 from public.job_pauses p
                           where p.job_id = j.job_id and p.resumed_at is null and p.resumable = false)
              and not exists (select 1 from public.blockers b
                               where b.job_id = j.job_id and b.state = 'open')
              and not app.harness_job(j.job_id))
          -- 1139 (#365): cancelled, nobody asked, and nothing says why
          or (j.state = 'cancelled'
              and j.stop_requested_at is null
              and j.stop_requested_by is null
              and coalesce(btrim(j.state_reason), '') = ''
              and not app.harness_job(j.job_id)))
     and (j.parent_job_id is null or j.state = 'paused')
     and c.origin_channel in ('telegram', 'slack', 'teamhq', 'voice')
     and coalesce(nullif(btrim(c.origin_ref), ''), '') <> ''
     and not exists (select 1 from public.deliveries d where d.job_id = j.job_id)
$function$;

comment on function app.owed_a_word(uuid) is
  'Who is owed a sentence because this turn died without one: failed, paused for good, or (1139, #365) cancelled with no stop request and no stated reason. Empty for a retry, a duty, a child, a turn that already answered, or one with nowhere to reply to. Containment is app.claim_delivery''s, not this function''s.';

-- ==== 2. the sweep lists a cancellation as well as a failure =======================================================

create or replace function app.jobs_owing_a_word(p_limit integer default 20, p_window interval default '00:30:00'::interval)
 returns table(job_id uuid, correlation_id uuid, project_id uuid, kind text, office_id uuid)
 language sql
 stable security definer
 set search_path to ''
as $function$
  select j.job_id, j.correlation_id, j.project_id, j.kind::text, j.office_id
    from public.jobs j
   where j.state in ('failed', 'cancelled')
     and exists (select 1 from public.offices o where o.office_id = j.office_id and o.state = 'active')
     -- it reached that state recently: applying a change never apologises for an old one
     and exists (select 1 from public.job_state_transitions t
                  where t.job_id = j.job_id and t.to_state = j.state
                    and t.occurred_at > now() - p_window)
     and coalesce((j.pinned_config ->> 'last_word_told')::boolean, false) = false
     and coalesce((j.pinned_config ->> 'last_word_tries')::integer, 0) < 3
     and exists (select 1 from app.owed_a_word(j.job_id))
     and not app.harness_job(j.job_id)
   order by j.updated_at
   limit greatest(p_limit, 0)
$function$;

-- ==== 3. and the once-only claim accepts it ========================================================================

create or replace function app.claim_last_word(p_job_id uuid)
 returns boolean
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_won boolean;
begin
  update public.jobs j
     set pinned_config = coalesce(j.pinned_config, '{}'::jsonb)
           || jsonb_build_object(
                'last_word_tries', coalesce((j.pinned_config ->> 'last_word_tries')::integer, 0) + 1,
                'last_word_at', to_char(clock_timestamp() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
   where j.job_id = p_job_id
     and j.state in ('failed', 'paused', 'cancelled')
     and coalesce((j.pinned_config ->> 'last_word_told')::boolean, false) = false
     and coalesce((j.pinned_config ->> 'last_word_tries')::integer, 0) < 3
     and (nullif(j.pinned_config ->> 'last_word_at', '') is null
          or (j.pinned_config ->> 'last_word_at')::timestamptz < clock_timestamp() - interval '2 minutes')
  returning true into v_won;
  return coalesce(v_won, false);
end
$function$;
