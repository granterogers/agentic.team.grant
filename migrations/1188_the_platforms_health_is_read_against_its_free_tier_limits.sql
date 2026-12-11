-- 1188 - the platform's health is read against its free-tier limits, in Settings > Usage and health (ADR-0102).
--
-- Grant, 11 December 2026: a "Health of the application" window that shows the health and usage of the Supabase project
-- and the Vercel account against the free tier, so nothing "goes topsy-turvy". On the same day the backups bucket held
-- 839 MB of a 1 GB Storage allowance and the nightly prune had refused two nights running (the four-week policy named
-- five or six runs, more than its three-a-night limit), and nothing on the page said so: app.free_tier_headroom (0180,
-- 1045) gave the database and storage totals and the job_steps row held the refusal, and no screen put the two together.
--
-- WHAT THIS ADDS
--
--   public.system_config 'platform.free_tier_limits'   THE ONE PLACE the limits and the thresholds live, each limit with
--                                                       its source. The page, the gateway's API panels (through this
--                                                       function's answer) and the proof all read this row; nothing
--                                                       else holds a number. Editable without a deploy.
--   app.platform_level(percent, orange, red)           green / orange / red / unknown for a share of a limit.
--   app.platform_health(office)                        the operator's office only (anyone else: operator_required, and
--                                                       nothing measured). Measured here, with no token: the database
--                                                       against its limit, Storage per bucket against its limit, the
--                                                       backups (finished runs, interrupted runs and their bytes, the
--                                                       newest backup's age, the last nightly backup job, and the last
--                                                       prune step's outcome: a refusal is ORANGE and its sentence is
--                                                       shown), connections against max_connections, the table cache
--                                                       hit rate, pg_cron failures in 24 hours, the worker heartbeat's
--                                                       age, and the five largest tables. Plus which platform tokens
--                                                       the vault holds (names only) and the cached API readings.
--   app.platform_readings                              the last Supabase Management API and Vercel readings the gateway
--                                                       made (numbers only, never a token), so opening Settings does not
--                                                       call the APIs again within ten minutes. In `app`, not `public`:
--                                                       a cache of the deployment's own numbers, served by no PostgREST
--                                                       table and owned by no office.
--   public.platform_reading_put(office, operator, source, reading)   the gateway's write to that cache.
--   public.platform_api_token(office, operator, service)             the gateway's read of `supabase.management_token`
--                                                       or `vercel.api_token`, for the operator acting as their own
--                                                       office only. The value goes to the gateway and never further.
--   public.hq_set_platform_token(office, service, token, by)         the Settings form's save: the office's own person,
--                                                       the operator's office, the token's shape checked; it drops the
--                                                       cached reading so the next read uses the new token.
--   app.credential_class: `vercel.api_token` is `infra` (`supabase.%` already is), so check:system-secrets classifies it.
--
-- Thresholds (stated in the limits row): ORANGE at 70 percent of a limit, RED at 85. A refused prune is orange. Any
-- Supabase service that is not healthy is red (the gateway's panel). Cache hit rate orange below 99, red below 95.
-- Heartbeat orange after 5 minutes, red after 15. pg_cron failures in 24 hours: orange from 1, red from 5.
--
-- Proof: scripts/isolated/platform-health-1188.ts.

begin;

-- ------------------------------------------------------------------------------------------------ the one place

insert into public.system_config (key, value, description)
values (
  'platform.free_tier_limits',
  jsonb_build_object(
    'orange_percent', 70,
    'red_percent', 85,
    'supabase', jsonb_build_object(
      'database_bytes', 500000000,
      'storage_bytes', 1000000000,
      'source', 'supabase.com/pricing, Free plan: 500 MB database, 1 GB file storage (decimal, the conservative reading; '
                || 'the same lines as src/ops/capacity.ts). Read 11 December 2026.'),
    'vercel', jsonb_build_object(
      'data_transfer_bytes', 100000000000,
      'edge_requests', 1000000,
      'function_invocations', 1000000,
      'function_gb_hours', 100,
      'source', 'vercel.com/docs/limits, Hobby plan, per 30 days: 100 GB fast data transfer, 1,000,000 edge requests, '
                || '1,000,000 function invocations, 100 GB-hours of function duration. Read 11 December 2026.'),
    'cache_hit_orange_below', 99,
    'cache_hit_red_below', 95,
    'heartbeat_orange_minutes', 5,
    'heartbeat_red_minutes', 15,
    'cron_failures_orange', 1,
    'cron_failures_red', 5,
    'api_cache_minutes', 10
  ),
  'The free-tier limits and the warning thresholds Settings > Usage and health > Platform health reads (1188, '
  || 'ADR-0102). Each group names its source. Change a number here when a plan changes; nothing else holds one.'
)
on conflict (key) do nothing;

-- ------------------------------------------------------------------------------------------------ the level

create function app.platform_level(p_percent numeric, p_orange numeric, p_red numeric)
returns text
language sql
immutable
set search_path to ''
as $f$
  select case
    when p_percent is null or p_orange is null or p_red is null then 'unknown'
    when p_percent >= p_red then 'red'
    when p_percent >= p_orange then 'orange'
    else 'green'
  end
$f$;

-- Bytes in words, DECIMAL like the limits and both providers' dashboards (pg_size_pretty is binary: 839 MB would read 800).
create function app.platform_bytes(p_bytes numeric)
returns text
language sql
immutable
set search_path to ''
as $f$
  select case
    when p_bytes is null then '?'
    when p_bytes >= 1e9 then trim(trailing '.' from trim(trailing '0' from round(p_bytes / 1e9, 2)::text)) || ' GB'
    when p_bytes >= 1e6 then round(p_bytes / 1e6)::text || ' MB'
    when p_bytes >= 1e3 then round(p_bytes / 1e3)::text || ' kB'
    else round(p_bytes)::text || ' B'
  end
$f$;

comment on function app.platform_level(numeric, numeric, numeric) is
  'green / orange / red for a share of a limit (1188). Orange at or above p_orange percent, red at or above p_red. '
  'TS twin: levelFor in src/ops/platform-health.ts; scripts/isolated/platform-health-1188.ts compares them.';

-- ------------------------------------------------------------------------------------------------ the cache

create table app.platform_readings (
  source      text        primary key check (source in ('supabase', 'vercel')),
  reading     jsonb       not null check (jsonb_typeof(reading) = 'object' and pg_column_size(reading) < 32768),
  measured_at timestamptz not null default app.now_utc()
);

comment on table app.platform_readings is
  'The last Supabase Management API and Vercel usage readings hq-api made for Platform health (1188): numbers and '
  'words only, never a token. One row per source, replaced on each reading. A cache, so Settings does not call the '
  'APIs again within platform.free_tier_limits.api_cache_minutes.';

revoke all on table app.platform_readings from public, anon, authenticated, service_role;

-- ------------------------------------------------------------------------------------------------ the reading

create function app.platform_health(p_office uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $f$
declare
  v_lim jsonb;
  v_orange numeric;
  v_red numeric;
  v_metrics jsonb := '[]'::jsonb;
  v_head jsonb;
  v_bh jsonb;
  v_db bigint;
  v_db_lim numeric;
  v_storage bigint;
  v_storage_lim numeric;
  v_buckets jsonb;
  v_pct numeric;
  v_level text;
  v_conn int;
  v_max_conn int;
  v_hit numeric;
  v_hit_reads numeric;
  v_cron_jobs int;
  v_cron_failed int;
  v_cron_failed_jobs text;
  v_beat timestamptz;
  v_beat_min numeric;
  v_beat_scheduled boolean;
  v_moved timestamptz;
  v_interrupted int;
  v_interrupted_bytes bigint;
  v_in_progress int;
  v_job record;
  v_prune record;
  v_refused_in_a_row int := 0;
  v_o jsonb;
  v_days numeric;
  v_max_age numeric;
begin
  perform app.require_office(p_office);
  -- The platform is the deployment's, so its health is its operator's to read: the operator's own office, whose person
  -- is a deployment operator (the same two questions every deployment-wide setter asks, 1179). Nothing is measured first.
  if p_office is distinct from app.operator_office() or app.operator_refusal(p_office) is not null then
    return jsonb_build_object('ok', false, 'error', 'operator_required',
      'message', 'The platform''s health describes the whole deployment, so only its operator can read it.');
  end if;

  select c.value into v_lim from public.system_config c where c.key = 'platform.free_tier_limits';
  v_lim := coalesce(v_lim, '{}'::jsonb);
  v_orange := (v_lim ->> 'orange_percent')::numeric;
  v_red := (v_lim ->> 'red_percent')::numeric;

  v_head := app.free_tier_headroom();
  v_bh := app.backup_health();

  -- ---------------------------------------------------------------- the database
  v_db := pg_catalog.pg_database_size(pg_catalog.current_database());
  v_db_lim := (v_lim #>> '{supabase,database_bytes}')::numeric;
  v_pct := case when v_db_lim > 0 then round(v_db / v_db_lim * 100, 1) end;
  v_level := app.platform_level(v_pct, v_orange, v_red);
  v_days := (v_head #>> '{growth,database,days_to_limit}')::numeric;
  v_metrics := v_metrics || jsonb_build_object(
    'key', 'database', 'group', 'supabase', 'name', 'Database size',
    'used', v_db, 'limit', v_db_lim, 'unit', 'bytes', 'percent', v_pct, 'level', v_level,
    'says', case v_level
      when 'green' then 'Comfortably inside the free tier.'
      when 'unknown' then 'The free-tier limit is not set, so this cannot be judged.'
      else format('The database is at %s%% of the free tier%s.', v_pct,
                  case when v_days is not null then format(' and at its recent rate is full in about %s days', v_days) else '' end)
    end,
    'fix', case when v_level in ('orange', 'red')
      then 'Look at the largest tables below; old activity and logs are usually what can go. Above 500 MB the project stops being free.' end);

  -- ---------------------------------------------------------------- file storage, per bucket
  select coalesce(sum(coalesce((o.metadata ->> 'size')::bigint, 0)), 0) into v_storage from storage.objects o;
  select coalesce(jsonb_agg(jsonb_build_object('bucket', b.bucket, 'bytes', b.bytes, 'objects', b.objects)
                            order by b.bytes desc, b.bucket), '[]'::jsonb)
    into v_buckets
    from (select o.bucket_id as bucket, count(*) as objects,
                 coalesce(sum(coalesce((o.metadata ->> 'size')::bigint, 0)), 0) as bytes
            from storage.objects o group by o.bucket_id) b;
  v_storage_lim := (v_lim #>> '{supabase,storage_bytes}')::numeric;
  v_pct := case when v_storage_lim > 0 then round(v_storage / v_storage_lim * 100, 1) end;
  v_level := app.platform_level(v_pct, v_orange, v_red);
  v_metrics := v_metrics || jsonb_build_object(
    'key', 'storage', 'group', 'supabase', 'name', 'File storage',
    'used', v_storage, 'limit', v_storage_lim, 'unit', 'bytes', 'percent', v_pct, 'level', v_level,
    'buckets', v_buckets,
    'says', case v_level
      when 'green' then 'Comfortably inside the free tier.'
      when 'unknown' then 'The free-tier limit is not set, so this cannot be judged.'
      else format('Files are at %s%% of the free tier; %s holds the most (%s).', v_pct,
                  coalesce(v_buckets -> 0 ->> 'bucket', 'no bucket'),
                  app.platform_bytes(coalesce((v_buckets -> 0 ->> 'bytes')::numeric, 0)))
    end,
    'fix', case when v_level in ('orange', 'red')
      then case when v_buckets -> 0 ->> 'bucket' = 'backups'
                then 'Old and interrupted backups are what fills it: see Backups below. Above 1 GB the project stops being free.'
                else 'Remove files nobody needs from the largest bucket. Above 1 GB the project stops being free.' end end);

  -- ---------------------------------------------------------------- connections
  select count(*) into v_conn from pg_catalog.pg_stat_activity a where a.backend_type = 'client backend';
  v_max_conn := pg_catalog.current_setting('max_connections')::int;
  v_pct := case when v_max_conn > 0 then round(v_conn::numeric / v_max_conn * 100, 1) end;
  v_level := app.platform_level(v_pct, v_orange, v_red);
  v_metrics := v_metrics || jsonb_build_object(
    'key', 'connections', 'group', 'supabase', 'name', 'Database connections',
    'used', v_conn, 'limit', v_max_conn, 'unit', 'count', 'percent', v_pct, 'level', v_level,
    'says', case when v_level = 'green' then 'Plenty of room for more connections.'
                 else format('%s of %s connections are open.', v_conn, v_max_conn) end,
    'fix', case when v_level in ('orange', 'red')
      then 'Something is holding connections open; when it reaches the limit new requests are refused. Restarting the worker usually releases them.' end);

  -- ---------------------------------------------------------------- cache hit rate (tables)
  select sum(s.heap_blks_hit)::numeric, sum(s.heap_blks_hit + s.heap_blks_read)::numeric
    into v_hit, v_hit_reads
    from pg_catalog.pg_statio_user_tables s;
  v_pct := case when coalesce(v_hit_reads, 0) > 0 then round(v_hit / v_hit_reads * 100, 1) end;
  v_level := case
    when v_pct is null then 'unknown'
    when v_pct < (v_lim ->> 'cache_hit_red_below')::numeric then 'red'
    when v_pct < (v_lim ->> 'cache_hit_orange_below')::numeric then 'orange'
    else 'green' end;
  v_metrics := v_metrics || jsonb_build_object(
    'key', 'cache_hit', 'group', 'supabase', 'name', 'Cache hit rate',
    'used', v_pct, 'limit', 100, 'unit', 'percent', 'percent', v_pct, 'level', v_level,
    'says', case v_level
      when 'unknown' then 'Not enough reads yet to say.'
      when 'green' then 'Almost every read is served from memory.'
      else format('Only %s%% of reads are served from memory; the rest go to disk and are slower.', v_pct) end,
    'fix', case when v_level in ('orange', 'red')
      then 'The database has outgrown its memory: trim the largest tables, or the project needs a bigger compute size.' end);

  -- ---------------------------------------------------------------- scheduled jobs (pg_cron)
  select count(*) into v_cron_jobs from cron.job j where j.active;
  select count(*), string_agg(distinct coalesce(j.jobname, d.jobid::text), ', ')
    into v_cron_failed, v_cron_failed_jobs
    from cron.job_run_details d
    left join cron.job j on j.jobid = d.jobid
   where d.status = 'failed' and d.start_time > app.now_utc() - interval '24 hours';
  v_level := case
    when v_cron_failed >= (v_lim ->> 'cron_failures_red')::numeric then 'red'
    when v_cron_failed >= (v_lim ->> 'cron_failures_orange')::numeric then 'orange'
    else 'green' end;
  v_metrics := v_metrics || jsonb_build_object(
    'key', 'cron', 'group', 'supabase', 'name', 'Scheduled jobs',
    'used', v_cron_failed, 'limit', null, 'unit', 'count', 'percent', null, 'level', v_level,
    'jobs', v_cron_jobs,
    'says', case when v_cron_failed = 0
      then format('%s scheduled job%s, no failures in the last 24 hours.', v_cron_jobs, case when v_cron_jobs = 1 then '' else 's' end)
      else format('%s failed run%s in the last 24 hours (%s).', v_cron_failed, case when v_cron_failed = 1 then '' else 's' end, v_cron_failed_jobs) end,
    'fix', case when v_level in ('orange', 'red')
      then 'A scheduled job is failing: its last error is in the database''s cron history (cron.job_run_details).' end);

  -- ---------------------------------------------------------------- the worker's heartbeat
  select exists (select 1 from cron.job j where j.jobname = 'worker-heartbeat' and j.active) into v_beat_scheduled;
  select max(d.end_time) into v_beat
    from cron.job_run_details d join cron.job j on j.jobid = d.jobid
   where j.jobname = 'worker-heartbeat' and d.status = 'succeeded';
  v_beat_min := case when v_beat is not null then round(extract(epoch from (app.now_utc() - v_beat)) / 60.0, 1) end;
  select t.occurred_at into v_moved
    from public.job_state_transitions t
   where t.to_state = 'running' and t.occurred_at is not null
   order by t.occurred_at desc limit 1;
  v_level := case
    when not v_beat_scheduled or v_beat_min is null then 'red'
    when v_beat_min >= (v_lim ->> 'heartbeat_red_minutes')::numeric then 'red'
    when v_beat_min >= (v_lim ->> 'heartbeat_orange_minutes')::numeric then 'orange'
    else 'green' end;
  v_metrics := v_metrics || jsonb_build_object(
    'key', 'heartbeat', 'group', 'supabase', 'name', 'Worker heartbeat',
    'used', v_beat_min, 'limit', null, 'unit', 'minutes', 'percent', null, 'level', v_level,
    'last_beat_at', v_beat, 'last_job_started_at', v_moved,
    'says', case
      when not v_beat_scheduled then 'No heartbeat is scheduled, so queued work waits until something else wakes the worker.'
      when v_beat_min is null then 'The heartbeat has not run successfully yet.'
      when v_level = 'green' then format('The worker was woken %s minute%s ago.', round(v_beat_min), case when round(v_beat_min) = 1 then '' else 's' end)
      else format('The worker has not been woken for %s minutes.', round(v_beat_min)) end,
    'fix', case when v_level in ('orange', 'red')
      then 'Work is not being picked up. Check that pg_cron is running in the Supabase project and that the worker function is deployed.' end);

  -- ---------------------------------------------------------------- backups: the newest one, and the last nightly job
  v_max_age := coalesce((v_bh #>> '{thresholds,backup_max_age_hours}')::numeric, 36);
  v_level := case
    when (v_bh ->> 'newest_backup_at') is null then 'red'
    when (v_bh ->> 'newest_backup_age_hours')::numeric > v_max_age * 2 then 'red'
    when (v_bh ->> 'newest_backup_age_hours')::numeric > v_max_age then 'orange'
    else 'green' end;
  select j.state::text as state, j.created_at, j.finished_at, left(coalesce(j.state_reason, ''), 160) as reason
    into v_job
    from public.jobs j
   where j.kind = 'office.backup' and not coalesce(j.is_fixture, false)
   order by j.created_at desc limit 1;
  if found and v_job.state in ('failed', 'cancelled') then
    v_level := 'red';
  end if;
  v_metrics := v_metrics || jsonb_build_object(
    'key', 'backups', 'group', 'backups', 'name', 'Nightly backup',
    'used', (v_bh ->> 'finished_backups_kept')::int, 'limit', null, 'unit', 'count', 'percent', null, 'level', v_level,
    'newest_backup_at', v_bh -> 'newest_backup_at', 'newest_backup_age_hours', v_bh -> 'newest_backup_age_hours',
    'max_age_hours', v_max_age,
    'last_job', case when v_job.state is null then null
                     else jsonb_build_object('state', v_job.state, 'at', v_job.created_at, 'finished_at', v_job.finished_at) end,
    'says', case
      when v_job.state in ('failed', 'cancelled') then format('The last nightly backup did not finish (%s).',
                                                               coalesce(nullif(v_job.reason, ''), v_job.state))
      when (v_bh ->> 'newest_backup_at') is null then 'There is no finished backup.'
      when v_level = 'green' then format('%s finished backups kept; the newest is %s hours old.',
                                         v_bh ->> 'finished_backups_kept', v_bh ->> 'newest_backup_age_hours')
      else format('The newest finished backup is %s hours old; one is expected every %s hours.',
                  v_bh ->> 'newest_backup_age_hours', v_max_age) end,
    'fix', case when v_level in ('orange', 'red')
      then 'The nightly backup is not finishing. Its job in Activity says where it stopped.' end);

  -- ---------------------------------------------------------------- backups: interrupted runs
  -- A run-<uuid> folder with no manifest. One whose newest object is under six hours old may still be being written.
  with runs as (
    select split_part(o.name, '/', 1) as run,
           bool_or(o.name like '%/manifest.json.gz') as finished,
           max(o.created_at) as newest,
           coalesce(sum(coalesce((o.metadata ->> 'size')::bigint, 0)), 0) as bytes
      from storage.objects o
     where o.bucket_id = 'backups' and o.name ~ '^run-[0-9a-f-]{36}/'
     group by 1
  )
  select count(*) filter (where not finished and newest <= app.now_utc() - interval '6 hours'),
         coalesce(sum(bytes) filter (where not finished and newest <= app.now_utc() - interval '6 hours'), 0),
         count(*) filter (where not finished and newest > app.now_utc() - interval '6 hours')
    into v_interrupted, v_interrupted_bytes, v_in_progress
    from runs;
  v_level := case when v_interrupted > 0 then 'orange' else 'green' end;
  v_metrics := v_metrics || jsonb_build_object(
    'key', 'interrupted', 'group', 'backups', 'name', 'Interrupted backups',
    'used', v_interrupted, 'limit', null, 'unit', 'count', 'percent', null, 'level', v_level,
    'bytes', v_interrupted_bytes, 'in_progress', v_in_progress,
    'says', case when v_interrupted = 0 then 'None. Every backup that started also finished.'
                 else format('%s backup%s stopped halfway and hold %s that restore nothing.', v_interrupted,
                             case when v_interrupted = 1 then '' else 's' end, app.platform_bytes(v_interrupted_bytes)) end,
    'fix', case when v_interrupted > 0
      then 'They are safe to remove: the attended prune with --interrupted deletes only folders with no manifest.' end);

  -- ---------------------------------------------------------------- backups: the last nightly prune
  select s.outcome, s.finished_at into v_prune
    from public.job_steps s join public.jobs j on j.job_id = s.job_id
   where j.kind = 'office.backup' and s.step = 'prune' and s.finished_at is not null
   order by s.finished_at desc limit 1;
  -- How many nights running it has refused, newest first, up to a week.
  for v_o in
    select s.outcome from public.job_steps s join public.jobs j on j.job_id = s.job_id
     where j.kind = 'office.backup' and s.step = 'prune' and s.finished_at is not null
     order by s.finished_at desc limit 7
  loop
    exit when not (v_o ? 'refusedLoudly');
    v_refused_in_a_row := v_refused_in_a_row + 1;
  end loop;
  v_o := v_prune.outcome;
  v_level := case
    when v_o is null then 'unknown'
    when v_o ? 'refusedLoudly' then 'orange'
    else 'green' end;
  v_metrics := v_metrics || jsonb_build_object(
    'key', 'prune', 'group', 'backups', 'name', 'Nightly prune',
    'used', null, 'limit', null, 'unit', null, 'percent', null, 'level', v_level,
    'at', v_prune.finished_at, 'refused_in_a_row', v_refused_in_a_row,
    'outcome', case
      when v_o is null then null
      when v_o ? 'refusedLoudly' then 'refused'
      when v_o ? 'off' then 'off'
      when v_o ? 'skipped' then 'skipped'
      else 'pruned' end,
    'says', case
      when v_o is null then 'No nightly prune has run yet.'
      when v_o ? 'refusedLoudly' then format('The nightly prune refused%s: %s.',
                                             case when v_refused_in_a_row > 1 then format(' %s nights running', v_refused_in_a_row) else '' end,
                                             rtrim(left(v_o ->> 'refusedLoudly', 300), '.'))
      when v_o ? 'off' then 'The nightly prune is switched off, so old backups stay until someone removes them.'
      when v_o ? 'skipped' then 'The last prune was skipped because that night''s backup did not verify.'
      else format('The last prune removed %s backup%s and kept %s.',
                  coalesce(jsonb_array_length(case when jsonb_typeof(v_o -> 'deleted') = 'array' then v_o -> 'deleted' end), 0),
                  case when coalesce(jsonb_array_length(case when jsonb_typeof(v_o -> 'deleted') = 'array' then v_o -> 'deleted' end), 0) = 1 then '' else 's' end,
                  coalesce(v_o ->> 'kept', '?')) end,
    'fix', case when v_o ? 'refusedLoudly'
      then 'Nothing old is being deleted, so backups keep filling Storage. Run the attended prune once to catch up; the nightly one then keeps up.' end);

  return jsonb_build_object(
    'ok', true,
    'measured_at', app.now_utc(),
    'thresholds', jsonb_build_object('orange_percent', v_orange, 'red_percent', v_red),
    'limits', v_lim,
    'metrics', v_metrics,
    'largest_tables', coalesce(v_head -> 'largest', '[]'::jsonb),
    -- Names only: whether the vault holds each platform token, never a value.
    'tokens', jsonb_build_object(
      'supabase', exists (select 1 from vault.secrets s where s.name = 'supabase.management_token'),
      'vercel', exists (select 1 from vault.secrets s where s.name = 'vercel.api_token')),
    'readings', coalesce((
      select jsonb_object_agg(r.source, jsonb_build_object(
               'reading', r.reading, 'measured_at', r.measured_at,
               'age_seconds', round(extract(epoch from (app.now_utc() - r.measured_at)))))
        from app.platform_readings r), '{}'::jsonb)
  );
end
$f$;

comment on function app.platform_health(uuid) is
  'Settings > Usage and health > Platform health (1188, ADR-0102): the database, Storage per bucket, backups and the '
  'last prune, connections, cache hit rate, cron failures and the worker heartbeat, each against platform.free_tier_limits '
  'with a level and a sentence; the operator''s office only. Measured without any token.';

-- ------------------------------------------------------------------------------------------------ the gateway's doors

-- Who may hold the platform's tokens: the operator, acting as their own office. Raises (42501) for anyone else.
create function app.platform_operator_check(p_office uuid, p_operator text)
returns void
language plpgsql
stable
security definer
set search_path to ''
as $f$
begin
  perform app.require_office(p_office);
  if p_office is distinct from app.operator_office()
     or nullif(btrim(coalesce(p_operator, '')), '') is null
     or not public.deployment_operator(p_operator)
     or app.office_actor(p_office) is distinct from btrim(p_operator) then
    raise exception 'platform health refused: only the deployment''s operator, as their own office' using errcode = '42501';
  end if;
end
$f$;

create function app.platform_api_token(p_office uuid, p_operator text, p_service text)
returns text
language plpgsql
stable
security definer
set search_path to ''
as $f$
declare
  v_name text;
begin
  perform app.platform_operator_check(p_office, p_operator);
  v_name := case p_service when 'supabase' then 'supabase.management_token' when 'vercel' then 'vercel.api_token' end;
  if v_name is null then
    raise exception 'platform health refused: no such service' using errcode = '22023';
  end if;
  return (select s.decrypted_secret from vault.decrypted_secrets s
           where s.name in ('supabase.management_token', 'vercel.api_token') and s.name = v_name);
end
$f$;

create function app.platform_reading_put(p_office uuid, p_operator text, p_source text, p_reading jsonb)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
begin
  perform app.platform_operator_check(p_office, p_operator);
  if p_source not in ('supabase', 'vercel') or p_reading is null or jsonb_typeof(p_reading) <> 'object' then
    return jsonb_build_object('ok', false, 'error', 'invalid');
  end if;
  -- A belt to the gateway's braces: a reading that carries anything shaped like a credential is not kept.
  if p_reading::text ~* '(sbp_[a-z0-9]|bearer |"token"|authorization)' then
    return jsonb_build_object('ok', false, 'error', 'looks_like_a_secret');
  end if;
  insert into app.platform_readings (source, reading, measured_at)
  values (p_source, p_reading, app.now_utc())
  on conflict (source) do update set reading = excluded.reading, measured_at = excluded.measured_at;
  return jsonb_build_object('ok', true);
end
$f$;

create function app.hq_set_platform_token(p_office uuid, p_service text, p_token text, p_by text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
declare
  v text;
  v_name text;
begin
  perform app.require_office(p_office);
  if app.office_authority_refusal(p_office, p_by) is not null then
    return jsonb_build_object('error', app.office_authority_refusal(p_office, p_by));
  end if;
  if p_office is distinct from app.operator_office() or app.operator_refusal(p_office) is not null then
    return jsonb_build_object('error', 'This token reads the whole deployment''s platform, so only its operator can save it.');
  end if;
  -- Whitespace, no-break space, zero-width characters and the byte-order mark, which a copied value can carry unseen.
  -- Written as chr() so the characters can be read here: U+00A0, U+200B to U+200F, U+FEFF.
  v := regexp_replace(coalesce(p_token, ''),
                      '[[:space:]' || chr(160) || chr(8203) || '-' || chr(8207) || chr(65279) || ']', '', 'g');
  if v = '' then
    return jsonb_build_object('error', 'the token box was empty - paste the token first', 'reason', 'empty');
  end if;
  if length(v) > 200 then
    return jsonb_build_object('error', 'that is too long to be an access token', 'reason', 'too_long');
  end if;
  if p_service = 'supabase' then
    if v !~ '^sbp_[A-Za-z0-9_]{20,}$' then
      return jsonb_build_object('error',
        'that is not a Supabase access token. It starts with sbp_. Make one at supabase.com/dashboard/account/tokens',
        'reason', 'wrong_shape');
    end if;
    v_name := 'supabase.management_token';
  elsif p_service = 'vercel' then
    if v ~* '^(sbp_|xox|ntn_|secret_|ghp_|github_pat_|sk-)' or v !~ '^[A-Za-z0-9_-]{20,}$' then
      return jsonb_build_object('error',
        'that is not a Vercel token. Make one at vercel.com/account/settings/tokens, scoped to your team',
        'reason', 'wrong_shape');
    end if;
    v_name := 'vercel.api_token';
  else
    return jsonb_build_object('error', 'that service has no token here', 'reason', 'no_such_service');
  end if;

  perform app.store_secret(v_name, v,
    format('%s token for Settings > Usage and health > Platform health, pasted in Team HQ (1188). Read only by hq-api.',
           initcap(p_service)));
  -- The cached reading was made with the old token, or with none: the next read asks again.
  delete from app.platform_readings r where r.source = p_service;
  return jsonb_build_object('stored', true, 'service', p_service);
end
$f$;

revoke all on function app.platform_level(numeric, numeric, numeric), app.platform_bytes(numeric), app.platform_health(uuid),
  app.platform_operator_check(uuid, text), app.platform_api_token(uuid, text, text),
  app.platform_reading_put(uuid, text, text, jsonb), app.hq_set_platform_token(uuid, text, text, text)
  from public, anon, authenticated, service_role;

create function public.platform_health(p_office uuid) returns jsonb
language sql stable security definer set search_path to 'public', 'pg_catalog'
as $f$ select app.platform_health(p_office) $f$;

create function public.platform_api_token(p_office uuid, p_operator text, p_service text) returns text
language sql stable security definer set search_path to 'public', 'pg_catalog'
as $f$ select app.platform_api_token(p_office, p_operator, p_service) $f$;

create function public.platform_reading_put(p_office uuid, p_operator text, p_source text, p_reading jsonb) returns jsonb
language sql security definer set search_path to 'public', 'pg_catalog'
as $f$ select app.platform_reading_put(p_office, p_operator, p_source, p_reading) $f$;

create function public.hq_set_platform_token(p_office uuid, p_service text, p_token text, p_by text) returns jsonb
language sql security definer set search_path to 'public', 'pg_catalog'
as $f$ select app.hq_set_platform_token(p_office, p_service, p_token, p_by) $f$;

revoke all on function public.platform_health(uuid), public.platform_api_token(uuid, text, text),
  public.platform_reading_put(uuid, text, text, jsonb), public.hq_set_platform_token(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.platform_health(uuid), public.platform_api_token(uuid, text, text),
  public.platform_reading_put(uuid, text, text, jsonb), public.hq_set_platform_token(uuid, text, text, text)
  to service_role;

-- ------------------------------------------------------------------------------------------------ the class

-- 1186's live definition, with exactly `vercel.api_token` added to infra, by name. `supabase.%` already is.
create or replace function app.credential_class(p_name text)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select case
    when p_name in ('google.client_secret', 'google.refresh_token', 'google.revoking_refresh_token',
                    'notion.integration_token', 'vikunja.api_token', 'github.read_token', 'github.token',
                    'notebook.master_token_json', 'notebook.reader_secret', 'notebook.storage_state',
                    'telegram.user_session', 'telegram.api_id', 'telegram.api_hash')
      then 'human_integration'
    -- Posting through the deployment's own bots and Slack app. Reached through app.resolve_secret(ref) by the
    -- channel adapters, behind delivery containment (claim_delivery / may_act_outside), not through this reader.
    -- A Google credential held by an office other than the deployment's own (0800): the name carries the office.
    when p_name ~ '^google\.(refresh_token|revoking_refresh_token)\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then 'human_integration'
    when p_name in ('slack.bot_token', 'slack.client_secret', 'slack.config_refresh_token',
                    'slack.config_token', 'slack.signing_secret', 'telegram.webhook_secret')
      or p_name ~ '^telegram\..+\.bot_token$'
      then 'channel'
    -- The machine key, and during a rotation's grace window the key before it and when that window ends (1175, #512).
    -- The Vercel token Platform health reads (1188), beside the Supabase management token `supabase.%` already covers.
    when p_name in ('hq.api_token', 'hq.api_token.previous', 'hq.api_token.previous_until',
                    'openrouter.api_key', 'voice.api_key', 'worker.kick_secret',
                    'github.dispatch_token', 'p4.second_person.password', 'p4.second_person.pin',
                    'vercel.api_token')
      or p_name like 'supabase.%' or p_name like 'backup.%' or p_name like 'browser.cloudflare\_%'
      then 'infra'
    -- One office's credential for one MCP server it registered (1186, #519): served only by app.mcp_provider_bearer,
    -- to a job of that office. Never app.deployment_credential, which serves human_integration alone.
    when p_name ~ '^mcp\.provider\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.bearer$'
      then 'office_integration'
    else null
  end
$function$;

-- ------------------------------------------------------------------------------------------------ drive it

do $drive$
declare
  v_op uuid := app.operator_office();
  v_other uuid;
  v jsonb;
begin
  if app.credential_class('vercel.api_token') is distinct from 'infra'
     or app.credential_class('supabase.management_token') is distinct from 'infra'
     or app.credential_class('vercel.anything_else') is not null
     or app.credential_class('mcp.provider.00000000-0000-0000-0000-000000000000.bearer') is distinct from 'office_integration' then
    raise exception '1188: the credential classes are not what they were plus vercel.api_token';
  end if;
  if app.platform_level(69.9, 70, 85) <> 'green' or app.platform_level(70, 70, 85) <> 'orange'
     or app.platform_level(85, 70, 85) <> 'red' or app.platform_level(null, 70, 85) <> 'unknown' then
    raise exception '1188: platform_level does not draw its lines at 70 and 85';
  end if;
  if v_op is not null then
    v := app.platform_health(v_op);
    if (v ->> 'ok')::boolean is not true or jsonb_array_length(v -> 'metrics') < 8 then
      raise exception '1188: the operator''s office was not answered with its metrics: %', left(v::text, 200);
    end if;
  end if;
  select o.office_id into v_other from public.offices o
   where o.state = 'active' and o.office_id is distinct from v_op limit 1;
  if v_other is not null and (app.platform_health(v_other) ->> 'error') is distinct from 'operator_required' then
    raise exception '1188: another office was answered';
  end if;
end
$drive$;

commit;
