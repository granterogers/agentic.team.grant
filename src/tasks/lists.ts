/**
 * Keeping a provider's LISTS in step with the office's dashboard projects (ADR-0103, migration 1190).
 *
 * Grant asked for two things and this file is both, for any provider that keeps lists (`ListedTaskProvider`):
 *
 *   - every list the provider holds is IMPORTED, so the to-do view can show them all at a glance, grouped, whether or not
 *     a dashboard project goes with it (`app.task_provider_lists`);
 *   - every LIVE dashboard project has a list of its own there, named after it: made when it has none, renamed when the
 *     project is renamed. An archived project's list is left exactly where it is, and no list is ever deleted at the
 *     provider (the interface has no verb for it).
 *
 * The decisions are the database's (which projects need a list, which lists need a new name, which list a project
 * adopts because it already carries the project's name); this file only carries them out at the provider and records
 * what happened. A re-run asks the same questions and, the lists now existing, gets no work back: that, plus adoption by
 * name, is why a crash between making a list and recording it never makes a second one.
 *
 * Making and renaming a list writes at the provider, so each is asked of the same gate as a task write.
 */
import type { SqlExecutor } from '../db/executor.ts'
import { type ListedTaskProvider, ProviderDownError, type RemoteList } from './provider.ts'
import type { SyncGate } from './sync.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
const asJson = (v: unknown): Record<string, unknown> =>
  (typeof v === 'string' ? JSON.parse(v) : (v ?? {})) as Record<string, unknown>

/** Where each task goes, as the engine needs it: by project, by imported list, the default, and every list to read. */
export interface ListMap {
  /** project_id -> the provider's list id */
  readonly byProject: ReadonlyMap<string, string>
  /** list_link_id (an imported list's row here) -> the provider's list id */
  readonly byLink: ReadonlyMap<string, string>
  /** The provider's default list, where a task with neither goes. */
  readonly defaultList: string | null
  /** Every live list, which is what a pull reads. */
  readonly all: readonly string[]
}

export interface ListReport {
  readonly provider: string
  readonly imported: number
  readonly made: number
  readonly renamed: number
  readonly adopted: number
  readonly gone: number
  readonly held: number
  readonly failed: number
}

interface Row {
  list_link_id: string
  external_list_id: string
  project_id: string | null
  is_default: boolean
}

/** One round of lists. Throws `ProviderDownError` when the provider cannot be reached; the caller ends the round. */
export async function syncLists(
  db: SqlExecutor,
  provider: ListedTaskProvider,
  gate: SyncGate,
  opts: { readonly office: string },
): Promise<{ map: ListMap; report: ListReport }> {
  const name = provider.name
  const remote = await provider.listLists()
  const said = asJson(
    (
      await db.execute(
        `select app.task_provider_lists(${lit(opts.office)}::uuid, ${lit(name)}, ${lit(
          JSON.stringify(remote.map((l) => ({ id: l.id, name: l.name, is_default: l.isDefault }))),
        )}::jsonb) as v`,
      )
    ).rows[0]?.v,
  )
  if (typeof said.error === 'string')
    throw new Error(`the lists could not be recorded: ${said.error}`)
  const rows = (said.lists ?? []) as Row[]
  const byProject = new Map<string, string>()
  const byLink = new Map<string, string>()
  let defaultList: string | null = null
  for (const r of rows) {
    if (r.project_id !== null) byProject.set(r.project_id, r.external_list_id)
    byLink.set(r.list_link_id, r.external_list_id)
    if (r.is_default) defaultList = r.external_list_id
  }
  const all = new Set(rows.map((r) => r.external_list_id))
  let made = 0
  let renamed = 0
  let held = 0
  let failed = 0

  // --- a list for every live project that has none --------------------------------------------------------------------
  for (const need of (said.need ?? []) as { project_id: string; name: string }[]) {
    if (!(await gate.mayWrite('create'))) {
      held += 1
      continue
    }
    let got: RemoteList
    try {
      got = await provider.ensureList(need.name)
    } catch (error) {
      if (error instanceof ProviderDownError) throw error
      failed += 1
      continue
    }
    const rec = asJson(
      (
        await db.execute(
          `select app.task_list_made(${lit(opts.office)}::uuid, ${lit(name)}, ${lit(need.project_id)}::uuid, ${lit(
            got.id,
          )}, ${lit(got.name || need.name)}) as v`,
        )
      ).rows[0]?.v,
    )
    if (rec.ok !== true) {
      failed += 1
      continue
    }
    byProject.set(need.project_id, got.id)
    if (typeof rec.list_link_id === 'string') byLink.set(rec.list_link_id, got.id)
    all.add(got.id)
    made += 1
  }

  // --- a renamed project renames its list -----------------------------------------------------------------------------
  for (const r of (said.rename ?? []) as {
    external_list_id: string
    project_id: string
    name: string
  }[]) {
    if (!(await gate.mayWrite('update'))) {
      held += 1
      continue
    }
    try {
      await provider.renameList(r.external_list_id, r.name)
    } catch (error) {
      if (error instanceof ProviderDownError) throw error
      failed += 1
      continue
    }
    await db.execute(
      `select app.task_list_made(${lit(opts.office)}::uuid, ${lit(name)}, ${lit(r.project_id)}::uuid, ${lit(
        r.external_list_id,
      )}, ${lit(r.name)})`,
    )
    renamed += 1
  }

  return {
    map: { byProject, byLink, defaultList, all: [...all] },
    report: {
      provider: name,
      imported: remote.length,
      made,
      renamed,
      adopted: Number(said.adopted ?? 0),
      gone: Number(said.gone ?? 0),
      held,
      failed,
    },
  }
}

/**
 * Which list a task belongs in, from the office's own mapping (ADR-0103):
 *   its project's list; else, when its project has no list yet, wherever it already is; else its imported list; else the
 *   provider's default. Null when there is no map at all (a provider without lists), which the provider reads as its default.
 */
export const listFor = (
  map: ListMap | undefined,
  t: {
    readonly project_id?: string | null
    readonly list_link_id?: string | null
    readonly external_project_id?: string | null
  },
): string | null => {
  if (map === undefined) return null
  const here = t.external_project_id ?? null
  const live = here !== null && here !== '' && map.all.includes(here) ? here : null
  if (t.project_id !== null && t.project_id !== undefined && t.project_id !== '') {
    return map.byProject.get(t.project_id) ?? live ?? map.defaultList
  }
  if (t.list_link_id !== null && t.list_link_id !== undefined && t.list_link_id !== '') {
    const l = map.byLink.get(t.list_link_id)
    if (l !== undefined) return l
  }
  return map.defaultList ?? live
}
