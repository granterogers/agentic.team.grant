/**
 * WHO AN EFFECT REACHES, FROM WHERE IT GOES (#514, ADR-0093).
 *
 * `app.authorize_effect` holds one floor that no dial lifts: an effect whose audience is `outside` never proceeds on its
 * own. Until #514 that audience was only ever DECLARED, by the planner (a model) or by the handler that called the
 * boundary, so a delivery that reached somebody outside the office but was labelled `office` (or nothing) was protected
 * only by its capability's level.
 *
 * Now, for a capability that delivers somewhere, the audience is also DERIVED from the destination the effect names,
 * and the boundary is given the larger of the two (`reachOf`): a declaration can add a question, never remove one.
 *
 * What lives where, and why:
 *   - this file names the TOOLS: which capabilities deliver, and which kind of destination each may name. It is beside
 *     the capability registry, not in the boundary, so `app.authorize_effect` still names no tool (authority proof §11);
 *   - `app.destination_audience(office, destination)` (migration 1167) answers inside or outside from the office's own
 *     records. It names destination KINDS, never a tool, and is consulted by the caller (`mayAct`), not by the boundary.
 *
 * The rule, in one line: a destination is inside only when the office's own records prove it is; anything unknown,
 * unresolvable, of the wrong kind for the tool, or not named at all, is outside.
 */

/** The audience the boundary reads. Ranked: null < office < grant < outside. */
export type Audience = 'office' | 'grant' | 'outside'

/**
 * Where a delivery goes, as the code that performs it names it (never as a model describes it).
 *
 * Each kind is answered by `app.destination_audience` from the office's own records:
 *   - `email`: every address is the office's own (its person's sign-in, or an account the office connected);
 *     an empty list proves nothing and is outside;
 *   - `calendar`: the office's own calendar, and every attendee (the list must be given, empty is fine) is the office's;
 *   - `slack`: a channel in the office's own workspace whose members (given by the caller, read from Slack) are all the
 *     office's own Slack identities or its own bot;
 *   - `notebook` / `notion`: one attached, enabled, to a project of this office (a person's act of connecting it);
 *   - `task_board`: the board the deployment is connected to, for the operator's office that connected it;
 *   - `attach`: attaching a link writes the office's own record and reaches nobody; every later write to what was
 *     attached is asked about as a `notebook` or `notion` destination.
 */
export type Destination =
  | { readonly kind: 'email'; readonly addresses: readonly string[] }
  | { readonly kind: 'calendar'; readonly calendar: string; readonly attendees: readonly string[] }
  | { readonly kind: 'slack'; readonly channel: string; readonly members?: readonly string[] }
  | { readonly kind: 'notebook'; readonly notebook: string }
  | { readonly kind: 'notion'; readonly database: string }
  | { readonly kind: 'task_board'; readonly board: string }
  | { readonly kind: 'attach'; readonly connector: string; readonly ref: string }
  /**
   * A tool of an MCP server the office registered (#519, ADR-0101), named by its capability: inside only when that
   * server is the deployment's own MCP endpoint and the office's credential for it is its own client's (1186).
   */
  | { readonly kind: 'mcp'; readonly capability: string }

type Kind = Destination['kind']

/**
 * The destinations, built. Handlers name where they write through these rather than writing the object out, so the
 * shape lives in one place (and a handler file holds no `kind:` literal of its own, which is how the architecture test
 * finds where one job kind's handler ends and the next begins).
 */
export const to = {
  email: (addresses: readonly string[]): Destination => ({ kind: 'email', addresses }),
  /** A calendar, and everybody the event invites. Every writer today invites nobody, so `attendees` defaults to none. */
  calendar: (calendar: string, attendees: readonly string[] = []): Destination => ({
    kind: 'calendar',
    calendar,
    attendees,
  }),
  slack: (channel: string, members?: readonly string[]): Destination =>
    members === undefined ? { kind: 'slack', channel } : { kind: 'slack', channel, members },
  notebook: (notebook: string): Destination => ({ kind: 'notebook', notebook }),
  notion: (database: string): Destination => ({ kind: 'notion', database }),
  board: (board: string): Destination => ({ kind: 'task_board', board }),
  attach: (connector: string, ref: string): Destination => ({ kind: 'attach', connector, ref }),
  mcp: (capability: string): Destination => ({ kind: 'mcp', capability }),
} as const

/**
 * The capabilities that deliver somewhere, and the destination kinds each may name.
 *
 * `gmail.*` is a prefix (`deliversTo`): any Gmail capability added later is covered without an edit here, and the reads
 * among them are unaffected because the floor starts at level 1, where something is written.
 */
const DELIVERS: ReadonlyMap<string, readonly Kind[]> = new Map<string, readonly Kind[]>([
  ['slack.post', ['slack']],
  ['calendar.write', ['calendar']],
  ['notebook.write', ['notebook', 'attach']],
  ['notion.write', ['notion', 'attach']],
  ['task.board.write', ['task_board']],
])
const GMAIL: readonly Kind[] = ['email']

/** The destination kinds a capability may name, or null when it delivers nowhere (its declared audience stands). */
export const deliversTo = (tool: string): readonly Kind[] | null =>
  DELIVERS.get(tool) ?? (tool.startsWith('gmail.') ? GMAIL : null)

/** Does this capability deliver somewhere, so that its audience is derived from the destination? */
export const delivers = (tool: string): boolean => deliversTo(tool) !== null

/**
 * The destination to ask the database about, or null when the answer is already `outside` without asking: none was
 * named, or it is of a kind this capability does not deliver to (a notebook named for a Slack post proves nothing about
 * where the post goes).
 */
export const destinationToAsk = (
  tool: string,
  destination: Destination | null | undefined,
): Destination | null => {
  /*
    An MCP tool's capability is not a fixed name this file could list (each is one office's row for one server's tool),
    so the destination names it, and it counts only for that same capability: an MCP destination named for any other
    tool proves nothing, and the answer is outside without asking.
  */
  if (destination?.kind === 'mcp') return destination.capability === tool ? destination : null
  const kinds = deliversTo(tool)
  if (kinds === null || destination === null || destination === undefined) return null
  return kinds.includes(destination.kind) ? destination : null
}

const RANK: Readonly<Record<Audience, number>> = { office: 1, grant: 2, outside: 3 }

/**
 * The audience the boundary is given: the larger of what was declared and what the destination proves.
 *
 * `derived` is null for a capability that delivers nowhere, and then the declaration stands exactly as before. A derived
 * `office` never lowers a declared `grant` or `outside`; a derived `outside` raises anything.
 */
export const reachOf = (
  declared: Audience | null | undefined,
  derived: Audience | null | undefined,
): Audience | null => {
  const d = declared ?? null
  const r = derived ?? null
  if (d === null) return r
  if (r === null) return d
  return RANK[r] > RANK[d] ? r : d
}

/** What the database answered, read strictly: anything but a plain `office` is `outside`. */
export const readDerived = (answer: unknown): Audience =>
  answer === 'office' ? 'office' : 'outside'
