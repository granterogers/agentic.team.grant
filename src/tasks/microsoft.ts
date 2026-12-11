/**
 * Microsoft To Do, as a second implementation of the task seam and nothing more (ADR-0103).
 *
 * Grant, 11 December 2026: *"I want the application to integrate with Microsoft To Do ... the various categories in To Do
 * are imported, so that you can see them all at a glance ... and also each project in the agentic team should have its
 * own category in the Microsoft To Do as well."* His "categories" are To Do's LISTS (Graph `todoTaskList`). This file
 * implements `ListedTaskProvider` over Microsoft Graph v1.0 and holds everything Graph-shaped: its URLs, the token
 * endpoint, its three-step importance scale, its due-date shape, paging, throttling and a refresh on a 401. The engine
 * (`src/tasks/sync.ts`) and the list engine (`src/tasks/lists.ts`) import none of it.
 *
 * ## What is NOT proved here
 *
 * Every shape below is written from Graph's v1.0 reference and driven against a fake (`tests/tasks/fake-graph.ts`). No
 * real Microsoft account has answered it yet: that is the first live run after Grant connects (docs/ops/microsoft-todo-setup.md).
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

export const GRAPH = 'https://graph.microsoft.com/v1.0'
export const TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token'
/** The delegated permissions the office asks for, and refreshes with. Nothing beyond tasks and who the account is. */
export const SCOPES = 'offline_access Tasks.ReadWrite User.Read'

/**
 * IMPORTANCE, three steps against the office's scale (lower is hotter: 10 urgent, 20 important, 50 normal, 100 whenever).
 *
 * Three cannot hold four without losing one, so a pulled value is a BAND as well as a number: `high` stands for anything
 * from 1 to 20. The office keeps a canonical priority already inside the band (migration 1190 teaches `app.task_pulled`
 * `priority_within`), so an urgent task pushed as `high` is not demoted to important when it comes back, and a task Grant
 * stars in To Do becomes important here.
 */
export const importanceOut = (p: number | null): 'high' | 'normal' | 'low' => {
  if (p === null) return 'normal'
  if (p <= 20) return 'high'
  if (p <= 50) return 'normal'
  return 'low'
}
export const importanceIn = (
  v: string | null | undefined,
): { priority: number; within: readonly [number, number] } | null => {
  if (v === 'high') return { priority: 20, within: [1, 20] }
  if (v === 'normal') return { priority: 50, within: [21, 50] }
  if (v === 'low') return { priority: 100, within: [51, 100000] }
  return null
}

/**
 * A DATE here, a date-time with a zone there. To Do keeps a due DATE but Graph carries it as `{dateTime, timeZone}`, and
 * the To Do apps write the person's local midnight expressed in UTC (for Grant on the US west coast, 08:00 UTC). So:
 *   out: NOON UTC on the day, which is the same calendar day in every zone from UTC-11 to UTC+11;
 *   in:  the nearest UTC midnight to the instant, which turns any zone's local midnight back into its own day.
 * Stated rather than discovered, like Vikunja's: a due TIME set in To Do is dropped, the day is kept.
 */
export const dueOutMs = (dueOn: string | null): { dateTime: string; timeZone: string } | null =>
  dueOn === null || dueOn === '' ? null : { dateTime: `${dueOn}T12:00:00.0000000`, timeZone: 'UTC' }

export const dueInMs = (
  d: { dateTime?: string; timeZone?: string } | null | undefined,
): string | null => {
  const raw = String(d?.dateTime ?? '')
  if (raw === '') return null
  const zone = String(d?.timeZone ?? 'UTC')
  // Graph's dateTime has no offset of its own; it is in `timeZone`. Only UTC is read as an instant; any other zone's
  // wall-clock date is taken as written, which is the day the person chose.
  const at = new Date(/[zZ]|[+-]\d\d:\d\d$/.test(raw) ? raw : `${raw.slice(0, 23)}Z`)
  if (Number.isNaN(at.getTime())) return null
  if (zone !== 'UTC' && zone !== 'Etc/UTC') return raw.slice(0, 10)
  return new Date(at.getTime() + 12 * 3_600_000 - 1).toISOString().slice(0, 10)
}

interface GraphTask {
  readonly id?: string
  readonly title?: string
  readonly status?: string
  readonly importance?: string
  readonly body?: { readonly content?: string; readonly contentType?: string }
  readonly dueDateTime?: { readonly dateTime?: string; readonly timeZone?: string } | null
  readonly completedDateTime?: { readonly dateTime?: string; readonly timeZone?: string } | null
  readonly lastModifiedDateTime?: string
  readonly '@odata.etag'?: string
}

interface GraphList {
  readonly id?: string
  readonly displayName?: string
  readonly wellknownListName?: string
}

/** One To Do task as the office reads it. */
export const readGraphTask = (t: GraphTask, listId: string): RemoteTask => {
  const imp = importanceIn(t.importance)
  const note = String(t.body?.content ?? '')
  return {
    externalId: String(t.id ?? ''),
    externalRevision: String(t['@odata.etag'] ?? t.lastModifiedDateTime ?? ''),
    title: String(t.title ?? ''),
    detail: plainText(note),
    done: t.status === 'completed',
    priority: imp?.priority ?? null,
    priorityWithin: imp?.within ?? null,
    dueOn: dueInMs(t.dueDateTime),
    externalProjectId: listId,
    canonicalId: markerOf(note),
  }
}

/** What the office writes for one task. */
export const graphBody = (task: CanonicalTask): Record<string, unknown> => ({
  title: task.title.slice(0, 255),
  body: { content: withMark(task.detail, task.id), contentType: 'text' },
  importance: importanceOut(task.priority),
  status: task.done ? 'completed' : 'notStarted',
  dueDateTime: dueOutMs(task.dueOn),
})

/** Where an access token comes from. The real one refreshes against Microsoft; a suite hands in its own. */
export interface AccessTokens {
  /** A token to call Graph with. `fresh` asks for a new one: the last was refused. */
  token(fresh?: boolean): Promise<string>
}

export interface RefreshingTokenOptions {
  readonly clientId: string
  readonly clientSecret: string
  readonly refreshToken: string
  /**
   * Microsoft ROTATES refresh tokens: an answer can carry a new one, and the old one stops working some time after. The
   * new one is handed here to be stored (the handler stores it through `app.microsoft_todo_rotated`), never logged.
   */
  readonly onRotated?: (refreshToken: string) => Promise<void>
  readonly fetch?: typeof fetch
  readonly tokenUrl?: string
  readonly timeoutMs?: number
}

/**
 * Access tokens from the office's refresh token. ONE place holds the secrets and one place builds an error from a
 * refusal, from the status and Microsoft's error CODE only: never the body, which can echo what was sent.
 */
export class RefreshingToken implements AccessTokens {
  private held: { value: string; until: number } | null = null
  private refresh: string
  private readonly http: typeof fetch

  constructor(private readonly opts: RefreshingTokenOptions) {
    this.refresh = opts.refreshToken
    this.http = opts.fetch ?? globalThis.fetch
  }

  async token(fresh = false): Promise<string> {
    if (!fresh && this.held !== null && this.held.until > Date.now()) return this.held.value
    let res: Response
    try {
      res = await this.http(this.opts.tokenUrl ?? TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: this.opts.clientId,
          client_secret: this.opts.clientSecret,
          grant_type: 'refresh_token',
          refresh_token: this.refresh,
          scope: SCOPES,
        }).toString(),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 20_000),
      })
    } catch (error) {
      throw new ProviderDownError(
        'microsoft',
        (error as Error).name || 'the sign-in did not complete',
      )
    }
    const said = (await res.json().catch(() => ({}))) as {
      access_token?: string
      refresh_token?: string
      expires_in?: number
      error?: string
    }
    if (res.status >= 500 || res.status === 429)
      throw new ProviderDownError('microsoft', `sign-in http ${String(res.status)}`)
    if (!res.ok || typeof said.access_token !== 'string' || said.access_token === '') {
      // invalid_grant is a revoked or expired consent: the fix is to connect again, so it is a refusal, not an outage.
      throw new ProviderAuthError('microsoft', res.ok ? 401 : res.status)
    }
    const life = Math.max(60, Number(said.expires_in ?? 3600) - 120) * 1000
    this.held = { value: said.access_token, until: Date.now() + life }
    if (
      typeof said.refresh_token === 'string' &&
      said.refresh_token !== '' &&
      said.refresh_token !== this.refresh
    ) {
      this.refresh = said.refresh_token
      await this.opts.onRotated?.(said.refresh_token)
    }
    return said.access_token
  }
}

export interface MicrosoftOptions {
  readonly tokens: AccessTokens
  readonly fetch?: typeof fetch
  readonly timeoutMs?: number
  /** How a 429's Retry-After is waited out. Injectable so a suite does not sleep. */
  readonly sleep?: (ms: number) => Promise<void>
  /** How many throttled answers one request may wait out before the round calls it an outage. */
  readonly maxRetries?: number
  /** The longest single wait honoured; a longer Retry-After ends the round instead (the next round is 15 minutes away). */
  readonly maxWaitMs?: number
  /**
   * A task completed more than this many days ago that the office never knew is history, not work: it is not imported.
   * A linked task is unaffected (its completion was seen by a round long before it got this old).
   */
  readonly historyDays?: number
  readonly now?: () => Date
}

const PAGE = 100
const MAX_PAGES = 50

export class MicrosoftToDoProvider implements ListedTaskProvider {
  readonly name = 'microsoft'
  private readonly http: typeof fetch
  private readonly sleep: (ms: number) => Promise<void>
  private lists: RemoteList[] | null = null
  private readonly mine = new Map<string, Map<string, string>>()

  constructor(private readonly opts: MicrosoftOptions) {
    this.http = opts.fetch ?? globalThis.fetch
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
  }

  /*
    THE ONE PLACE THAT TALKS TO GRAPH. A 401 is answered once with a fresh token (an access token can be revoked before
    it expires); a second 401 is the consent gone. A 429 or 503 is waited out per its Retry-After, a few times, then it
    is an outage, which ends the round and touches nothing. A `@odata.nextLink` is followed only to Graph itself, so the
    bearer token can never be sent to a host a response named.
  */
  private async call(method: string, url: string, body?: unknown): Promise<unknown> {
    if (!url.startsWith(`${GRAPH}/`)) throw new Error('microsoft: refusing to call outside Graph')
    let refreshed = false
    let fresh = false
    for (let attempt = 0; ; attempt += 1) {
      const token = await this.opts.tokens.token(fresh)
      fresh = false
      let res: Response
      try {
        res = await this.http(url, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(this.opts.timeoutMs ?? 20_000),
        })
      } catch (error) {
        throw new ProviderDownError(
          'microsoft',
          (error as Error).name || 'the request did not complete',
        )
      }
      if (res.status === 401 && !refreshed) {
        refreshed = true
        fresh = true
        continue
      }
      if (res.status === 401 || res.status === 403)
        throw new ProviderAuthError('microsoft', res.status)
      if (res.status === 429 || res.status === 503) {
        const wait = Math.max(1, Number(res.headers.get('retry-after') ?? '5')) * 1000
        if (attempt >= (this.opts.maxRetries ?? 3) || wait > (this.opts.maxWaitMs ?? 30_000))
          throw new ProviderDownError('microsoft', `http ${String(res.status)} (throttled)`)
        await this.sleep(wait)
        continue
      }
      if (res.status >= 500) throw new ProviderDownError('microsoft', `http ${String(res.status)}`)
      if (!res.ok) {
        const code = String(
          ((await res.json().catch(() => ({}))) as { error?: { code?: string } }).error?.code ?? '',
        ).slice(0, 60)
        throw new Error(
          `microsoft refused: http ${String(res.status)}${code === '' ? '' : ` ${code}`}`,
        )
      }
      if (res.status === 204) return null
      return await res.json().catch(() => null)
    }
  }

  /** Every page of a collection, following @odata.nextLink. A cut-off list is never presented as the whole list. */
  private async all<T>(first: string): Promise<T[]> {
    const out: T[] = []
    let next: string | null = first
    for (let page = 0; next !== null; page += 1) {
      if (page >= MAX_PAGES)
        throw new Error(
          `microsoft holds more than ${String(MAX_PAGES * PAGE)} items here; refusing to read part of it`,
        )
      const got = (await this.call('GET', next)) as {
        value?: T[]
        '@odata.nextLink'?: string
      } | null
      for (const v of got?.value ?? []) out.push(v)
      next = typeof got?.['@odata.nextLink'] === 'string' ? got['@odata.nextLink'] : null
    }
    return out
  }

  async reachable(): Promise<boolean> {
    try {
      await this.call('GET', `${GRAPH}/me/todo/lists?$top=1`)
      return true
    } catch {
      return false
    }
  }

  /*
    THE LISTS. Every list the account holds, bar Outlook's "Flagged email" (wellknownListName `flaggedEmails`): it is
    mail Grant flagged, not a category he made, and Graph refuses a task created in it. "Tasks" (`defaultList`) is the
    default, where a task with no project and no list of its own goes.
  */
  async listLists(): Promise<RemoteList[]> {
    const got = await this.all<GraphList>(`${GRAPH}/me/todo/lists?$top=${String(PAGE)}`)
    this.lists = got
      .filter((l) => l.wellknownListName !== 'flaggedEmails' && String(l.id ?? '') !== '')
      .map((l) => ({
        id: String(l.id),
        name: String(l.displayName ?? ''),
        isDefault: l.wellknownListName === 'defaultList',
      }))
    return this.lists
  }

  async ensureList(name: string): Promise<RemoteList> {
    const want = name.trim().slice(0, 255)
    const had = (await this.listLists()).find((l) => l.name === want)
    if (had !== undefined) return had
    const made = (await this.call('POST', `${GRAPH}/me/todo/lists`, {
      displayName: want,
    })) as GraphList | null
    if (made === null || String(made.id ?? '') === '') throw new Error('microsoft made no list')
    const list = { id: String(made.id), name: String(made.displayName ?? want), isDefault: false }
    this.lists = [...(this.lists ?? []), list]
    return list
  }

  async renameList(id: string, name: string): Promise<void> {
    await this.call('PATCH', `${GRAPH}/me/todo/lists/${encodeURIComponent(id)}`, {
      displayName: name.trim().slice(0, 255),
    })
  }

  private async defaultList(): Promise<string> {
    const lists = this.lists ?? (await this.listLists())
    const d = lists.find((l) => l.isDefault) ?? lists[0]
    if (d === undefined) throw new Error('microsoft has no list to put a task in')
    return d.id
  }

  private tasksUrl(list: string): string {
    return `${GRAPH}/me/todo/lists/${encodeURIComponent(list)}/tasks`
  }

  private async listOne(list: string): Promise<RemoteTask[]> {
    const raw = await this.all<GraphTask>(`${this.tasksUrl(list)}?$top=${String(PAGE)}`)
    const now = (this.opts.now ?? (() => new Date()))().getTime()
    const cutoff = now - (this.opts.historyDays ?? 30) * 86_400_000
    return raw
      .filter((t) => {
        // History is not imported (see `historyDays`). A task the office wrote (its mark) is never history.
        if (t.status !== 'completed' || markerOf(t.body?.content) !== null) return true
        const at = Date.parse(`${String(t.completedDateTime?.dateTime ?? '').slice(0, 23)}Z`)
        return Number.isNaN(at) || at >= cutoff
      })
      .map((t) => readGraphTask(t, list))
  }

  async list(lists?: readonly string[]): Promise<RemoteTask[]> {
    const ids =
      lists === undefined || lists.length === 0
        ? (this.lists ?? (await this.listLists())).map((l) => l.id)
        : [...new Set(lists)]
    const out: RemoteTask[] = []
    for (const id of ids) out.push(...(await this.listOne(id)))
    return out
  }

  /** The office's own mark in one list, read once per list per round, and only when a create is about to happen. */
  private async alreadyMine(id: string, list: string): Promise<string | null> {
    let held = this.mine.get(list)
    if (held === undefined) {
      held = new Map()
      for (const r of await this.listOne(list)) {
        if (r.canonicalId !== null && r.canonicalId !== undefined)
          held.set(r.canonicalId, r.externalId)
      }
      this.mine.set(list, held)
    }
    return held.get(id.toLowerCase()) ?? null
  }

  async upsert(task: CanonicalTask): Promise<UpsertResult> {
    const target = task.listId ?? (await this.defaultList())
    const body = graphBody(task)
    const ext = task.externalId ?? ''
    const from = task.externalProjectId ?? ''
    if (ext !== '' && (from === '' || from === target)) {
      const got = (await this.call(
        'PATCH',
        `${this.tasksUrl(target)}/${encodeURIComponent(ext)}`,
        body,
      )) as GraphTask | null
      return {
        externalId: String(got?.id ?? ext),
        externalRevision: String(got?.['@odata.etag'] ?? got?.lastModifiedDateTime ?? ''),
        externalProjectId: target,
      }
    }
    /*
      A NEW task, or one MOVED to another list. Graph has no move: a task is made in the list it now belongs in and the
      old copy is removed (an old copy already gone is fine). A create first looks for the office's own mark in the
      target list, so a create whose record was lost is adopted rather than made twice.
    */
    const adopted = ext === '' ? await this.alreadyMine(task.id, target) : null
    const got = (
      adopted !== null
        ? await this.call('PATCH', `${this.tasksUrl(target)}/${encodeURIComponent(adopted)}`, body)
        : await this.call('POST', this.tasksUrl(target), body)
    ) as GraphTask | null
    const made = String(got?.id ?? adopted ?? '')
    if (made === '') throw new Error('microsoft made no task')
    if (ext !== '' && from !== '' && from !== target) await this.remove(ext, from)
    return {
      externalId: made,
      externalRevision: String(got?.['@odata.etag'] ?? got?.lastModifiedDateTime ?? ''),
      externalProjectId: target,
    }
  }

  async remove(externalId: string, listId?: string | null): Promise<void> {
    /*
      Graph addresses a task through its list. Without one (a tombstone from before lists), every list is asked; a task
      in none of them is already gone, which is the outcome a delete wants.
    */
    const lists =
      listId !== null && listId !== undefined && listId !== ''
        ? [listId]
        : (this.lists ?? (await this.listLists())).map((l) => l.id)
    for (const list of lists) {
      try {
        await this.call('DELETE', `${this.tasksUrl(list)}/${encodeURIComponent(externalId)}`)
        return
      } catch (error) {
        if (error instanceof ProviderDownError) throw error
        if (!/http 404/.test((error as Error).message)) throw error
      }
    }
  }
}
