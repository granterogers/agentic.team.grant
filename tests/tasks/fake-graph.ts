/**
 * An in-memory Microsoft Graph (To Do) and Microsoft identity token endpoint: HTTP-shaped, no network (ADR-0103).
 *
 * It mirrors only what `src/tasks/microsoft.ts` and `supabase/functions/microsoft-oauth` call, in the shapes Graph v1.0's
 * reference documents: `/me/todo/lists` (GET pages with `@odata.nextLink`, POST makes, PATCH renames), `/me/todo/lists/{id}/tasks`
 * (GET pages, POST makes, PATCH updates, DELETE removes and answers 404 for a task that is gone), `/me` (who the account
 * is), and the v2.0 token endpoint (authorization_code with PKCE, refresh_token with ROTATION). Paging is by `$skip` in
 * the nextLink, which is how Graph's own links look; nothing reads it but this file.
 *
 * Access tokens expire on demand (`expireTokens`) so a suite can see a 401 answered with one refresh, and faults are
 * injected per call ("the second GET of tasks answers 429 with Retry-After: 3").
 *
 * NOT PROVED HERE: that real Graph answers in exactly these shapes. That is the first live run after Grant connects.
 */
export interface FakeList {
  id: string
  displayName: string
  wellknownListName: 'none' | 'defaultList' | 'flaggedEmails'
}

export interface FakeTodo {
  id: string
  title: string
  status: 'notStarted' | 'inProgress' | 'completed' | 'waitingOnOthers' | 'deferred'
  importance: 'low' | 'normal' | 'high'
  body: { content: string; contentType: 'text' | 'html' }
  dueDateTime: { dateTime: string; timeZone: string } | null
  completedDateTime: { dateTime: string; timeZone: string } | null
  lastModifiedDateTime: string
}

export interface GraphFault {
  /** Match `METHOD /path` (a substring, path without the /v1.0 prefix, query included). */
  readonly on: string
  readonly status: number
  readonly retryAfter?: number
  times?: number
}

const GRAPH = 'https://graph.microsoft.com/v1.0'
const LOGIN = 'https://login.microsoftonline.com/common/oauth2/v2.0/token'

export class FakeGraph {
  readonly lists = new Map<string, FakeList>()
  readonly tasks = new Map<string, Map<string, FakeTodo>>()
  readonly calls: string[] = []
  readonly tokenCalls: { grant: string; refresh?: string; verifier?: string }[] = []
  faults: GraphFault[] = []
  /** How many items one page holds, whatever $top asked for (Graph caps it too). */
  pageSize = 100
  /** Whether a refresh answers with a NEW refresh token (Microsoft does, often). */
  rotate = true
  /** The refresh token the identity service will accept; anything else is invalid_grant. */
  refreshToken = 'rt-0'
  /** The authorization code and PKCE challenge the identity service will accept for the code grant. */
  code: { code: string; challenge: string } | null = null
  account = 'grant@example.com'
  private valid = new Set<string>()
  private n = 0
  private clock = 0

  constructor() {
    this.addList('Tasks', 'defaultList')
    this.addList('Flagged email', 'flaggedEmails')
  }

  private id(prefix: string): string {
    this.n += 1
    // Graph ids are long base64-ish strings that can carry = and -; a suite must not depend on a short integer shape.
    return `${prefix}AAMkAD${String(this.n).padStart(4, '0')}-x==`
  }
  private stamp(): string {
    this.clock += 1
    return new Date(Date.UTC(2026, 11, 11, 9, 0, this.clock)).toISOString()
  }

  addList(
    displayName: string,
    wellknownListName: FakeList['wellknownListName'] = 'none',
  ): FakeList {
    const l = { id: this.id('L'), displayName, wellknownListName }
    this.lists.set(l.id, l)
    this.tasks.set(l.id, new Map())
    return l
  }
  listNamed(name: string): FakeList | undefined {
    return [...this.lists.values()].find((l) => l.displayName === name)
  }
  defaultList(): FakeList {
    const d = [...this.lists.values()].find((l) => l.wellknownListName === 'defaultList')
    if (d === undefined) throw new Error('no default list')
    return d
  }
  /** A task a person made in To Do directly. */
  addTask(listId: string, title: string, extra: Partial<FakeTodo> = {}): FakeTodo {
    const t: FakeTodo = {
      id: this.id('T'),
      title,
      status: 'notStarted',
      importance: 'normal',
      body: { content: '', contentType: 'text' },
      dueDateTime: null,
      completedDateTime: null,
      lastModifiedDateTime: this.stamp(),
      ...extra,
    }
    this.tasks.get(listId)?.set(t.id, t)
    return t
  }
  all(): (FakeTodo & { listId: string })[] {
    const out: (FakeTodo & { listId: string })[] = []
    for (const [listId, m] of this.tasks) for (const t of m.values()) out.push({ ...t, listId })
    return out
  }
  byTitle(title: string): (FakeTodo & { listId: string })[] {
    return this.all().filter((t) => t.title === title)
  }
  count(match: string): number {
    return this.calls.filter((c) => c.includes(match)).length
  }
  /** Every access token issued so far stops working (a revoked or expired one). */
  expireTokens(): void {
    this.valid.clear()
  }

  private issue(): {
    access_token: string
    refresh_token?: string
    expires_in: number
    scope: string
  } {
    this.n += 1
    const access = `at-${String(this.n)}`
    this.valid.add(access)
    const out: { access_token: string; refresh_token?: string; expires_in: number; scope: string } =
      {
        access_token: access,
        expires_in: 3600,
        scope: 'Tasks.ReadWrite User.Read',
      }
    if (this.rotate) {
      this.refreshToken = `rt-${String(this.n)}`
      out.refresh_token = this.refreshToken
    }
    return out
  }

  readonly fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input)
    const method = init?.method ?? 'GET'
    const json = (b: unknown, status = 200, headers: Record<string, string> = {}) =>
      new Response(status === 204 ? null : JSON.stringify(b), {
        status,
        headers: { 'content-type': 'application/json', ...headers },
      })

    if (url === LOGIN) {
      const form = new URLSearchParams(String(init?.body ?? ''))
      const grant = String(form.get('grant_type') ?? '')
      this.tokenCalls.push({
        grant,
        ...(form.get('refresh_token') === null
          ? {}
          : { refresh: String(form.get('refresh_token')) }),
        ...(form.get('code_verifier') === null
          ? {}
          : { verifier: String(form.get('code_verifier')) }),
      })
      for (const f of this.faults) {
        if (f.on !== 'POST /token' || !this.take(f)) continue
        return json({ error: 'injected' }, f.status)
      }
      if (grant === 'refresh_token') {
        if (form.get('refresh_token') !== this.refreshToken) {
          return json(
            { error: 'invalid_grant', error_description: 'AADSTS70000: the grant is expired' },
            400,
          )
        }
        return json(this.issue())
      }
      if (grant === 'authorization_code') {
        const verifier = String(form.get('code_verifier') ?? '')
        const { createHash } = await import('node:crypto')
        const challenge = createHash('sha256').update(verifier).digest('base64url')
        if (
          this.code === null ||
          form.get('code') !== this.code.code ||
          challenge !== this.code.challenge
        ) {
          return json(
            {
              error: 'invalid_grant',
              error_description: 'AADSTS50148: the code_verifier does not match',
            },
            400,
          )
        }
        this.code = null
        this.rotate = true
        return json(this.issue())
      }
      return json({ error: 'unsupported_grant_type' }, 400)
    }

    if (!url.startsWith(`${GRAPH}/`)) throw new TypeError(`fake graph: no such host for ${url}`)
    const u = new URL(url)
    const path = decodeURIComponent(u.pathname.replace(/^\/v1\.0/, ''))
    const key = `${method} ${path}${u.search}`
    this.calls.push(key)
    const auth = String((init?.headers as Record<string, string> | undefined)?.Authorization ?? '')
    if (!this.valid.has(auth.replace(/^Bearer\s+/, ''))) {
      return json(
        { error: { code: 'InvalidAuthenticationToken', message: 'Access token has expired.' } },
        401,
      )
    }
    for (const f of this.faults) {
      if (!key.includes(f.on) || !this.take(f)) continue
      return json(
        { error: { code: f.status === 429 ? 'TooManyRequests' : 'Injected', message: 'injected' } },
        f.status,
        f.retryAfter === undefined ? {} : { 'retry-after': String(f.retryAfter) },
      )
    }
    const body =
      init?.body === undefined ? {} : (JSON.parse(String(init.body)) as Record<string, unknown>)
    const page = <T>(items: T[]) => {
      const skip = Number(u.searchParams.get('$skip') ?? 0)
      const top = Math.min(Number(u.searchParams.get('$top') ?? this.pageSize), this.pageSize)
      const slice = items.slice(skip, skip + top)
      const next = new URL(url)
      next.searchParams.set('$skip', String(skip + top))
      return json({
        value: slice,
        ...(skip + top < items.length ? { '@odata.nextLink': next.toString() } : {}),
      })
    }

    if (path === '/me' && method === 'GET')
      return json({ userPrincipalName: this.account, mail: this.account })
    if (path === '/me/todo/lists') {
      if (method === 'GET') return page([...this.lists.values()])
      if (method === 'POST') {
        return json(this.addList(String(body.displayName ?? '')), 201)
      }
    }
    const oneList = /^\/me\/todo\/lists\/([^/]+)$/.exec(path)
    if (oneList !== null) {
      const l = this.lists.get(String(oneList[1]))
      if (l === undefined) return json({ error: { code: 'ErrorItemNotFound' } }, 404)
      if (method === 'PATCH') {
        l.displayName = String(body.displayName ?? l.displayName)
        return json(l)
      }
      if (method === 'GET') return json(l)
    }
    const tasks = /^\/me\/todo\/lists\/([^/]+)\/tasks$/.exec(path)
    if (tasks !== null) {
      const m = this.tasks.get(String(tasks[1]))
      if (m === undefined) return json({ error: { code: 'ErrorItemNotFound' } }, 404)
      if (method === 'GET') return page([...m.values()])
      if (method === 'POST') {
        const l = this.lists.get(String(tasks[1]))
        if (l?.wellknownListName === 'flaggedEmails')
          return json({ error: { code: 'ErrorInvalidRequest' } }, 400)
        const t = this.addTask(String(tasks[1]), String(body.title ?? ''), this.fields(body))
        return json(t, 201)
      }
    }
    const oneTask = /^\/me\/todo\/lists\/([^/]+)\/tasks\/([^/]+)$/.exec(path)
    if (oneTask !== null) {
      const m = this.tasks.get(String(oneTask[1]))
      const t = m?.get(String(oneTask[2]))
      if (m === undefined || t === undefined)
        return json({ error: { code: 'ErrorItemNotFound' } }, 404)
      if (method === 'DELETE') {
        m.delete(t.id)
        return json(null, 204)
      }
      if (method === 'PATCH') {
        const next = { ...t, ...this.fields(body), lastModifiedDateTime: this.stamp() }
        if (typeof body.title === 'string') next.title = body.title
        m.set(t.id, next)
        return json(next)
      }
      if (method === 'GET') return json(t)
    }
    return json({ error: { code: 'BadRequest', message: 'no such path in the fake' } }, 400)
  }

  /** Whether a fault fires this time (a fault with `times` fires that many times, then stops). */
  private take(f: GraphFault): boolean {
    if (f.times === undefined) return true
    if (f.times <= 0) return false
    f.times -= 1
    return true
  }

  /** What a person editing in To Do does. */
  edit(listId: string, id: string, patch: Partial<FakeTodo>): void {
    const m = this.tasks.get(listId)
    const t = m?.get(id)
    if (m === undefined || t === undefined) throw new Error(`no task ${id}`)
    m.set(id, { ...t, ...patch, lastModifiedDateTime: this.stamp() })
  }

  private fields(body: Record<string, unknown>): Partial<FakeTodo> {
    const out: Partial<FakeTodo> = {}
    if (typeof body.status === 'string') {
      out.status = body.status as FakeTodo['status']
      out.completedDateTime =
        body.status === 'completed'
          ? { dateTime: `${this.stamp().slice(0, 19)}.0000000`, timeZone: 'UTC' }
          : null
    }
    if (typeof body.importance === 'string')
      out.importance = body.importance as FakeTodo['importance']
    if (body.body !== undefined && body.body !== null) out.body = body.body as FakeTodo['body']
    if ('dueDateTime' in body)
      out.dueDateTime = (body.dueDateTime ?? null) as FakeTodo['dueDateTime']
    return out
  }
}
