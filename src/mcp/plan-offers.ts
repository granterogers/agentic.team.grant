/**
 * The MCP tools a plan may name, as the PLANNER sees them (#519, ADR-0101).
 *
 * Kept apart from the step that calls (`src/agents/plan-mcp.ts`) so `goal.ts`, which builds the catalogue, imports
 * nothing that can perform: the registry says what is allowed, the executors what has code behind it (0298), and the
 * two stay two gates.
 *
 * The planner is told a tool's name, its argument names and their JSON types, in our words. It is never told the
 * server's description of the tool or of an argument: that text is the server's, and a description is the first place a
 * server would put an instruction.
 */
import type { SqlExecutor } from '../db/executor.ts'
import { ARGUMENTS_MOST_BYTES, argumentNames, schemaProblem } from './schema.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`

/** A tool the plan may name, as the catalogue reads it (`app.mcp_plan_offers`, 1187). */
export interface McpPlanOffer {
  readonly capability: string
  readonly level: number
  /** What the tool's NAME suggests it does (0440). The server chose the name, so it is only ever a hint. */
  readonly reach: string
  readonly server: string
  readonly tool: string
  readonly schema: unknown
  readonly readsAs: 'office' | 'outside'
}

/** The callable tools of this job's office, each with a schema the office can check. Never throws. */
export const mcpPlanOffers = async (
  db: SqlExecutor,
  jobId: string,
): Promise<readonly McpPlanOffer[]> => {
  const { rows } = await db
    .execute(`select app.mcp_plan_offers(${lit(jobId)}::uuid) as o`)
    .catch(() => ({ rows: [] as Record<string, unknown>[] }))
  let raw: unknown = (rows[0] as { o?: unknown } | undefined)?.o ?? []
  try {
    if (typeof raw === 'string') raw = JSON.parse(raw) as unknown
  } catch {
    return []
  }
  if (!Array.isArray(raw)) return []
  return raw
    .map((x) => x as Record<string, unknown>)
    .filter(
      (x) =>
        typeof x.capability === 'string' &&
        typeof x.tool === 'string' &&
        Number(x.level) < 3 &&
        // A schema the office cannot check is a call it does not offer to make (schema.ts).
        schemaProblem(x.schema ?? {}) === null,
    )
    .map((x) => ({
      capability: String(x.capability),
      level: Number(x.level),
      reach: typeof x.reach === 'string' ? x.reach : 'unknown',
      server: String(x.server ?? ''),
      tool: String(x.tool),
      schema: x.schema ?? {},
      readsAs: x.reads_as === 'office' ? ('office' as const) : ('outside' as const),
    }))
}

const TYPES = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object'])

/** The sentence the planner reads for one tool, in OUR words: its name, its argument names and their JSON types. */
export const mcpPurpose = (
  offer: Pick<McpPlanOffer, 'tool' | 'schema' | 'readsAs' | 'reach'>,
): string => {
  const props = (
    offer.schema !== null && typeof offer.schema === 'object'
      ? ((offer.schema as { properties?: unknown }).properties ?? {})
      : {}
  ) as Record<string, { type?: unknown } | undefined>
  const args = argumentNames(offer.schema).map((a) => {
    const t = props[a.name]?.type
    const said = [
      typeof t === 'string' && TYPES.has(t) ? t : '',
      a.required ? 'required' : '',
    ].filter((x) => x !== '')
    return said.length === 0 ? a.name : `${a.name} (${said.join(', ')})`
  })
  const tool = /^[A-Za-z0-9_.-]{1,64}$/.test(offer.tool) ? offer.tool : 'a tool'
  return (
    `Calls the tool ${tool} on ${offer.readsAs === 'office' ? 'the office’s own MCP server' : 'an MCP server outside the office'}` +
    ' and reads its answer as data' +
    `${offer.reach === 'read' ? '' : ' (it may change something on that server when it runs)'}; ` +
    `the step carries "arguments": ${args.length === 0 ? 'none ({})' : `{${args.join(', ')}}`}`
  )
}

/** The arguments a step carries, read strictly: an object of named values, or none at all ({}). */
export const stepArguments = (raw: unknown): Readonly<Record<string, unknown>> | null =>
  raw === undefined
    ? {}
    : raw !== null && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null

/** For the validator: an arguments object a step may carry, or a refusal. Shape only; the schema decides later. */
export const argumentsShape = (
  raw: unknown,
):
  | { readonly ok: true; readonly args: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly refused: string } => {
  const args = stepArguments(raw)
  if (args === null)
    return { ok: false, refused: 'its arguments are not an object of named values' }
  let size = 0
  try {
    size = JSON.stringify(args).length
  } catch {
    return { ok: false, refused: 'its arguments are not plain JSON' }
  }
  // Kept far past the bound, so an over-long call is REFUSED with its reason when it is asked, never trimmed.
  if (size > ARGUMENTS_MOST_BYTES * 4) {
    return { ok: false, refused: 'its arguments are far too long to show' }
  }
  return { ok: true, args }
}
