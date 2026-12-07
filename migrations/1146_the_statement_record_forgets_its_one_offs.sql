-- 1146 — The statement record forgets its one-offs (Supabase "depleting its Disk IO Budget", 7 December 2026)
--
-- Evidence (production, read-only, 7 December):
--   * pg_stat_database since 25 August: 1,855 GB of temporary files (232,458 files), against 105 GB of block reads and
--     12 GB of WAL. Temp writes were the Disk IO.
--   * With nothing else running, the temp counter rose by 15.6 MB about once a minute. That is exactly what one read of
--     extensions.pg_stat_statements WITH its query text spills: the function materialises every entry into a
--     tuplestore, and work_mem here is 2 MB. Supabase's postgres_exporter (supabase_admin, untracked) reads it on
--     every metrics scrape. Without the text the same read spills 1.9 MB.
--   * The record held 4,928 entries and 13.7 MB of text. 70 of them, each over 100 KB, were 11.5 MB of it: the restore
--     rehearsal's multi-row INSERTs (#456, 15 October and 4 December). Each batch had a different number of rows, so
--     each normalised to its own entry of "$1, $2, ..." placeholders, and every one stayed.
--
-- So: a daily prune that forgets an entry when it is a giant (over 10,000 characters of text) or a one-off (fewer than
-- 50 calls, under 10 s in total, and more than a day old). Measured against the record today it keeps 2,116 entries
-- and 0.8 MB of text, which fits the exporter's read inside work_mem. Statements that are frequent or slow keep their
-- figures; the dashboard's Query Performance page loses only the ad hoc and the one-off. The rehearsal script now loads
-- through one parameter-shaped statement per table, so it no longer creates the giants (scripts/backup/rehearse-restore.ts).
--
-- Runs once now, then daily at 04:41 UTC. Where pg_stat_statements is not installed (the local replica) it does nothing.

begin;

create or replace function app.prune_statement_record()
returns integer
language plpgsql
set search_path = pg_catalog
as $$
declare
  forgotten integer := 0;
begin
  if to_regprocedure('extensions.pg_stat_statements_reset(oid,oid,bigint,boolean)') is null then
    return 0;
  end if;
  execute $q$
    select count(extensions.pg_stat_statements_reset(s.userid, s.dbid, s.queryid, false))::integer
      from extensions.pg_stat_statements(true) s
     where length(s.query) > 10000
        or (s.calls < 50 and s.total_exec_time < 10000 and s.stats_since < now() - interval '1 day')
  $q$ into forgotten;
  return forgotten;
end;
$$;

revoke all on function app.prune_statement_record() from public;

select cron.schedule('prune-statement-record', '41 4 * * *', $cron$ select app.prune_statement_record() $cron$);

select app.prune_statement_record();

commit;
