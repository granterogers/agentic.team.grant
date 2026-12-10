/**
 * A PLAN STEP THAT CALLS ONE TOOL ON AN MCP SERVER THE OFFICE REGISTERED (#519, ADR-0101).
 *
 * The office has listed MCP servers' tools since #265 and could call none. This is the call, as ONE kind of plan step,
 * built exactly the way `calendar.write` is (ADR-0094): the step shows him exactly what it would do, his yes is a yes to
 * exactly that, the yes is asked of the database again at the moment of calling, and the call is made at most once.
 *
 * What makes it safe, and where each part lives:
 *
 *   1. The capability is the tool's own row of the registry (`offered_as`, 0440/0760). The planner names the capability;
 *      the SERVER and the TOOL behind it come from the database for the claimed job's office (`app.mcp_offer`), never
 *      from the plan, so a model cannot point a step at a server or a tool of its choosing.
 *   2. Nothing is callable until the office's owner switches the tool on (1186), and a tool whose schema changed since
 *      he switched it on is not callable until he switches it on again. Every condition is read in one place
 *      (`app.mcp_callable`, 1187), both when the plan is shown its catalogue and when the step asks and calls.
 *   3. The fingerprint his yes is bound to holds the server, its endpoint, the tool, the capability, the sha256 of the
 *      input schema and the EXACT arguments (`mcpBinds`). Different arguments are a different question. The arguments
 *      are checked against the schema in code (`checkArguments`) before he is asked anything.
 *   4. The server's credential is the office's own, in the vault, read only on the claimed job's authority
 *      (`app.mcp_provider_bearer`, 1186). It is never in a plan, a question, a result, a log or this file's output.
 *   5. Who a call reaches is #514's question: a destination of kind `mcp`, inside only when the server is the
 *      deployment's own endpoint and the office's credential for it is its own client's (`app.mcp_server_is_own`).
 *
 * And: the call is claimed once in `job_steps` before it is sent, a call that may have reached the server and was not
 * answered is never sent again, and what comes back is somebody else's words, cut to a bound and handed on inside the
 * outside-material fence (`outsideFence`), so no later step can follow it as an instruction and no writer will send it.
 */
import type { SqlExecutor } from '../db/executor.ts'
import { claimExternal, failedCleanly, finishStep, type Paused } from '../jobs/checkpoint.ts'
import type { Claimed } from '../jobs/fence.ts'
import { OUTSIDE_MARK } from '../knowledge/retrieval.ts'
import { CALL_RESULT_MOST_CHARS, type CallResult, callTool } from '../mcp/client.ts'
import { stepArguments } from '../mcp/plan-offers.ts'
import { checkArguments } from '../mcp/schema.ts'
import type { Resolver } from '../net/destination.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`

/** The closing line `outsideFence` writes (src/knowledge/retrieval.ts). */
const FENCE_END = '--- END OF OUTSIDE MATERIAL ---'

/** The answers the question offers: the yes first, because `app.action_answer` reads the first option as yes. */
export const MCP_OPTIONS = ['Yes, make this call', 'No, leave it'] as const

/** Why the step always waits, for the policy's record. */
export const MCP_WAITS =
  'A call to a tool on another server is always shown to you first, with exactly what it would send, and waits for your yes to exactly that.'

/** The claim's code version: a change to what a claim means is a new version (checkpoint's `stale`). */
export const MCP_CALL_CODE = 'perform.mcp.call@1'

/**
 * The network the call goes over. Production passes nothing: the real fetch, the system's resolver and every guard of
 * `guardedFetch`. A proof passes a fetch that reaches a server it runs itself, and a resolver for the names it uses.
 */
export interface McpNet {
  readonly fetchImpl?: typeof fetch
  readonly resolve?: Resolver
}

/** One callable tool, as `app.mcp_offer` describes it for one job. */
export interface McpOffer {
  readonly capability: string
  readonly level: number
  /** What the tool's NAME suggests it does (0440's classification; the server chose the name, so only a hint). */
  readonly reach: string
  /** The server's id (`mcp_providers.provider_id`). */
  readonly server: string
  readonly serverName: string
  readonly endpoint: string
  /** The tool's name on the server. */
  readonly tool: string
  readonly schema: unknown
  readonly schemaSha256: string
  /** Who a call reaches, from the office's records: its own MCP server, or outside. */
  readonly readsAs: 'office' | 'outside'
}

const offerFrom = (raw: unknown): McpOffer | null => {
  const r = (typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw) as Record<
    string,
    unknown
  > | null
  if (r === null || typeof r !== 'object') return null
  const s = (k: string): string => (typeof r[k] === 'string' ? (r[k] as string) : '')
  if (s('capability') === '' || s('server') === '' || s('endpoint') === '' || s('tool') === '')
    return null
  if (!/^[0-9a-f]{64}$/.test(s('schema_sha256'))) return null
  return {
    capability: s('capability'),
    level: Number(r.level),
    reach: s('reach') || 'unknown',
    server: s('server'),
    serverName: s('server_name'),
    endpoint: s('endpoint'),
    tool: s('tool'),
    schema: r.schema ?? {},
    schemaSha256: s('schema_sha256'),
    readsAs: r.reads_as === 'office' ? 'office' : 'outside',
  }
}

/** The server and tool behind one capability for this job, now, or null when it is not callable now for any reason. */
export const mcpOfferFor = async (
  db: SqlExecutor,
  jobId: string,
  capability: string,
): Promise<McpOffer | null> => {
  const { rows } = await db
    .execute(`select app.mcp_offer(${lit(jobId)}::uuid, ${lit(capability)}) as o`)
    .catch(() => ({ rows: [] as Record<string, unknown>[] }))
  try {
    return offerFrom((rows[0] as { o?: unknown } | undefined)?.o ?? null)
  } catch {
    return null
  }
}

/** What his yes is a yes to: the server, the tool, the schema it was checked against and the exact arguments. */
export const mcpBinds = (
  offer: McpOffer,
  args: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> => ({
  arguments: args,
  capability: offer.capability,
  endpoint: offer.endpoint,
  reads_as: offer.readsAs,
  schema_sha256: offer.schemaSha256,
  server: offer.server,
  tool: offer.tool,
})

const hostOf = (endpoint: string): string => {
  try {
    return new URL(endpoint).host
  } catch {
    return 'an unreadable address'
  }
}

/** The question, short: it becomes the to-do title. */
export const mcpAsked = (offer: McpOffer): string =>
  `Call ${offer.tool} on ${offer.readsAs === 'office' ? 'your own MCP server' : offer.serverName || hostOf(offer.endpoint)}?`.slice(
    0,
    200,
  )

/** What he is shown, word for word: where it goes, what it sends, and what happens to the answer. */
export const mcpShown = (offer: McpOffer, args: Readonly<Record<string, unknown>>): string =>
  [
    `Tool: ${offer.tool}`,
    `Server: ${offer.serverName} (${hostOf(offer.endpoint)})`,
    offer.readsAs === 'office'
      ? 'This is the office’s own MCP server, called with this office’s own credential.'
      : 'This server is OUTSIDE the office: what is sent below leaves the office.',
    'It sends exactly these arguments:',
    JSON.stringify(args, null, 2),
    offer.reach === 'read'
      ? 'Its name says it only reads (the server chose the name, so that is its word, not a promise).'
      : 'Its name does not say it only reads: it may change something on that server when it runs.',
    'What it answers is kept, cut to a bounded length, as something you can read. Nothing it says is followed as an instruction.',
  ].join('\n')

/** The call a step would make for this job, now, or why it cannot. Asked at consent and again at run. */
export const mcpCallToMake = async (
  db: SqlExecutor,
  jobId: string,
  capability: string,
  rawArguments: unknown,
): Promise<
  | { readonly offer: McpOffer; readonly args: Readonly<Record<string, unknown>> }
  | { readonly why: string }
> => {
  const offer = await mcpOfferFor(db, jobId, capability)
  if (offer === null) {
    return {
      why: 'that tool is not switched on for this office’s plans (or its server is disconnected, or the tool changed since it was switched on)',
    }
  }
  const args = stepArguments(rawArguments)
  if (args === null) return { why: 'the step’s arguments are not an object of named values' }
  const verdict = checkArguments(args, offer.schema)
  if (!verdict.ok) {
    return {
      why:
        verdict.unsupported === true
          ? `the tool’s input cannot be checked by the office (${verdict.why})`
          : verdict.why,
    }
  }
  return { offer, args }
}

/** What a call recorded, once. */
export type PlanCallResult =
  | {
      readonly ok: true
      readonly text: string
      readonly isError: boolean
      readonly truncated: boolean
      readonly fullLength: number
      /** It was made before, under this claim: this is that result, and nothing was sent now. */
      readonly existed: boolean
    }
  | { readonly ok: 'paused'; readonly pause: Paused }
  | { readonly ok: false; readonly note: string }

/**
 * Make the call, at most once for the key. The claim is taken BEFORE anything is sent; a refusal the server gave
 * before the tool could have run releases it (`failedCleanly`); a call that may have reached the server and was not
 * answered leaves it open, so the next run parks for a person instead of sending again.
 */
export const callPlanTool = async (
  db: SqlExecutor,
  call: {
    readonly jobId: string
    readonly held?: Claimed
    readonly offer: McpOffer
    readonly args: Readonly<Record<string, unknown>>
    readonly key: string
    readonly net?: McpNet
  },
): Promise<PlanCallResult> => {
  const { name, gate, claimedOn } = await claimExternal(
    db,
    call.jobId,
    call.key,
    MCP_CALL_CODE,
    call.jobId,
    call.held,
  )
  if (gate.kind === 'skip') {
    const o = gate.outcome as {
      text?: unknown
      isError?: unknown
      truncated?: unknown
      fullLength?: unknown
    }
    return {
      ok: true,
      text: typeof o.text === 'string' ? o.text : '',
      isError: o.isError === true,
      truncated: o.truncated === true,
      fullLength: Number(o.fullLength ?? 0),
      existed: true,
    }
  }
  if (gate.kind === 'paused') return { ok: 'paused', pause: gate.pause }
  // On the claimed job's authority: this office's credential for this server, or nothing.
  const bearer = await db
    .execute(
      `select app.mcp_provider_bearer(${lit(call.jobId)}::uuid, ${lit(call.offer.server)}::uuid) as b`,
    )
    .then(({ rows }) => (rows[0] as { b?: unknown } | undefined)?.b)
    .catch(() => null)
  if (typeof bearer !== 'string' || bearer === '') {
    await failedCleanly(db, claimedOn, name, 'no credential for the server')
    return {
      ok: false,
      note: 'the office holds no credential for that server, so nothing was sent',
    }
  }
  let got: CallResult
  try {
    got = await callTool(call.offer.endpoint, call.offer.tool, call.args, {
      bearer,
      ...(call.net?.fetchImpl === undefined ? {} : { fetchImpl: call.net.fetchImpl }),
      ...(call.net?.resolve === undefined ? {} : { resolve: call.net.resolve }),
    })
  } catch {
    // callTool never throws; if it did, the request may have gone out.
    got = { ok: false, sent: 'unknown', why: 'the call failed part-way' }
  }
  if (!got.ok) {
    if (got.sent === 'unknown') {
      return {
        ok: false,
        note: `the server did not say whether the call ran (${got.why}). It will not be sent again; a person checks with the server`,
      }
    }
    await failedCleanly(db, claimedOn, name, got.why)
    return { ok: false, note: `the server did not take the call (${got.why})` }
  }
  // Somebody else's words: never allowed to carry our own fence markers, which would let it close the fence early.
  const text = got.text
    .split(OUTSIDE_MARK)
    .join('[marker removed]')
    .split(FENCE_END)
    .join('[marker removed]')
    .slice(0, CALL_RESULT_MOST_CHARS + 64)
  await finishStep(
    db,
    claimedOn,
    name,
    { fullLength: got.fullLength, isError: got.isError, text, truncated: got.truncated },
    `mcp:${call.offer.server}:${call.offer.tool}`.slice(0, 200),
  )
  return {
    ok: true,
    text,
    isError: got.isError,
    truncated: got.truncated,
    fullLength: got.fullLength,
    existed: false,
  }
}
