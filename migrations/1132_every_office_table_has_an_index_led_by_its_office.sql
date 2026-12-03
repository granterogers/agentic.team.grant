-- Every table that carries an office has an index led by office_id.
--
-- check:office-edges (red on 3 December 2026) found seven tables whose office column no index leads, so a read scoped to
-- one office, and the office-delete and backup paths that walk them by office, scan the whole table. All seven are small
-- today (16 to 80 kB), so this is cheap now and keeps them correct as they grow.
--
-- activity_write_failures had this index from 1060 (activity_write_failures_office_time_idx); production no longer has
-- it, and no migration drops it, so it was removed outside the ledger. It is restored under its own name and shape.
-- Owner's instruction of 3 December 2026: "apply the indexes".

create index if not exists activity_write_failures_office_time_idx
  on public.activity_write_failures (office_id, occurred_at desc);
create index if not exists failure_signatures_by_office  on public.failure_signatures (office_id);
create index if not exists mcp_auth_codes_by_office       on public.mcp_auth_codes (office_id);
create index if not exists notebook_exclusions_by_office  on public.notebook_exclusions (office_id);
create index if not exists preference_proposals_by_office on public.preference_proposals (office_id);
create index if not exists slack_app_credentials_by_office on public.slack_app_credentials (office_id);
create index if not exists task_tombstones_by_office      on public.task_tombstones (office_id);

-- Drive it: each of the seven now has an index whose first column is office_id.
do $drive$
declare
  v_missing text;
begin
  select string_agg(t, ', ') into v_missing
    from unnest(array['activity_write_failures', 'failure_signatures', 'mcp_auth_codes', 'notebook_exclusions',
                      'preference_proposals', 'slack_app_credentials', 'task_tombstones']) t
   where not exists (
     select 1
       from pg_index i
       join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
      where i.indrelid = ('public.' || t)::regclass
        and a.attname = 'office_id');
  if v_missing is not null then
    raise exception 'no index led by office_id on: %', v_missing;
  end if;
end
$drive$;
