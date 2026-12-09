/**
 * Attaching a place the office will later WRITE to is an effect, and it goes through the one boundary (#393).
 *
 * An attachment is what authorizes later writes: `office.notion_import` writes only into a project's `home` Notion
 * databases, and the notebook handlers write into the project's notebook. So attaching a notebook or a home database is a
 * decision about where the office may reach from then on, and until #393 three doors made it with no gate beyond the
 * sender being admitted: a pasted link (`office.instruction`), `office.notion_adopt` and the plan's `attach` step.
 *
 * This module is not a second permission system. It only says, once for all three doors:
 *
 *   - WHICH attachments are write-capable, and with which tool (`attachWriteTool`): a NotebookLM notebook in any role
 *     (the notebook handlers fall back to any notebook the project reads), and a Notion database as `home` (the role the
 *     import writes to). A Notion page attached as a `source` is read, never written, and stays as it was;
 *   - WHAT the effect is, so the policy is asked about the same action at every door (`attachEffect`): the tool, the
 *     project, and the material {connector, ref}. A No given at one door is the same action, and so the same No, at the
 *     others.
 *
 * The decision itself is `app.authorize_effect`, through `governEffect` (the pasted link, adopt) or `mayAct` (the plan,
 * which pauses for the answer the way every plan step does). A person's own turn proceeds, as for any write below level 3;
 * a turn nobody asked for asks, and a No stands.
 */
import { type Destination, to } from '../agents/destination.ts'
import { fingerprint } from '../jobs/checkpoint.ts'
import type { EffectAsk, EffectDecision } from './approval-gate.ts'

/** One place a project could be attached to. */
export interface AttachTarget {
  readonly projectId: string
  readonly projectName: string
  readonly connector: string
  readonly ref: string
  readonly role: string
  /** How a person knows it, for the question: "the NotebookLM notebook https://...", "the Notion database “Tasks”". */
  readonly label: string
}

/** The answers the question offers. The first is the yes `app.action_answer` reads; the second is the decline. */
export const ATTACH_YES = 'Yes, attach it'
export const ATTACH_NO = 'No, leave it'

/**
 * The tool an attachment gives the office reach for, or null for one it only reads (#393).
 *
 * Decided by the readers, not by a list of hopes: `notebookFor` (handlers/notebook.ts) writes to a project's `home`
 * notebook and, failing that, to any notebook it reads, so every NotebookLM attachment is a write target; the Notion
 * import reads `role = 'home'` only, so a Notion `source` is read and never written.
 */
export const attachWriteTool = (
  connector: string,
  role: string | null | undefined,
): string | null =>
  connector === 'notebooklm'
    ? 'notebook.write'
    : connector === 'notion' && role === 'home'
      ? 'notion.write'
      : null

/** What identifies the attach: the project is added by the boundary, so the fingerprint is {tool, project, connector, ref}. */
const materialOf = (target: AttachTarget) => ({
  op: 'attach',
  connector: target.connector,
  ref: target.ref.trim(),
})

export const attachScope = (target: AttachTarget): string | undefined =>
  target.connector === 'notion' ? `notion:${target.ref.trim()}` : undefined

/**
 * Where an attach goes (#514, ADR-0093): into the office's own record of the project, and nowhere else. Attaching writes
 * nothing to the notebook or the database; every later write there is asked about with THAT destination, which is
 * inside because a person of this office attached it.
 */
export const attachDestination = (target: AttachTarget): Destination =>
  to.attach(target.connector, target.ref.trim())

/**
 * The effect, as the boundary is asked about it. `governEffect` makes its fingerprint from exactly
 * `{ tool, project, material }`, and `attachAction` below is that same object for a door that asks `mayAct` itself.
 *
 * A Notion database is scoped (`notion:<id>`, 0640): a standing yes he left by connecting that one database covers
 * attaching it again, and no other.
 */
export const attachEffect = (
  target: AttachTarget,
  tool: string,
): Pick<
  EffectAsk,
  'tool' | 'projectId' | 'material' | 'scope' | 'summary' | 'detail' | 'destination'
> => ({
  tool,
  projectId: target.projectId,
  material: materialOf(target),
  scope: attachScope(target),
  destination: attachDestination(target),
  summary: `Attach ${target.label} to “${target.projectName}”?`,
  detail:
    'Attaching it is what lets the office write there later, so I asked first rather than take the link as a ' +
    'yes. Nothing is attached until you answer.',
})

/** The action `governEffect` fingerprints for the same attach (a door that pauses for its answer uses this). */
export const attachAction = (target: AttachTarget, tool: string) => ({
  tool,
  project: target.projectId,
  material: materialOf(target),
})

export const attachFingerprint = async (target: AttachTarget, tool: string): Promise<string> =>
  fingerprint(attachAction(target, tool))

/** A sentence from the policy, without its full stop, so it can sit inside a list of clauses. */
const clause = (s: string): string => s.trim().replace(/[.\s]+$/, '')

/**
 * What the person is told when an attach did not happen, as a clause with no full stop: the door's own reply joins its
 * clauses into one sentence.
 */
export const heldClause = (
  target: AttachTarget,
  d: Extract<EffectDecision, { ok: false }>,
): string => {
  const what = `${target.label} to “${target.projectName}”`
  if (d.blocker !== null && !d.quiet) {
    return `I have not attached ${what} yet: attaching it is what lets me write there later, so I have asked you first`
  }
  if (d.blocker !== null) {
    return `I have not attached ${what} yet: I have already asked you about it`
  }
  return `I did not attach ${what}: ${clause(d.said)}`
}
