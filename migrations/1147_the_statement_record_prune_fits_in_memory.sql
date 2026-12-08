-- 1147 — The statement record's prune keeps it inside work_mem
--
-- 1146 took the record from 4,928 entries and 13.7 MB of text to 2,122 entries and 0.83 MB. Measured straight after: one
-- read with text spills 1.7 MB instead of 15.6 MB, the read without text no longer spills, and the exporter's background
-- temp writes fell from about 34 MB to 3.3 MB every two minutes. They did not reach zero: the materialised record is
-- still a little over work_mem (2 MB), and it grows by a few hundred entries on a working day before the 04:41 prune.
--
-- So the one-off rule widens from "fewer than 50 calls, under 10 s" to "fewer than 200 calls, under 30 s in total", still
-- only for entries more than a day old. Measured today it keeps 1,093 entries and 0.46 MB of text, about half the
-- current size, which leaves room for a day's growth. A statement called 200 times or more, or one that has cost 30 s,
-- keeps its figures. Giants (over 10,000 characters) are forgotten as before. Same function, same schedule; runs now.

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
        or (s.calls < 200 and s.total_exec_time < 30000 and s.stats_since < now() - interval '1 day')
  $q$ into forgotten;
  return forgotten;
end;
$$;

revoke all on function app.prune_statement_record() from public;

select app.prune_statement_record();

commit;
