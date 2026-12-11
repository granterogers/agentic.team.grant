/**
 * Vikunja, as one implementation of `TaskProvider` and nothing more (#259).
 *
 * Everything Vikunja-shaped is in this file: its URLs, its auth header, its
 * priority scale, and the two sentinels below that would quietly corrupt data
 * if they were read as ordinary values. `src/tasks/sync.ts` imports none of it.
 *
 * Proved against a REAL Vikunja v2.6.0, not a fake. `npm run verify:vikunja`
 * starts one, registers a user, mints a scoped API token and drives the whole
 * two-way contract through the HTTP API.
 */
import { markerOf, plainText, withMark } from './mark.ts'
import {
  type CanonicalTask,
  type ListedTaskProvider,
  ProviderAuthError,
  ProviderDownError,
  type RemoteList,
  type RemoteTask,
  type UpsertResult,
} from './provider.ts'

/**
 * VIKUNJA'S NULL DATE, and the reason this constant has a name.
 *
 * Vikunja is written in Go, its date fields are `time.Time`, and an unset one
 * marshals as the zero value rather than as JSON null. Reading it as a date
 * files the task on the 1st of January in the year 1 — a value that sorts
 * before everything, renders as "overdue by 2025 years", and looks like a
 * corrupt database rather than a missing due date. Every date crossing this
 * boundary goes through `dueIn`/`dueOut`, which know about it.
 */
const NO_DATE = '0001-01-01T00:00:00Z'

/**
 * The priority scales, which run in OPPOSITE directions.
 *
 * `public.tasks.priority` is an integer where LOWER is more important and 100
 * is ordinary — the live rows are 20 and 100, and `my_task_add` floors at 1.
 * Vikunja's is 0 unset · 1 low · 2 medium · 3 high · 4 urgent · 5 DO NOW, where
 * HIGHER is more important. Mapping one onto the other by arithmetic would
 * invert the meaning of every task on the list, which is the expensive
 * direction: an urgent task rendered as "whenever" is a missed deadline.
 *
 * Stated as a table, in both directions, and asserted as a round trip in
 * `tests/tasks/vikunja-mapping.test.ts`.
 */
const OUT: ReadonlyArray<readonly [canonical: number, vikunja: number]> = [
  [10, 4],
  [20, 3],
  [50, 2],
  [100, 1],
]

/** Canonical priority → Vikunja. Unknown becomes 0, which is "not set". */
export const priorityOut = (p: number | null): number => {
  if (p === null) return 0
  let best = OUT[0] as readonly [number, number]
  for (const row of OUT) {
    if (Math.abs(row[0] - p) < Math.abs(best[0] - p)) best = row
  }
  return best[1]
}

/**
 * Vikunja priority → canonical, and 0 means DO NOT TOUCH IT.
 *
 * Vikunja's 0 is "nobody said", not "lowest". Mapping it to 100 would silently
 * demote every task Grant marked urgent here the first time the provider
 * reported one back without a priority — the sentinel trap again, one column
 * along. Null means the puller leaves the canonical value alone, and
 * `app.task_pulled` is written to do exactly that.
 */
export const priorityIn = (v: number | null): number | null => {
  if (v === null || v === 0) return null
  let best = OUT[0] as readonly [number, number]
  for (const row of OUT) {
    if (Math.abs(row[1] - v) < Math.abs(best[1] - v)) best = row
  }
  return best[0]
}

/**
 * A DATE here, an INSTANT there — the mismatch policy, written down.
 *
 * `public.tasks.due_on` is a `date`: "the 25th", with no time and no zone.
 * Vikunja's `due_date` is an instant. There is no lossless mapping, so the
 * policy is stated rather than discovered: the office writes MIDNIGHT UTC, and
 * reads back the DATE PART of whatever comes in, in UTC.
 *
 * The consequence is deliberate and small: if Grant sets a due time inside
 * Vikunja, the office keeps the day and drops the time. Losing a time the
 * office has nowhere to put is better than inventing a `due_on` a day either
 * side of it, which is what a local-zone conversion would do for half the year.
 */
export const dueOut = (dueOn: string | null): string =>
  dueOn === null || dueOn === '' ? NO_DATE : `${dueOn}T00:00:00Z`

export const dueIn = (iso: string | null | undefined): string | null => {
  const t = String(iso ?? '')
  if (t === '' || t === NO_DATE || t.startsWith('0001-01-01')) return null
  const at = new Date(t)
  if (Number.isNaN(at.getTime())) return null
  return at.toISOString().slice(0, 10)
}

interface VikunjaTask {
  readonly id?: number
  readonly title?: string
  readonly description?: string
  readonly done?: boolean
  readonly due_date?: string
  readonly priority?: number
  readonly project_id?: number
  readonly updated?: string
}

/*
  The office's mark and the plain-text reader are provider-neutral and live in `./mark.ts` (ADR-0103); they are
  re-exported here so every caller and suite reads them where it always did.
*/
export { markerOf, plainText, withMark } from './mark.ts'

/** The shape of one Vikunja task, as this office reads it. */
export const readTask = (t: VikunjaTask): RemoteTask => ({
  externalId: String(t.id ?? ''),
  externalRevision: String(t.updated ?? ''),
  title: String(t.title ?? ''),
  /*
    Vikunja's description is HTML from its own editor. A task detail here is
    plain text, so the tags come off rather than being stored and rendered as
    literal angle brackets on Grant's phone.
  */
  detail: plainText(t.description),
  done: t.done === true,
  priority: priorityIn(typeof t.priority === 'number' ? t.priority : null),
  dueOn: dueIn(t.due_date),
  externalProjectId: String(t.project_id ?? ''),
  canonicalId: markerOf(t.description),
})

export interface VikunjaOptions {
  /** The server's base URL, with or without a trailing slash. */
  readonly baseUrl: string
  /** A scoped API token. NEVER logged, never returned in an error. */
  readonly token: string
  /**
   * The Vikunja project the office was connected to: its DEFAULT list (ADR-0103). A task with no dashboard project and no
   * list of its own goes here, as every task did before lists.
   */
  readonly projectId: number
  /** Injectable for the suite; the real one is `globalThis.fetch`. */
  readonly fetch?: typeof fetch
  /** How long one request may take before it counts as an outage. A server that accepts and never answers is down. */
  readonly timeoutMs?: number
}

const PER_PAGE = 50
const MAX_PAGES = 100

interface VikunjaProject {
  readonly id?: number
  readonly title?: string
  readonly is_archived?: boolean
  readonly [k: string]: unknown
}

export class VikunjaProvider implements ListedTaskProvider {
  readonly name = 'vikunja'
  private readonly api: string
  private readonly token: string
  private readonly projectId: number
  private readonly http: typeof fetch
  private readonly timeoutMs: number

  constructor(opts: VikunjaOptions) {
    this.api = `${opts.baseUrl.replace(/\/+$/, '')}/api/v1`
    this.token = opts.token
    this.projectId = opts.projectId
    this.http = opts.fetch ?? globalThis.fetch
    this.timeoutMs = opts.timeoutMs ?? 20_000
  }

  /*
    ONE place that talks to the network, so one place can be sure the token
    never reaches a message. `fetch` puts the whole request in the message of a
    network error, and CLAUDE.md records a Google refresh token reaching
    `connection_health.detail` exactly that way — so the thrown text is built
    here from the status and a trimmed body, never from the caught error.
  */
  private async call(method: string, path: string, body?: unknown): Promise<unknown> {
    return (await this.callRaw(method, path, body)).json
  }

  private async callRaw(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ json: unknown; pages: number | null }> {
    let res: Response
    try {
      res = await this.http(`${this.api}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        // Without this a server that accepts the connection and never answers holds the duty for ever.
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (error) {
      throw new ProviderDownError(
        'vikunja',
        (error as Error).name || 'the request did not complete',
      )
    }
    if (!res.ok) {
      const said = (await res.text().catch(() => '')).slice(0, 200)
      /*
        5xx and 429 are the SERVER having a bad time; 4xx is this office asking
        for something wrong. Only the first kind is an outage, and only an
        outage may leave the canonical side untouched and try again later — a
        400 retried for ever is a task that never syncs and never says why.
      */
      if (res.status === 401 || res.status === 403)
        throw new ProviderAuthError('vikunja', res.status)
      if (res.status >= 500 || res.status === 429) {
        throw new ProviderDownError('vikunja', `http ${String(res.status)}`)
      }
      throw new Error(`vikunja refused: http ${String(res.status)} ${said.replace(this.token, '')}`)
    }
    const total = Number(res.headers.get('x-pagination-total-pages'))
    const pages = Number.isInteger(total) && total > 0 ? total : null
    if (res.status === 204) return { json: null, pages }
    return { json: await res.json().catch(() => null), pages }
  }

  async reachable(): Promise<boolean> {
    try {
      await this.call('GET', '/info')
      return true
    } catch {
      return false
    }
  }

  async upsert(task: CanonicalTask): Promise<UpsertResult> {
    /*
      The list it belongs in (ADR-0103), as a Vikunja project id. Sent on an update too, because in Vikunja moving a task
      between projects IS an update of its project_id: a task Grant moved to another dashboard project moves here.
    */
    const into = Number(task.listId ?? '')
    const projectId = Number.isInteger(into) && into > 0 ? into : this.projectId
    const body = {
      title: task.title.slice(0, 250),
      description: withMark(task.detail, task.id),
      done: task.done,
      due_date: dueOut(task.dueOn),
      priority: priorityOut(task.priority),
      project_id: projectId,
    }
    /*
      The external id decides create-or-update, and it comes from
      `task_links` rather than from a title match. A provider integration that
      matches on title duplicates every task Grant renames and merges every two
      he names the same — #259 asks for duplicate prevention and this is where
      it lives.
    */
    /*
      A create looks for the office's own mark first. Found, the earlier create did happen and only its record was
      lost, so this adopts it (an update) rather than making a second. The look is one listing per provider instance,
      and only when a create is actually about to happen; a listing that fails is an outage and ends the round, which
      is the safe direction.
    */
    const creating = task.externalId === null || task.externalId === ''
    const adopted = creating ? await this.alreadyMine(task.id, String(projectId)) : null
    const target = creating ? adopted : task.externalId
    const got =
      target === null || target === ''
        ? await this.call('PUT', `/projects/${String(projectId)}/tasks`, body)
        : await this.call('POST', `/tasks/${target}`, body)
    const t = (got ?? {}) as VikunjaTask
    return {
      externalId: String(t.id ?? task.externalId ?? ''),
      externalRevision: String(t.updated ?? ''),
      externalProjectId: String(t.project_id ?? projectId),
    }
  }

  /*
    THE LISTS (ADR-0103). In Vikunja a list is a project. Every project the token can see is a list, bar the pseudo
    projects with negative ids (Favorites, saved filters), which hold no tasks of their own, and archived ones, which
    Vikunja itself hides. The project the office was connected to is the default.

    A token minted before lists, with no permission to list projects, still works: it is answered with the one project
    it was connected to, exactly as before, rather than with an outage that would stop the tasks syncing too.
  */
  async listLists(): Promise<RemoteList[]> {
    const out: RemoteList[] = []
    try {
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const { json: got, pages } = await this.callRaw(
          'GET',
          `/projects?per_page=${String(PER_PAGE)}&page=${String(page)}`,
        )
        if (!Array.isArray(got) || got.length === 0) break
        for (const p of got as VikunjaProject[]) {
          const id = Number(p.id ?? 0)
          if (!Number.isInteger(id) || id <= 0 || p.is_archived === true) continue
          out.push({
            id: String(id),
            name: String(p.title ?? ''),
            isDefault: id === this.projectId,
          })
        }
        if (pages !== null ? page >= pages : got.length < PER_PAGE) break
      }
    } catch (error) {
      if (!(error instanceof ProviderAuthError)) throw error
      return [{ id: String(this.projectId), name: '', isDefault: true }]
    }
    if (!out.some((l) => l.isDefault))
      out.push({ id: String(this.projectId), name: '', isDefault: true })
    return out
  }

  async ensureList(name: string): Promise<RemoteList> {
    const want = name.trim().slice(0, 250)
    const had = (await this.listLists()).find((l) => l.name === want)
    if (had !== undefined) return had
    const made = (await this.call('PUT', '/projects', { title: want })) as VikunjaProject | null
    const id = Number(made?.id ?? 0)
    if (!Number.isInteger(id) || id <= 0) throw new Error('vikunja made no project for that list')
    return { id: String(id), name: String(made?.title ?? want), isDefault: false }
  }

  /*
    Vikunja's update binds the WHOLE project: a field left out is written as its zero value, so a rename that sent only
    the title would wipe the description and colour Grant gave it. Read it, change the title, write it back.
  */
  async renameList(id: string, name: string): Promise<void> {
    const had = (await this.call('GET', `/projects/${id}`)) as VikunjaProject | null
    if (had === null || typeof had !== 'object')
      throw new Error('vikunja refused: http 404 no project')
    await this.call('POST', `/projects/${id}`, { ...had, title: name.trim().slice(0, 250) })
  }

  // The office's own marks, per project read (one listing per project per provider instance, and only on a create).
  private readonly mine = new Map<string, Map<string, string>>()
  private async alreadyMine(id: string, project: string): Promise<string | null> {
    let held = this.mine.get(project)
    if (held === undefined) {
      held = new Map()
      for (const r of await this.listOne(project)) {
        if (r.canonicalId !== null && r.canonicalId !== undefined)
          held.set(r.canonicalId, r.externalId)
      }
      this.mine.set(project, held)
    }
    return held.get(id.toLowerCase()) ?? null
  }

  async remove(externalId: string): Promise<void> {
    try {
      await this.call('DELETE', `/tasks/${externalId}`)
    } catch (error) {
      /*
        Already gone is the outcome we wanted. Only a 404 — never an outage,
        which must be retried rather than treated as a completed deletion.
      */
      if (error instanceof ProviderDownError) throw error
      if (!/http 404/.test((error as Error).message)) throw error
    }
  }

  async list(lists?: readonly string[]): Promise<RemoteTask[]> {
    /*
      Per PROJECT, not `/tasks/all`, which answers http 400 to an API token —
      established by asking the real server rather than by reading the docs.
      It is also the right question: the office reads the projects it was told
      to keep in step (its default, or the lists the engine imported, ADR-0103)
      and nothing else of somebody's account.
    */
    const ids =
      lists === undefined || lists.length === 0
        ? [String(this.projectId)]
        : [...new Set(lists)].filter((x) => /^\d+$/.test(x))
    const out: RemoteTask[] = []
    for (const id of ids) out.push(...(await this.listOne(id)))
    return out
  }

  private async listOne(project: string): Promise<RemoteTask[]> {
    const out: RemoteTask[] = []
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const { json: got, pages } = await this.callRaw(
        'GET',
        `/projects/${project}/tasks?per_page=${String(PER_PAGE)}&page=${String(page)}`,
      )
      /*
        The end is an EMPTY page (or the server's own page count), never a short one: `service.maxitemsperpage` can cap
        the page below what was asked for, and "fewer than 50 means last" then stopped after the first page and called
        the rest of the board nonexistent - which the pull never imports and the adoption check never finds.
      */
      if (!Array.isArray(got) || got.length === 0) return out
      for (const t of got as VikunjaTask[]) out.push(readTask(t))
      // The server's own page count is authoritative. Without it (a proxy that drops headers) a short page is the best
      // available sign of the end - the old rule, kept only as the fallback.
      if (pages !== null ? page >= pages : got.length < PER_PAGE) return out
    }
    // A cut-off list presented as the whole list is the one thing a listing may not do.
    throw new Error(
      `vikunja holds more than ${String(MAX_PAGES * PER_PAGE)} tasks in this project; refusing to read part of it`,
    )
  }
}
