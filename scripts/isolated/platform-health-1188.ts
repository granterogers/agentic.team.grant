/**
 * Migration 1188: the platform's health is read against its free-tier limits (ADR-0102).
 *
 *   npx tsx scripts/isolated/platform-health-1188.ts <replica-db>
 *
 * On a disposable clone, Storage, backups, prune steps and pg_cron history are seeded and app.platform_health is read
 * for the operator's office:
 *
 *   - the levels: storage at 60% green, 75% orange, 86% red, against the limit in platform.free_tier_limits (and a
 *     changed limit changes the level: the row is the one place); the SQL lines agree with levelFor in
 *     src/ops/platform-health.ts over a table of cases;
 *   - backups: finished runs counted, an interrupted run (no manifest, over six hours old) orange with its bytes, a run
 *     still being written not counted as interrupted; a refused prune ORANGE with its own sentence and "2 nights
 *     running", a prune that deleted green;
 *   - pg_cron: one failure orange, five red; the worker heartbeat green a minute after a run, orange at ten, red with none;
 *   - the gate: another office (the test office) is answered operator_required with no figure; only service_role may
 *     call the public doors; the token reader refuses anyone but the operator acting as their own office; the setter
 *     refuses a wrong shape, stores a right one (read back by the reader, never by the page), and drops the cache; the
 *     cache refuses a reading that carries a credential;
 *   - CONTROL: a platform_level that never says red is caught by the same check (in a transaction rolled back), so this
 *     proof can go red.
 *
 * Red on a clone without 1188 (app.platform_health does not exist).
 */
import { levelFor } from '../../src/ops/platform-health.ts'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'x1188')
let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail = '') => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === '' ? '' : ` - ${detail}`}`)
}
const one = async (sql: string) =>
  ((await db.execute(sql)).rows[0] ?? {}) as Record<string, unknown>
const refuses = async (sql: string): Promise<string> => {
  try {
    await db.execute(sql)
    return ''
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

type M = {
  key: string
  level: string
  says: string
  used: number | null
  bytes?: number
  refused_in_a_row?: number
}
const OP = String((await one('select app.operator_office()::text o')).o)
const OTHER = String(
  (
    await one(
      `select office_id::text o from public.offices where state = 'active' and office_id <> '${OP}'::uuid order by kind = 'test' desc limit 1`,
    )
  ).o,
)
const ACTOR = String((await one(`select app.office_actor('${OP}'::uuid) a`)).a)
const health = async (office = OP) =>
  (await one(`select app.platform_health('${office}'::uuid) h`)).h as Record<string, unknown>
const metric = async (key: string): Promise<M> =>
  ((await health()).metrics as M[]).find((m) => m.key === key) ?? {
    key,
    level: 'missing',
    says: '',
    used: null,
  }

// ------------------------------------------------------------------------------------------- the twins agree
{
  const cases = [0, 50, 69.9, 70, 70.1, 84.9, 85, 99, 100, 150]
  const sql = (
    await one(`select array_agg(app.platform_level(p, 70, 85) order by i)::text a
                            from unnest(array[${cases.join(',')}]::numeric[]) with ordinality as t(p, i)`)
  ).a
  const ts = `{${cases.map((p) => levelFor(p, 70, 85)).join(',')}}`
  check(
    'app.platform_level and levelFor agree on every case',
    sql === ts,
    `${String(sql)} vs ${ts}`,
  )
}

// ------------------------------------------------------------------------------------------- storage levels
await db.execute(
  `insert into storage.buckets (id, name) values ('backups', 'backups') on conflict (id) do nothing`,
)
await db.execute(
  `insert into storage.buckets (id, name) values ('documents', 'documents') on conflict (id) do nothing`,
)
await db.execute(`delete from storage.objects`)
const object = async (bucket: string, name: string, bytes: number, hoursAgo = 30) => {
  await db.execute(`insert into storage.objects (bucket_id, name, metadata, created_at)
    values ('${bucket}', '${name}', jsonb_build_object('size', ${String(bytes)}), now() - interval '${String(hoursAgo)} hours')`)
}
const run = () => `run-${crypto.randomUUID()}`
// A finished run: data plus its manifest.
const finished = run()
await object('backups', `${finished}/public.jobs.json.gz`, 100_000_000, 8)
await object('backups', `${finished}/manifest.json.gz`, 1000, 8)
// An interrupted run: data, no manifest, a day old.
const broken = run()
await object('backups', `${broken}/public.jobs.json.gz`, 112_000_000, 30)
// A run still being written: no manifest yet, minutes old.
const writing = run()
await object('backups', `${writing}/public.jobs.json.gz`, 1_000_000, 0)
// Documents to set the total: 100 + 0.001 + 112 + 1 + 387 = 600 MB of 1 GB.
await object('documents', 'doc/a.pdf', 386_999_000)
{
  const s = await metric('storage')
  check(
    'Storage at 60% of 1 GB is green',
    s.level === 'green' && s.used === 600_000_000,
    JSON.stringify(s),
  )
  await object('documents', 'doc/b.pdf', 150_000_000)
  const o = await metric('storage')
  check(
    'at 75% it is orange, and says so',
    o.level === 'orange' && /75(\.0)?% of the free tier/.test(o.says),
    JSON.stringify(o),
  )
  await object('documents', 'doc/c.pdf', 110_000_000)
  const r = await metric('storage')
  check('at 86% it is red', r.level === 'red', JSON.stringify(r))
  const buckets = (r as unknown as { buckets: { bucket: string; bytes: number }[] }).buckets
  check(
    'and each bucket is counted on its own, largest first',
    buckets[0]?.bucket === 'documents' &&
      buckets[0]?.bytes === 646_999_000 &&
      buckets[1]?.bucket === 'backups',
    JSON.stringify(buckets),
  )
  // The limit is read from the one row: raise it and the same bytes are green.
  await db.execute(`update public.system_config set value = jsonb_set(value, '{supabase,storage_bytes}', '2000000000')
                     where key = 'platform.free_tier_limits'`)
  const raised = await metric('storage')
  check(
    'the limit comes from platform.free_tier_limits (2 GB: the same 860 MB is green)',
    raised.level === 'green',
    JSON.stringify(raised),
  )
  await db.execute(`update public.system_config set value = jsonb_set(value, '{supabase,storage_bytes}', '1000000000')
                     where key = 'platform.free_tier_limits'`)
}

// ------------------------------------------------------------------------------------------- backups
{
  const i = await metric('interrupted')
  check(
    'one interrupted run (no manifest, a day old) is orange with its 112 MB; the run being written is not counted',
    i.level === 'orange' && i.used === 1 && i.bytes === 112_000_000 && /112 MB/.test(i.says),
    JSON.stringify(i),
  )
  const b = await metric('backups')
  check(
    'the finished run is counted and is fresh enough',
    b.level === 'green' && b.used === 1,
    JSON.stringify(b),
  )
}
const job = String(
  (
    await one(`insert into public.jobs (office_id, kind, requested_by, idempotency_key, correlation_id)
               values ('${OP}'::uuid, 'office.backup', 'scheduler', 'p1188-${String(Date.now())}', gen_random_uuid())
             returning job_id::text j`)
  ).j,
)
let nights = 0
const prune = async (outcome: Record<string, unknown>) => {
  nights++
  const j =
    nights === 1
      ? job
      : String(
          (
            await one(`insert into public.jobs (office_id, kind, requested_by, idempotency_key, correlation_id)
                       values ('${OP}'::uuid, 'office.backup', 'scheduler', 'p1188-${String(Date.now())}-${String(nights)}', gen_random_uuid())
                     returning job_id::text j`)
          ).j,
        )
  await db.execute(`insert into public.job_steps (job_id, step, ordinal, began_at, finished_at, outcome, schema_version, code_version)
    values ('${j}'::uuid, 'prune', 9, now() - interval '${String(10 - nights)} minutes', now() - interval '${String(10 - nights)} minutes',
            '${JSON.stringify(outcome).replace(/'/g, "''")}'::jsonb, 1, 'p1188')`)
}
{
  const none = await metric('prune')
  check('no prune yet is unknown, not green', none.level === 'unknown', JSON.stringify(none))
  await prune({ deleted: ['run-a', 'run-b'], kept: 9 })
  const ok = await metric('prune')
  check(
    'a prune that deleted is green and says what it did',
    ok.level === 'green' && /removed 2 backups and kept 9/.test(ok.says),
    ok.says,
  )
  const sentence =
    'the plan names 6 runs to delete, more than the 3 a night it may delete on its own'
  await prune({ refusedLoudly: sentence, kept: 9 })
  await prune({ refusedLoudly: sentence, kept: 9 })
  const r = await metric('prune')
  check(
    'a refused prune is ORANGE, with its own sentence and "2 nights running"',
    r.level === 'orange' &&
      r.says.includes(sentence) &&
      /2 nights running/.test(r.says) &&
      r.refused_in_a_row === 2,
    JSON.stringify(r),
  )
}

// ------------------------------------------------------------------------------------------- pg_cron and the heartbeat
await db.execute(`delete from cron.job_run_details`)
const cronRun = async (job: string, status: string, minutesAgo: number) => {
  await db.execute(`insert into cron.job_run_details (jobid, status, start_time, end_time, command, database, username)
    select j.jobid, '${status}', now() - interval '${String(minutesAgo)} minutes', now() - interval '${String(minutesAgo)} minutes',
           'p1188', current_database(), 'postgres'
      from cron.job j where j.jobname = '${job}'`)
}
{
  const none = await metric('heartbeat')
  check('a heartbeat that has never run is red', none.level === 'red', JSON.stringify(none))
  await cronRun('worker-heartbeat', 'succeeded', 10)
  check('a heartbeat ten minutes old is orange', (await metric('heartbeat')).level === 'orange')
  await cronRun('worker-heartbeat', 'succeeded', 1)
  check('a heartbeat a minute old is green', (await metric('heartbeat')).level === 'green')
  check('no cron failure is green', (await metric('cron')).level === 'green')
  await cronRun('backup-pager', 'failed', 30)
  const one1 = await metric('cron')
  check(
    'one failed cron run in 24 hours is orange and names the job',
    one1.level === 'orange' && /backup-pager/.test(one1.says),
    one1.says,
  )
  for (const m of [40, 50, 60, 70]) await cronRun('backup-pager', 'failed', m)
  check('five are red', (await metric('cron')).level === 'red')
  await cronRun('backup-pager', 'failed', 60 * 30)
  check('a failure older than a day is not counted', (await metric('cron')).used === 5)
}

// ------------------------------------------------------------------------------------------- the gate
{
  const h = await health()
  check(
    "the operator's office is answered with every database metric and the token names, never a value",
    h.ok === true &&
      (h.metrics as M[]).length === 9 &&
      typeof (h.tokens as Record<string, unknown>).vercel === 'boolean',
    JSON.stringify(h).slice(0, 200),
  )
  const o = await health(OTHER)
  check(
    'another office is refused with operator_required and carries no figure',
    o.ok === false && o.error === 'operator_required' && o.metrics === undefined,
    JSON.stringify(o),
  )
  const priv = await one(`select
      has_function_privilege('anon', 'public.platform_health(uuid)', 'execute') a,
      has_function_privilege('authenticated', 'public.platform_api_token(uuid, text, text)', 'execute') b,
      has_function_privilege('service_role', 'public.platform_health(uuid)', 'execute') c,
      has_function_privilege('service_role', 'app.platform_health(uuid)', 'execute') d`)
  check(
    'only service_role may call the public doors, and nobody the app functions',
    priv.a === false && priv.b === false && priv.c === true && priv.d === false,
    JSON.stringify(priv),
  )
}
{
  const wrong = await one(
    `select app.hq_set_platform_token('${OP}'::uuid, 'supabase', 'not-a-token', '${ACTOR}') r`,
  )
  check(
    'the setter refuses a Supabase token of the wrong shape',
    /starts with sbp_/.test(JSON.stringify(wrong.r)),
    JSON.stringify(wrong.r),
  )
  const slack = await one(
    // A fabricated Slack-shaped token, refused as the wrong service. secret-scan:allow-shape
    `select app.hq_set_platform_token('${OP}'::uuid, 'vercel', 'xoxb-1234567890-abcdefghijkl', '${ACTOR}') r`,
  )
  check(
    'and a Slack token pasted as the Vercel one',
    /not a Vercel token/.test(JSON.stringify(slack.r)),
    JSON.stringify(slack.r),
  )
  const stranger = await one(
    `select app.hq_set_platform_token('${OTHER}'::uuid, 'vercel', 'abcdefghijklmnopqrstuvwxyz', app.office_actor('${OTHER}'::uuid)) r`,
  )
  check(
    'another office may not save one',
    JSON.stringify(stranger.r).includes('error') && !JSON.stringify(stranger.r).includes('stored'),
    JSON.stringify(stranger.r),
  )
  await db.execute(`insert into app.platform_readings (source, reading) values ('vercel', '{"source":"vercel","state":"ok","metrics":[]}')
                    on conflict (source) do update set reading = excluded.reading, measured_at = now()`)
  const token = 'vercelProofToken0123456789'
  const saved = await one(
    `select app.hq_set_platform_token('${OP}'::uuid, 'vercel', '  ${token}${String.fromCharCode(0x200b)} ', '${ACTOR}') r`,
  )
  const back = await one(`select app.platform_api_token('${OP}'::uuid, '${ACTOR}', 'vercel') t`)
  check(
    'a right one is stored (whitespace and a zero-width space taken out) and read back by the gateway door',
    (saved.r as Record<string, unknown>).stored === true && back.t === token,
    JSON.stringify(saved.r),
  )
  check(
    'saving drops the cached reading made with the old token',
    (await one(`select count(*)::int n from app.platform_readings where source = 'vercel'`)).n ===
      0,
  )
  check(
    'the page sees only that a Vercel token is held',
    ((await health()).tokens as Record<string, unknown>).vercel === true &&
      !JSON.stringify(await health()).includes(token),
  )
  const asOther = await refuses(
    `select app.platform_api_token('${OTHER}'::uuid, app.office_actor('${OTHER}'::uuid), 'vercel')`,
  )
  const asNobody = await refuses(
    `select app.platform_api_token('${OP}'::uuid, 'someone-else', 'vercel')`,
  )
  const otherName = await refuses(
    `select app.platform_api_token('${OP}'::uuid, '${ACTOR}', 'notion')`,
  )
  check(
    'the token door refuses another office, another person, and any other name',
    /refused/.test(asOther) && /refused/.test(asNobody) && /refused/.test(otherName),
    [asOther, asNobody, otherName].join(' | '),
  )
  const bad = await one(
    `select app.platform_reading_put('${OP}'::uuid, '${ACTOR}', 'supabase', '{"source":"supabase","detail":"Bearer abc"}') r`,
  )
  const good = await one(
    `select app.platform_reading_put('${OP}'::uuid, '${ACTOR}', 'supabase', '{"source":"supabase","state":"ok","metrics":[]}') r`,
  )
  check(
    'the cache refuses a reading that carries a credential and keeps a clean one',
    JSON.stringify(bad.r).includes('looks_like_a_secret') &&
      JSON.stringify(good.r).includes('true'),
  )
  const cached = (await health()).readings as Record<string, { age_seconds: number }>
  check(
    'and the reading comes back with its age',
    typeof cached.supabase?.age_seconds === 'number',
    JSON.stringify(cached),
  )
  check(
    'vercel.api_token is classified infra, so check:system-secrets accepts it',
    (await one(`select app.credential_class('vercel.api_token') c`)).c === 'infra',
  )
}

// ------------------------------------------------------------------------------------------- CONTROL
{
  await db.execute('begin')
  await db.execute(`create or replace function app.platform_level(p_percent numeric, p_orange numeric, p_red numeric)
    returns text language sql immutable set search_path to '' as $f$ select 'green'::text $f$`)
  const sabotaged = await metric('storage')
  await db.execute('rollback')
  const caught = !(sabotaged.level === 'red')
  check(
    'CONTROL: a platform_level that never says red is caught by the storage check',
    caught,
    JSON.stringify(sabotaged),
  )
  check('and the real one is back after the rollback', (await metric('storage')).level === 'red')
}

console.log(`\n${String(passed)}/${String(passed + failed)} passed`)
await db.end()
process.exit(failed === 0 ? 0 : 1)
