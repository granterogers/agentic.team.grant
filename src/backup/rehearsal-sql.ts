/**
 * The restore rehearsal's load statement, shaped so the statement record keeps ONE small entry per table.
 *
 * It used to be `insert ... values (...), (...), ...` with every value a literal. pg_stat_statements normalises the
 * literals to `$1, $2, ...` but keeps the shape, so each batch with a different number of rows was a new entry of up to
 * 420 KB of placeholders, and every one of them stayed. Supabase's metrics exporter reads that record, text and all,
 * about once a minute; with 11.5 MB of rehearsal placeholders in it, each read spilled 15.6 MB to disk, and that was the
 * project's Disk IO (migration 1146).
 *
 * Now each batch is one JSON array literal handed to `json_to_recordset`, so every batch of a table normalises to the
 * same short statement. The values are the same strings as before: an object or array as its JSON text, anything else
 * as `String(v)`, null and undefined as SQL null. Every column is `text`, as the rehearsal's scratch tables are.
 */

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`

const quoted = (column: string): string => `"${column.replace(/"/g, '""')}"`

/** One row as a JSON object of column to string-or-null, in the column order given. */
export function rowJson(row: unknown, columns: readonly string[]): string {
  const out: Record<string, string | null> = {}
  for (const c of columns) {
    const v = (row as Record<string, unknown>)[c]
    out[c] =
      v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : String(v)
  }
  return JSON.stringify(out)
}

/** The insert for one batch of `rowJson` texts into `target`, whose columns are all `text`. */
export function recordsetInsert(
  target: string,
  columns: readonly string[],
  rows: readonly string[],
): string {
  const list = columns.map(quoted).join(', ')
  const shape = columns.map((c) => `${quoted(c)} text`).join(', ')
  return `insert into ${target} (${list}) select ${list} from json_to_recordset(${lit(`[${rows.join(',')}]`)}::json) as r(${shape})`
}
