/**
 * What a task provider is, and deliberately nothing about any one of them.
 *
 * #259's Phase 1 built the seam in the database — `task_links`,
 * `task_tombstones`, `tasks.revision`, a push watermark — and Phase 2 needs the
 * other half of the same idea in the code: ONE interface the sync engine talks
 * to, so `src/tasks/sync.ts` can be read without knowing whether the thing on
 * the other side is Vikunja, Todoist or a spreadsheet.
 *
 * The brief's test of this is exact: *"if the real Vikunja integration exposes
 * a weakness in the supposedly provider-neutral architecture, fix the
 * underlying abstraction rather than adding brittle Vikunja-specific
 * exceptions."* Two weaknesses turned up and both are fixed here rather than
 * there:
 *
 *   - there was no inbound door at all (migration 0518, `app.task_pulled`);
 *   - a provider's own revision is a STRING for some providers and a number
 *     for others, so `externalRevision` is text and nothing compares it with
 *     `<`. What decides staleness is the canonical `revision`, which the
 *     office owns.
 *
 * ## Supabase is canonical, and this file is where that is enforced in types
 *
 * A provider may report what it holds. It may never be the thing consulted to
 * answer "what is on Grant's list" — that is `app.my_tasks`, always. Nothing
 * in this interface returns a canonical id, because a provider does not have
 * one: the mapping lives in `public.task_links` and only the engine reads it.
 */

/** A task as the office holds it, flattened for a provider to write. */
export interface CanonicalTask {
  /** The canonical uuid. Stable for the life of the task (#259). */
  readonly id: string
  /** Moves on every material change. The staleness clock for the whole seam. */
  readonly revision: number
  readonly title: string
  readonly detail: string
  readonly done: boolean
  /** 10 urgent · 20 important · 50 normal · 100 whenever. LOWER is hotter. */
  readonly priority: number | null
  /** A DATE, not an instant. The provider decides what time of day means. */
  readonly dueOn: string | null
  /** Where this task already lives at the provider, when it has been there. */
  readonly externalId: string | null
  readonly externalProjectId: string | null
  /**
   * The provider LIST this task should be in (ADR-0103), decided by the engine from the office's own mapping: the
   * list of the task's dashboard project, else the list it already lives in, else the provider's default. Null or
   * absent means "the provider's default list", which is what a provider without lists has always done.
   */
  readonly listId?: string | null
}

/** A task as a provider reports it. */
export interface RemoteTask {
  readonly externalId: string
  /**
   * The provider's own idea of "when this last changed", as TEXT.
   *
   * Never compared with `<` or parsed. Providers disagree about whether this
   * is a timestamp, an etag or a counter, and a seam that assumed one of those
   * would be the Vikunja-specific exception this interface exists to avoid.
   * It is carried so a human diagnosing a disagreement can see both sides.
   */
  readonly externalRevision: string
  readonly title: string
  readonly detail: string
  readonly done: boolean
  readonly priority: number | null
  /**
   * For a provider whose scale is coarser than the office's (To Do has three steps): the range of canonical priorities
   * the reported value stands for. A canonical value already inside it is kept (ADR-0103, migration 1190).
   */
  readonly priorityWithin?: readonly [number, number] | null
  readonly dueOn: string | null
  readonly externalProjectId: string
  /** The office's own mark on this task, when the provider carries one (the canonical id it was created from). */
  readonly canonicalId?: string | null
}

export interface UpsertResult {
  readonly externalId: string
  readonly externalRevision: string
  readonly externalProjectId: string
}

/**
 * The provider itself.
 *
 * Four verbs. Anything a provider can do beyond these is not part of keeping
 * two lists in step, and putting it here would invite the engine to use it.
 * Lists are the one addition (ADR-0103), and they are a separate interface,
 * `ListedTaskProvider`, so a provider without them is still a whole provider.
 */
export interface TaskProvider {
  /** The name stored in `task_links.provider`. Lower case, stable for ever. */
  readonly name: string
  /** Create or update. Idempotent on `externalId` when one is supplied. */
  upsert(task: CanonicalTask): Promise<UpsertResult>
  /**
   * Remove. Removing something already gone is a success, not an error. `listId` is where the task was last seen,
   * for a provider whose addresses need it (Microsoft Graph's do); a provider that does not need it ignores it.
   */
  remove(externalId: string, listId?: string | null): Promise<void>
  /**
   * Everything the provider holds for this office. With `lists`, the tasks of exactly those lists (ADR-0103: tasks
   * are pulled per list); without, whatever the provider has always meant by "this office's tasks".
   */
  list(lists?: readonly string[]): Promise<RemoteTask[]>
  /** Is it there at all? Used to tell an outage from a disagreement. */
  reachable(): Promise<boolean>
}

/**
 * One list at a provider (ADR-0103). Microsoft To Do calls it a list and Grant calls it a category; Vikunja calls it a
 * project. Whatever the word there, here it is a named place tasks live in, and nothing more.
 */
export interface RemoteList {
  readonly id: string
  readonly name: string
  /** The provider's own default list: where a task with no project and no list of its own goes. */
  readonly isDefault: boolean
}

/**
 * A provider that keeps LISTS as well as tasks (ADR-0103). The list engine (`src/tasks/lists.ts`) imports every list it
 * reports and gives each live dashboard project a list of its own. A provider that has no lists simply does not
 * implement this, and its tasks go where they always went.
 *
 * There is deliberately no `deleteList`: the office never deletes a list at a provider (an archived project's list is
 * left where it is, a disconnect leaves them all).
 */
export interface ListedTaskProvider extends TaskProvider {
  /** Every list the account holds that tasks can be kept in. */
  listLists(): Promise<RemoteList[]>
  /** The list with exactly this name, made when there is none. Idempotent: two calls never make two lists. */
  ensureList(name: string): Promise<RemoteList>
  /** Rename a list. A list that is gone is an error the caller handles (it re-imports). */
  renameList(id: string, name: string): Promise<void>
}

/** Whether a provider keeps lists. A shape test, so a provider gains lists by implementing them and nothing else. */
export const keepsLists = (p: TaskProvider): p is ListedTaskProvider =>
  typeof (p as Partial<ListedTaskProvider>).listLists === 'function' &&
  typeof (p as Partial<ListedTaskProvider>).ensureList === 'function' &&
  typeof (p as Partial<ListedTaskProvider>).renameList === 'function'

/** A provider that could not be reached. Never a reason to touch native data. */
export class ProviderDownError extends Error {
  constructor(
    readonly provider: string,
    readonly detail: string,
  ) {
    super(`${provider} could not be reached: ${detail}`)
    this.name = 'ProviderDownError'
  }
}

/**
 * The provider answered, and refused the credential (401/403).
 *
 * An outage in effect - every call will be refused the same way until a person reconnects - so it ends the round and
 * touches nothing, like `ProviderDownError`, which it extends so no caller has to learn a second class. It is its own
 * class so the sentence Grant reads can say the true thing: "could not be reached" about a server that answered is the
 * wrong cause, and the fix (a new token) is a different fix.
 */
export class ProviderAuthError extends ProviderDownError {
  constructor(
    provider: string,
    readonly status: number,
  ) {
    super(provider, `the token was refused (http ${String(status)})`)
    this.name = 'ProviderAuthError'
  }
}
