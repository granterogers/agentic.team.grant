# ADR-0085: the statement record is kept small, and nothing loads through a multi-row VALUES list

- Status: accepted, 8 December 2026 (Supabase "Your project is depleting its Disk IO Budget" email, 7 December)
- Migrations: `1146_the_statement_record_forgets_its_one_offs.sql`, `1147_the_statement_record_prune_fits_in_memory.sql`
- Code: `src/backup/rehearsal-sql.ts` (used by `scripts/backup/rehearse-restore.ts`); test `tests/backup/rehearsal-sql.test.ts`
- Evidence: `docs/ops/deployment-state.json`, `migrations.migration08Dec1147`

## Context

The project's Disk IO was temporary files, not reads or WAL: 1,855 GB of temp since 25 August against 105 GB of reads
and 12 GB of WAL. Supabase's metrics exporter reads `pg_stat_statements` about once a minute, and the function
materialises every entry, text included, into a tuplestore. With `work_mem` at 2 MB, anything larger spills. The record
held 4,928 entries and 13.7 MB of text, so each read wrote 15.6 MB.

Most of that text came from one script. The restore rehearsal (#456) loaded rows with
`insert ... values (...), (...), ...`. pg_stat_statements replaces the literals but keeps the shape, so every batch size
became a new entry of up to 420 KB of `$1, $2, ...`, and those entries never left.

We cannot change the exporter, `work_mem` for its role, or `pg_stat_statements.max`, and `pg_stat_statements.track` is
superuser-only.

## Decision

1. **A daily prune keeps the record inside `work_mem`.** `app.prune_statement_record()` runs from pg_cron job
   `prune-statement-record` at 04:41 UTC. It forgets two kinds of entry:
   - giants, over 10,000 characters;
   - one-offs: more than a day old, with fewer than 200 calls and under 30 s in total.

   A statement that is frequent or slow keeps its figures. After the prune, a read of the record spilled 0 bytes and
   background temp writes went to 0.
2. **No script loads rows through a multi-row VALUES list over the Management API.** Load through one JSON literal
   instead: `json_to_recordset` or `jsonb_populate_recordset`, as `src/backup/restore.ts` already does. Every batch then
   normalises to the same short statement, so the record keeps one entry per table.

## Consequences

- Supabase's Query Performance page shows the giants and one-offs for one day at most. For a one-off that matters,
  read it the same day, or capture it with `scripts/forensics/host-capture.ts`.
- **Reading `pg_stat_statements` with its text is itself a spill when the record is large.** Diagnostics should read
  `extensions.pg_stat_statements(false)` for counters, and fetch text only for the entries they need.
- If the exporter's temp writes come back, measure the record first:

  ```sql
  select count(*), sum(length(query)) from extensions.pg_stat_statements;
  ```

  Then tighten the thresholds in a new migration. Don't turn the prune off.
