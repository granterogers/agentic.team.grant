/**
 * Migration 1142: the daily series reads only its window, and says exactly what it said before.
 *
 *   npx tsx scripts/isolated/hq-series-window.ts <replica-db>
 *
 * app.hq_series (0752) grouped an office's whole history by day and then joined it to the 30 days it draws, which took
 * 20 seconds on production and pushed the hq-api `series` section past its statement budget. 1142 filters each source
 * to the window first. This proof seeds, for each of the three sources (inference calls, completed jobs, sent
 * messages), rows on both sides of every edge that matters: one second before local midnight of the first day drawn,
 * that midnight itself, the next day, an hour ago, 40 days ago and 400 days ago, in a time zone that is not UTC. Then:
 *
 *   - 0752's body and 1142's body, applied in turn on this clone, give the SAME jsonb (the change is invisible);
 *   - the in-window totals are the seeded ones (3 per source), so the equality is not two empty answers agreeing;
 *   - CONTROL: a body whose window starts one day late gives a DIFFERENT answer, so the comparison can fail.
 *
 * Run on a disposable clone (`create database x template gate_cand`).
 */
import { readFileSync } from 'node:fs'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'x1142')
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string) => (await db.execute(sql)).rows[0] as Record<string, unknown>
const results: { ok: boolean }[] = []
const check = (what: string, ok: boolean, detail: string) => {
  results.push({ ok })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} - ${detail}`)
}

/* The function exactly as each migration file defines it. */
const bodyFrom = (file: string): string => {
  const text = readFileSync(new URL(`../../migrations/${file}`, import.meta.url), 'utf8')
  const m = /create (or replace )?function app\.hq_series[\s\S]*?\n\$function\$;/i.exec(text)
  if (m === null) throw new Error(`no app.hq_series in ${file}`)
  return m[0].replace(/^create function/i, 'create or replace function')
}
const OLD = bodyFrom('0752_the_usage_and_cost_views_take_an_office.sql')
const NEW = bodyFrom('1142_the_daily_series_reads_only_its_window.sql')
const LATE = NEW.replace(
  'v_since := v_from::timestamp at time zone v_tz;',
  'v_since := (v_from + 1)::timestamp at time zone v_tz;',
)
if (LATE === NEW) throw new Error('the control body did not change; the proof would prove nothing')

await db.execute(`insert into public.system_config (key, value, description)
                  values ('grant.timezone', '"Pacific/Auckland"'::jsonb, 'x1142: a zone that is not UTC')
                  on conflict (key) do update set value = excluded.value`)
const office = String((await one('select app.operator_office() as o')).o)
const since = String(
  (
    await one(`select (((app.now_utc() at time zone 'Pacific/Auckland')::date - 29)::timestamp
                        at time zone 'Pacific/Auckland')::text as s`)
  ).s,
)
/* Each source gets a row at every one of these instants. Three are inside the window. */
const at = [
  `${lit(since)}::timestamptz - interval '1 second'`,
  `${lit(since)}::timestamptz`,
  `${lit(since)}::timestamptz + interval '1 day'`,
  `app.now_utc() - interval '1 hour'`,
  `app.now_utc() - interval '40 days'`,
  `app.now_utc() - interval '400 days'`,
]

const run = Date.now().toString(36)
for (const [i, when] of at.entries()) {
  const job = String(
    (
      await one(`insert into public.jobs (office_id, kind, requested_by, idempotency_key, correlation_id)
                 values (${lit(office)}::uuid, 'office.instruction', 'duty:x1142', ${lit(`x1142-${run}-${String(i)}`)}, gen_random_uuid())
                 returning job_id::text as j`)
    ).j,
  )
  await db.execute(`insert into public.job_state_transitions (job_id, from_state, to_state, reason, attempt, occurred_at)
                    values (${lit(job)}::uuid, 'running', 'complete', null, 1, ${when})`)
  await db.execute(`insert into public.inference_usage (usage_id, provider, model_id, job_id, correlation_id, outcome,
                      prompt_tokens, completion_tokens, cost_usd, provenance, office_id, occurred_at)
                    values (gen_random_uuid(), 'openrouter', 'x1142-model', ${lit(job)}::uuid, gen_random_uuid(), 'ok',
                      10, 10, 0.25, 'calculated', ${lit(office)}::uuid, ${when})`)
  await db.execute(`insert into public.deliveries (channel, dedupe_key, account_ref, target_ref, purpose, state, attempt,
                      lease_expires_at, correlation_id, job_id, send_started_at, office_id, message_ref, sent_at)
                    values ('telegram', ${lit(`x1142-${run}-${String(i)}`)}, 'bot', '987654321', 'result', 'sent', 1,
                      now(), gen_random_uuid(), ${lit(job)}::uuid, ${when}, ${lit(office)}::uuid, ${lit(`m-${String(i)}`)}, ${when})`)
}

type Series = Record<string, unknown> & {
  inference_calls: [string, number][]
  inference_cost_usd: [string, number][]
  jobs_completed: [string, number][]
  messages_sent: [string, number][]
}
const answer = async (body: string): Promise<Series> => {
  await db.execute(body)
  return (await one(`select app.hq_series(${lit(office)}::uuid, 30) as s`)).s as Series
}
const total = (pairs: [string, number][]) => pairs.reduce((n, [, v]) => n + Number(v), 0)

const before = await answer(OLD)
const after = await answer(NEW)
const late = await answer(LATE)

check(
  "1142 gives exactly 0752's answer on the same rows",
  JSON.stringify(after) === JSON.stringify(before),
  JSON.stringify(after).length === JSON.stringify(before).length ? 'identical' : 'DIFFERENT',
)
check(
  'and the answer holds the seeded rows: 3 calls, 3 completed jobs, 3 messages, 0.75 in cost',
  total(after.inference_calls) === 3 &&
    total(after.jobs_completed) === 3 &&
    total(after.messages_sent) === 3 &&
    Math.abs(total(after.inference_cost_usd) - 0.75) < 1e-9,
  `${String(total(after.inference_calls))} / ${String(total(after.jobs_completed))} / ${String(total(after.messages_sent))} / ${String(total(after.inference_cost_usd))}`,
)
check(
  'and it is dense: one point per day, 30 of them, in the office time zone',
  after.inference_calls.length === 30 && after.timezone === 'Pacific/Auckland',
  `${String(after.inference_calls.length)} points, ${String(after.timezone)}`,
)
check(
  'CONTROL: a window that starts a day late gives a different answer, so the comparison can fail',
  JSON.stringify(late) !== JSON.stringify(before) && total(late.jobs_completed) === 2,
  `late window counts ${String(total(late.jobs_completed))} completed jobs`,
)

// Leave the clone with what shipped.
await db.execute(NEW)
const failed = results.filter((r) => !r.ok).length
console.log(`${String(results.length - failed)}/${String(results.length)} passed`)
process.exit(failed === 0 ? 0 : 1)
