/**
 * The duty behind `tasks.sync` (#259, Phase 2, migration 0519; every connected provider since ADR-0103, migration 1191).
 *
 * `npm run verify:vikunja` proves the whole two-way contract against a real
 * server, and proves it as a SCRIPT. CLAUDE.md's long-range rule is that a
 * capability which exists only as a script an agent runs is a capability
 * Grant does not have — so this is the same engine, on a schedule, reading the
 * address and the credential he supplied.
 *
 * ## One duty, every task app the office connected
 *
 * Vikunja (the deployment's board, for the office that sees the deployment) and Microsoft To Do (each office's own
 * consent, 1191) are both kept in step by this one round, one provider after the other. A provider that keeps LISTS has
 * them brought into step first (`syncLists`: every list imported, a list for every live dashboard project), and its
 * tasks are then pushed into, and pulled from, those lists. One provider failing never stops the other: each is
 * recorded, and a round that THREW is re-thrown only after every provider has had its turn.
 *
 * ## Silent unless it has something to say
 *
 * `office.chores` established the default and this follows it: a duty that
 * announces every quarter of an hour is ninety-six messages a day saying two
 * lists still agree. It speaks when something CHANGED, and when a provider
 * is unreachable — because Grant's tasks quietly drifting out of step with a
 * server he thinks is connected is exactly the failure a projection is not
 * allowed to have.
 *
 * ## Not configured is not an error
 *
 * Every provider is optional. With none connected the duty does nothing,
 * says nothing and reports success — which is why the duty ships DISABLED and
 * connecting is what starts it. A handler that raised here would fill
 * the impediment ledger with a decision Grant made on purpose.
 */
import { to } from '../agents/destination.ts'
import { readCredential } from '../credentials/deployment.ts'
import type { SqlExecutor } from '../db/executor.ts'
import type { Handler, HandlerOutput, Job } from '../jobs/worker.ts'
import { outcomeOfError, outcomeOfReport, recordVikunjaHealth } from '../tasks/health.ts'
import { type ListReport, syncLists } from '../tasks/lists.ts'
import { MicrosoftToDoProvider, RefreshingToken } from '../tasks/microsoft.ts'
import {
  keepsLists,
  ProviderAuthError,
  ProviderDownError,
  type TaskProvider,
} from '../tasks/provider.ts'
import { type SyncGate, type SyncReport, syncOnce } from '../tasks/sync.ts'
import { VikunjaProvider } from '../tasks/vikunja.ts'
import { governEffect } from './approval-gate.ts'

interface Settings {
  readonly base_url?: string | null
  readonly project_id?: number | null
  readonly configured?: boolean
}

/** Questions about deletions one round may raise; the rest are asked on the next. */
const MAX_DELETE_QUESTIONS_PER_ROUND = 5

const asJson = (v: unknown): unknown => (typeof v === 'string' ? JSON.parse(v) : v)
const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`

/** What a round says, in the provider's own name. Vikunja's wording is unchanged from 0519. */
export function syncBody(
  r: {
    pushed: number
    pulled: number
    created: number
    deleted: number
    conflicts: number
    failed: number
    held?: number
    down: string | null
    downKind?: 'unreachable' | 'refused' | null
  },
  label = 'Vikunja',
): string {
  if (r.down !== null && r.downKind === 'refused') {
    return label === 'Vikunja'
      ? `Vikunja turned the connection down (${r.down}). Nothing was changed here. Connect it again with a new token in Settings, under Your tasks in another app.`
      : `${label} turned the connection down (${r.down}). Nothing was changed here. Connect it again in Settings, under ${label}.`
  }
  if (r.down !== null) return `${label} could not be reached (${r.down}). Nothing was changed here.`
  const said: string[] = []
  if (r.pushed > 0) said.push(`sent ${String(r.pushed)}`)
  if (r.created > 0) said.push(`took ${String(r.created)} new one${r.created === 1 ? '' : 's'}`)
  if (r.deleted > 0) said.push(`removed ${String(r.deleted)}`)
  if (r.conflicts > 0) {
    said.push(`kept the copy here for ${String(r.conflicts)} that changed in both places`)
  }
  if (r.failed > 0) said.push(`could not send ${String(r.failed)}`)
  if ((r.held ?? 0) > 0) {
    said.push(`${String(r.held)} waiting for your say before anything changes at ${label}`)
  }
  return said.length === 0
    ? `Your tasks and ${label} already agree.`
    : `${label}: ${said.join(', ')}.`
}

/** What the list half of a round says, only when it did something. */
export function listsBody(r: ListReport, label: string): string {
  const said: string[] = []
  if (r.made > 0)
    said.push(`made ${String(r.made)} list${r.made === 1 ? '' : 's'} for your projects`)
  if (r.renamed > 0) said.push(`renamed ${String(r.renamed)} after its project`)
  if (r.failed > 0) said.push(`could not make or rename ${String(r.failed)}`)
  if (r.held > 0)
    said.push(`${String(r.held)} list change${r.held === 1 ? '' : 's'} waiting for your say`)
  return said.length === 0 ? '' : `${label} lists: ${said.join(', ')}.`
}

/** Ways to make each provider, for a suite that must see every call (the real ones are Vikunja and Microsoft Graph). */
export interface TasksSyncDeps {
  readonly provider?: (config: {
    readonly baseUrl: string
    readonly token: string
    readonly projectId: number
  }) => TaskProvider
  readonly microsoft?: (config: {
    readonly clientId: string
    readonly clientSecret: string
    readonly refreshToken: string
    readonly onRotated: (refreshToken: string) => Promise<void>
  }) => TaskProvider
}

interface Round {
  readonly body: string
  readonly announce: boolean
  readonly thrown: unknown
}

export function tasksSyncHandler(db: SqlExecutor, deps: TasksSyncDeps = {}): Handler {
  return {
    kind: 'tasks.sync',
    handle: async (job: Job): Promise<HandlerOutput> => {
      /*
    What one provider's round may do outside the office, asked per effect (final policy closure). The gate is built
    inside this kind's own handler, where the architecture test (every-external-kind-is-gated-or-named) looks for it.

    Create and update are one tool, `task.board.write`, authorised for THIS board by the act of connecting it (a standing
    yes that names the board). Delete is another, level 3, which can never be standing: every delete of a remote task is
    its own exact question, and the yes starts a child of the asking run that finds the approval on its parent. A refusal
    holds the effect and the round goes on. Making or renaming a LIST is a write on the same board, asked the same way.
  */
      const gateFor = (provider: string, label: string, board: string) => {
        let writeOk: boolean | null = null
        let writeSaid = ''
        let asked = 0
        const gate: SyncGate = {
          mayWrite: async () => {
            if (writeOk === null) {
              const d = await governEffect(db, job, {
                tool: 'task.board.write',
                material: { board },
                scope: board,
                destination: to.board(board),
                summary: `Keep your tasks in step with the connected ${label}`,
                agent: 'operations-director',
              })
              writeOk = d.ok
              if (!d.ok) writeSaid = d.said
            }
            return writeOk
          },
          mayDelete: async ({ title, externalId }) => {
            // A round that has already raised its share of questions raises no more (they are asked next time), but an
            // approval already given is still honoured: the check runs either way.
            const d = await governEffect(db, job, {
              tool: 'task.board.delete',
              material: { provider, board, externalId },
              summary: `Delete "${title.slice(0, 80)}" from ${label}? You deleted it here and ${label} still holds it.`,
              detail:
                'Nothing is deleted there without your yes. If you say no, it stays there and is not asked about again for a while.',
              agent: 'operations-director',
              noQuestion: asked >= MAX_DELETE_QUESTIONS_PER_ROUND,
              onYes: { yes: `Yes, delete it in ${label}`, no: 'No, leave it there' },
            })
            if (d.ok) return true
            if (d.blocker !== null && !d.quiet) asked += 1
            return false
          },
        }
        return { gate, refused: () => writeOk === false, said: () => writeSaid }
      }

      /** Lists first (when the provider keeps them), then the tasks. A list outage is the round's outage. */
      const roundFor = async (
        provider: TaskProvider,
        gate: SyncGate,
        office: string,
      ): Promise<{ report: SyncReport; lists: ListReport | null }> => {
        if (!keepsLists(provider))
          return { report: await syncOnce(db, provider, gate, { office }), lists: null }
        let lists: Awaited<ReturnType<typeof syncLists>>
        try {
          lists = await syncLists(db, provider, gate, { office })
        } catch (error) {
          if (!(error instanceof ProviderDownError)) throw error
          // The same report an outage in the task half gives (nothing ran, nothing moved), so Settings and the words agree.
          return {
            report: {
              provider: provider.name,
              pushed: 0,
              deleted: 0,
              pulled: 0,
              created: 0,
              conflicts: 0,
              failed: 0,
              held: 0,
              down: error.detail,
              downKind: error instanceof ProviderAuthError ? 'refused' : 'unreachable',
            },
            lists: null,
          }
        }
        return {
          report: await syncOnce(db, provider, gate, { office, lists: lists.map }),
          lists: lists.report,
        }
      }

      const base = {
        confidence: 'high' as const,
        evidence: 'verified' as const,
        sources: [`job:${job.jobId}`, 'db:tasks'],
        contradictions: null,
        path: 'deterministic_retrieval' as const,
        model: null,
      }
      // The duty runs for one office: the claimed job's. The pull writes into that office and no other.
      const office = String(
        (await db.execute(`select app.job_office('${job.jobId}'::uuid) as o`)).rows[0]?.o ?? '',
      )
      const rounds: Round[] = []

      // --- Vikunja: the deployment's board -------------------------------------------------------------------------
      const settings = (asJson(
        (await db.execute('select app.vikunja_settings() as v')).rows[0]?.v,
      ) ?? {}) as Settings
      /*
        The token is resolved HERE and never travels through `vikunja_settings`, whose answer can end up on a page. One
        value, read once, used once, and not returned in anything this function produces. An office that does not see
        the deployment is refused the token: for it, Vikunja is simply not connected.
      */
      const vikunjaToken =
        settings.configured === true
          ? ((await readCredential(db, 'vikunja.api_token').catch(() => null)) ?? '')
          : ''
      if (vikunjaToken !== '') {
        const board = `vikunja:${String(settings.base_url ?? '')}#${String(settings.project_id ?? 0)}`
        const g = gateFor('vikunja', 'Vikunja', board)
        const config = {
          baseUrl: String(settings.base_url ?? ''),
          token: vikunjaToken,
          projectId: Number(settings.project_id ?? 0),
        }
        const provider =
          deps.provider === undefined ? new VikunjaProvider(config) : deps.provider(config)
        try {
          const { report, lists } = await roundFor(provider, g.gate, office)
          // Settings reads this (0981): an outage must not leave the card green. Recording never fails the round.
          await recordVikunjaHealth(db, office, outcomeOfReport(report))
          rounds.push(said(report, lists, 'Vikunja', g))
        } catch (error) {
          /*
            A round that THROWS (the server answered and refused it: the project is gone) is still a reading Settings
            must show. Recorded, then re-thrown once every provider has had its turn.
          */
          await recordVikunjaHealth(db, office, outcomeOfError(error))
          rounds.push({ body: '', announce: false, thrown: error })
        }
      }

      // --- Microsoft To Do: this office's own consent --------------------------------------------------------------
      const creds = (asJson(
        (await db.execute(`select app.microsoft_todo_credentials(${lit(job.jobId)}::uuid) as v`))
          .rows[0]?.v,
      ) ?? null) as { client_id?: string; client_secret?: string; refresh_token?: string } | null
      if (
        creds !== null &&
        String(creds.client_id ?? '') !== '' &&
        String(creds.client_secret ?? '') !== '' &&
        String(creds.refresh_token ?? '') !== ''
      ) {
        const board = `microsoft:todo#${office}`
        const g = gateFor('microsoft', 'Microsoft To Do', board)
        const config = {
          clientId: String(creds.client_id),
          clientSecret: String(creds.client_secret),
          refreshToken: String(creds.refresh_token),
          // Microsoft rotates refresh tokens: the new one is stored for this office, never logged or returned.
          onRotated: async (next: string): Promise<void> => {
            await db.execute(
              `select app.microsoft_todo_rotated(${lit(job.jobId)}::uuid, ${lit(next)})`,
            )
          },
        }
        const provider =
          deps.microsoft === undefined
            ? new MicrosoftToDoProvider({ tokens: new RefreshingToken(config) })
            : deps.microsoft(config)
        const record = async (ok: boolean, kind: string | null, detail: string | null) =>
          db
            .execute(
              `select app.microsoft_todo_record(${lit(office)}::uuid, ${ok ? 'true' : 'false'}, ${
                kind === null ? 'null' : lit(kind)
              }, ${detail === null ? 'null' : lit(detail)})`,
            )
            .catch(() => undefined)
        try {
          const { report, lists } = await roundFor(provider, g.gate, office)
          const o = outcomeOfReport(report)
          await record(o.ok, o.ok ? null : o.kind, o.ok ? null : o.detail)
          rounds.push(said(report, lists, 'Microsoft To Do', g))
        } catch (error) {
          await record(
            false,
            'failed',
            `Microsoft refused the round: ${String((error as Error)?.message ?? error).slice(0, 140)}`,
          )
          rounds.push({ body: '', announce: false, thrown: error })
        }
      }

      const thrown = rounds.find((r) => r.thrown !== null)
      if (thrown !== undefined) throw thrown.thrown
      if (rounds.length === 0) {
        return { ...base, announce: false, body: 'No task provider is connected.' }
      }
      return {
        ...base,
        /*
          Silent when the two already agree, which is almost every tick. An
          outage speaks, because a projection drifting behind a server Grant
          believes is connected is the one failure it may not have quietly.
        */
        announce: rounds.some((r) => r.announce),
        body: rounds
          .map((r) => r.body)
          .filter((b) => b !== '')
          .join(' '),
      } satisfies HandlerOutput
    },
  }
}

function said(
  report: SyncReport,
  lists: ListReport | null,
  label: string,
  g: { refused: () => boolean; said: () => string },
): Round {
  const moved =
    report.pushed + report.created + report.deleted + report.conflicts + report.failed + report.held
  const listMoved = lists === null ? 0 : lists.made + lists.renamed + lists.failed + lists.held
  const words =
    g.refused() && report.down === null
      ? `${syncBody(report, label)} ${g.said()}`.trim()
      : syncBody(report, label)
  const listWords = lists === null ? '' : listsBody(lists, label)
  return {
    body: [words, listWords].filter((x) => x !== '').join(' '),
    announce: report.down !== null || moved > 0 || listMoved > 0,
    thrown: null,
  }
}
