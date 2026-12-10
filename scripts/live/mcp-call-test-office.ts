import '../../src/safety/require-production-writes.ts'
/**
 * #519 (migrations 1186, 1187; ADR-0101), LIVE, on the TEST office only: a plan step calls `search_documents` on the
 * office's own MCP server (supabase/functions/mcp), after the tool was switched on and the question was answered.
 *
 *   ALLOW_PRODUCTION_CHECKS=1 ALLOW_PRODUCTION_WRITES=1 npx tsx scripts/live/mcp-call-test-office.ts
 *
 * Needs 1186 and 1187 applied and the worker code that carries `MCP_CALL` (this script runs that code itself; the deployed
 * worker never runs its job, which is held a day out). It writes ONLY to the TEST office (`app.test_office()`), refuses any
 * other office named on the command line, and takes away everything it made at the end, whether it passed or not:
 *
 *   1. an `mcp_clients` row for the TEST office with a random token made here (only its sha256 is stored there);
 *   2. the office's own endpoint registered as an MCP provider, that token stored as its credential (the vault, classed
 *      office_integration), and tools/list run over Streamable HTTP;
 *   3. a step naming `search_documents` asks nothing and calls nothing before the tool is switched on;
 *   4. the tool switched on by `verify-operator`; it reads `office` (#514), the step asks, and calls nothing yet;
 *   5. the question answered yes through `app.hq_answer_blocker`, the step run again: exactly one call, its result claimed
 *      once in job_steps, fenced and marked untrusted; a third run calls nothing more;
 *   6. cleanup: the tool switched off, the provider revoked, then the vault secret, the client row, the provider, its
 *      discovered tools and the offered capability row deleted, and the two jobs cancelled.
 *
 * Nothing secret is printed: the token is never logged, and every line says only whether a thing matched.
 */
import { createHash, randomBytes } from 'node:crypto'
import { compile } from '../../src/agents/perform.ts'
import { MCP_OPTIONS } from '../../src/agents/plan-mcp.ts'
import { ManagementApiExecutor } from '../../src/db/executor.ts'
import { mcpDiscoverHandler } from '../../src/handlers/mcp-discover.ts'

const ref = process.env.SUPABASE_PROJECT_REF ?? 'baujwlzcziasnfhhkchg'
const db = new ManagementApiExecutor(ref, process.env.SUPABASE_ACCESS_TOKEN ?? '')
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const rows = async (sql: string) => (await db.execute(sql)).rows as Record<string, unknown>[]
const one = async (sql: string) => (await rows(sql))[0] ?? {}
const json = (v: unknown): Record<string, unknown> =>
  (typeof v === 'string' ? JSON.parse(v) : (v ?? {})) as Record<string, unknown>
let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail: string) => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} - ${detail}`)
}
const run = Date.now().toString(36)
const BY = 'verify-operator'

// ---- the office: the TEST office and nothing else ------------------------------------------------------------------
const offices = await one(
  'select app.test_office()::text as test, app.operator_office()::text as operator',
)
const TEST = String(offices.test ?? '')
const named = process.argv[2]
if (TEST === '' || TEST === 'null' || TEST === String(offices.operator ?? '')) {
  console.error('refused: this deployment has no TEST office distinct from the operator office')
  process.exit(1)
}
if (named !== undefined && named !== TEST) {
  console.error('refused: this script runs only on the TEST office, and the office named is not it')
  process.exit(1)
}
const OFFICE = TEST

// Made here, for this run. Never printed; only its sha256 is stored in mcp_clients.
const TOKEN = `mcp_live519_${randomBytes(32).toString('base64url')}`
const CLIENT = `live-519-${run}`
const NAME = `live519${run.slice(-5)}`
const CAPABILITY = `${NAME}.search_documents`
const REQUEST = 'search the office documents for the budget'
const ARGS = { limit: 3, query: 'budget' }
const made: { provider?: string; jobs: string[]; offered: boolean } = { jobs: [], offered: false }

const planOf = (args: unknown) => ({
  goal: REQUEST,
  how: 'model',
  refused: [],
  steps: [
    {
      arguments: args,
      audience: 'office',
      capability: CAPABILITY,
      id: 's1',
      needs: [],
      specialist: null,
      why: 'look it up',
    },
  ],
  unreachable: [],
})
const stepFor = (job: string) => compile(planOf(ARGS) as never, db as never, job, null, REQUEST)[0]
const outcomeOf = (r: unknown) =>
  ((r as { outcome?: Record<string, unknown> } | undefined)?.outcome ?? {}) as {
    found?: boolean
    already?: boolean
    impediment?: string
    saw?: string
    untrusted?: boolean
    truncated?: boolean
  }
const claims = async (job: string) =>
  rows(`select effect_kind, effect_ref, finished_at is not null as finished, outcome from public.job_steps
         where job_id = ${lit(job)}::uuid and step like 'plan-mcp:%' order by began_at`)
const harnessJob = async (): Promise<string> => {
  const id = String(
    (
      await one(`insert into public.jobs (kind, requested_by, idempotency_key, correlation_id, office_id, synthetic,
                                           pinned_config, not_before)
                 values ('office.pursue', ${lit(BY)}, ${lit(`live-519-${run}-${crypto.randomUUID()}`)}, gen_random_uuid(),
                         ${lit(OFFICE)}::uuid, true, '{"origin_namespace":"verify"}'::jsonb,
                         now() + interval '1 day')
                 returning job_id::text as id`)
    ).id,
  )
  made.jobs.push(id)
  return id
}

try {
  // ---- 1-2. the client, the provider, the credential, discovery ------------------------------------------------------
  const endpoint = String((await one('select app.own_mcp_endpoint() as e')).e)
  await db.execute(`insert into public.mcp_clients (client_id, display_name, token_sha256, scopes, enabled, office_id, kind)
    values (${lit(CLIENT)}, 'Live 519 (TEST office, removed at the end)',
            ${lit(createHash('sha256').update(TOKEN, 'utf8').digest('hex'))}, array['read'], true, ${lit(OFFICE)}::uuid, 'other')`)
  await one(
    `select app.register_mcp_provider(${lit(OFFICE)}::uuid, ${lit(NAME)}, ${lit(endpoint)}, ${lit(NAME)}, 'none', null, ${lit(BY)})::text as r`,
  )
  made.provider = String(
    (
      await one(
        `select provider_id::text as id from public.mcp_providers where office_id = ${lit(OFFICE)}::uuid and name = ${lit(NAME)}`,
      )
    ).id,
  )
  const discoverJob = String(
    (
      await one(`select job_id::text as id from public.jobs where kind = 'mcp.discover' and office_id = ${lit(OFFICE)}::uuid
                  and pinned_config ->> 'provider' = ${lit(NAME)} order by created_at desc limit 1`)
    ).id,
  )
  made.jobs.push(discoverJob)
  // The deployed worker does not run it; this script does, once the credential is held.
  await db.execute(
    `update public.jobs set not_before = now() + interval '1 day' where job_id = ${lit(discoverJob)}::uuid and state = 'queued'`,
  )
  const stored = json(
    (
      await one(
        `select app.mcp_provider_set_credential(${lit(OFFICE)}::uuid, ${lit(made.provider)}::uuid, ${lit(TOKEN)}, ${lit(BY)})::text as r`,
      )
    ).r,
  )
  check(
    'the credential is stored in the vault under the server’s name and nothing of it comes back',
    JSON.stringify(stored) === '{"stored":true}',
    JSON.stringify(stored),
  )
  const found = await mcpDiscoverHandler({ db: db as never }).handle(
    { jobId: discoverJob } as never,
    db as never,
  )
  const listed =
    await rows(`select discovered_id::text as id, external_name, allowed_at from public.mcp_discovered_tools
                              where provider_id = ${lit(made.provider)}::uuid order by external_name`)
  const search = listed.find((t) => t.external_name === 'search_documents')
  check(
    'tools/list over Streamable HTTP lists search_documents and switches nothing on',
    search !== undefined && listed.every((t) => t.allowed_at === null),
    `${String(listed.length)} tool(s); ${String(found.body).slice(0, 100)}`,
  )

  // ---- 3. before it is switched on -------------------------------------------------------------------------------------
  const j0 = await harnessJob()
  const s0 = await stepFor(j0)?.run({})
  check(
    'before it is switched on, a step naming it asks nothing and calls nothing',
    String(outcomeOf(s0).impediment ?? '').includes('not switched on') &&
      s0?.pause === undefined &&
      (await claims(j0)).length === 0,
    String(outcomeOf(s0).impediment ?? '').slice(0, 90),
  )

  // ---- 4. switched on; it reads office; the step asks ------------------------------------------------------------------
  const on = json(
    (
      await one(
        `select app.mcp_tool_switch(${lit(OFFICE)}::uuid, ${lit(String(search?.id))}::uuid, true, ${lit(BY)})::text as r`,
      )
    ).r,
  )
  made.offered = on.ok === true
  const audience = String(
    (
      await one(
        `select app.destination_audience(${lit(OFFICE)}::uuid, ${lit(JSON.stringify({ capability: CAPABILITY, kind: 'mcp' }))}::jsonb) as a`,
      )
    ).a,
  )
  check(
    'verify-operator switches it on for the TEST office; the office’s own server reads office (#514)',
    on.ok === true && on.capability === CAPABILITY && audience === 'office',
    `${String(on.capability ?? on.error)}; reads ${audience}`,
  )
  const j = await harnessJob()
  const step = stepFor(j)
  const first = await step?.run({})
  const blocker = await one(`select blocker_id::text as id, requested_action from public.blockers
                              where job_id = ${lit(j)}::uuid and state = 'open' order by created_at desc limit 1`)
  check(
    'the step asks first, about exactly this call, and nothing is claimed before the answer',
    first?.pause?.reason === 'awaiting_approval' &&
      typeof blocker.id === 'string' &&
      String(blocker.requested_action).includes('search_documents') &&
      (await claims(j)).length === 0,
    `${String(first?.pause?.reason)}; ${String(blocker.requested_action ?? 'no question')}`,
  )

  // ---- 5. yes; one call; claimed once; data ----------------------------------------------------------------------------
  const answered = json(
    (
      await one(
        `select app.hq_answer_blocker(${lit(OFFICE)}::uuid, ${lit(String(blocker.id))}::uuid, ${lit(MCP_OPTIONS[0])}, ${lit(BY)})::text as r`,
      )
    ).r,
  )
  const second = await step?.run({})
  const o = outcomeOf(second)
  const after = await claims(j)
  check(
    'after the yes it calls once: the result is claimed and finished once in job_steps, fenced and marked untrusted',
    answered.error === undefined &&
      after.length === 1 &&
      after[0]?.effect_kind === 'external' &&
      after[0]?.finished === true &&
      String(after[0]?.effect_ref) === `mcp:${made.provider}:search_documents` &&
      o.untrusted === true &&
      typeof o.saw === 'string',
    `found ${String(o.found)}, truncated ${String(o.truncated)}, ${String(o.impediment ?? 'no impediment')}`,
  )
  console.log(
    `     what came back (first 300 characters, TEST office documents only):\n${String(o.saw ?? '')
      .slice(0, 300)
      .replace(/^/gm, '     | ')}`,
  )
  const third = await step?.run({})
  check(
    'the same step again returns the recorded result and calls nothing more',
    outcomeOf(third).already === true && (await claims(j)).length === 1,
    `already ${String(outcomeOf(third).already)}`,
  )
} catch (e) {
  failed++
  console.log(
    `FAIL the run stopped: ${e instanceof Error ? e.message.slice(0, 200) : 'unknown error'}`,
  )
} finally {
  // ---- 6. cleanup, whatever happened ----------------------------------------------------------------------------------
  const tidy = async (what: string, sql: string) => {
    try {
      await db.execute(sql)
      console.log(`tidy ${what}`)
    } catch (e) {
      failed++
      console.log(
        `FAIL tidy ${what}: ${e instanceof Error ? e.message.slice(0, 160) : 'unknown error'}`,
      )
    }
  }
  const p = made.provider
  if (p !== undefined) {
    await tidy(
      'switched every tool of the provider off',
      `select app.mcp_tool_switch(${lit(OFFICE)}::uuid, d.discovered_id, false, ${lit(BY)})
         from public.mcp_discovered_tools d where d.provider_id = ${lit(p)}::uuid and d.allowed_at is not null`,
    )
    await tidy(
      'revoked the provider',
      `select app.revoke_mcp_provider(${lit(OFFICE)}::uuid, ${lit(p)}::uuid)`,
    )
    await tidy(
      'deleted its discovered tools',
      `delete from public.mcp_discovered_tools where provider_id = ${lit(p)}::uuid`,
    )
    await tidy(
      'deleted the provider',
      `delete from public.mcp_providers where provider_id = ${lit(p)}::uuid and office_id = ${lit(OFFICE)}::uuid`,
    )
    await tidy(
      'deleted the vault secret',
      `delete from vault.secrets where name = ${lit(`mcp.provider.${p}.bearer`)}`,
    )
  }
  /*
    DISABLED, not deleted (first live run, 10 December 2026): the office's own MCP server records each call in mcp_calls,
    which references the client, so a delete is refused (23503) and the audit row must stay. Disabling it means its token,
    never printed and never stored outside this run, can no longer be used.
  */
  await tidy(
    'disabled the client row (kept: mcp_calls records its call)',
    `update public.mcp_clients set enabled = false, disabled_reason = 'live 519 run ended'
      where client_id = ${lit(CLIENT)} and office_id = ${lit(OFFICE)}::uuid`,
  )
  await tidy(
    'deleted the offered capability row',
    `delete from public.tool_permissions where tool = ${lit(CAPABILITY)}`,
  )
  if (made.jobs.length > 0)
    await tidy(
      'cancelled the jobs',
      `update public.jobs set state = 'cancelled', state_reason = 'live-519 fixture', leased_by = null, leased_until = null
        where job_id = any (array[${made.jobs.map(lit).join(',')}]::uuid[]) and office_id = ${lit(OFFICE)}::uuid
          and state in ('queued','paused','retrying')`,
    )
}

console.log(`\n${String(passed)}/${String(passed + failed)} passed`)
process.exit(failed === 0 ? 0 : 1)
