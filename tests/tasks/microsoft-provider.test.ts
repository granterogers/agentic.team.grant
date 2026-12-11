import { describe, expect, it } from 'vitest'
import {
  dueInMs,
  dueOutMs,
  graphBody,
  importanceIn,
  importanceOut,
  MicrosoftToDoProvider,
  RefreshingToken,
  readGraphTask,
} from '../../src/tasks/microsoft.ts'
import {
  type CanonicalTask,
  ProviderAuthError,
  ProviderDownError,
} from '../../src/tasks/provider.ts'
import { FakeGraph } from './fake-graph.ts'

/*
  Microsoft To Do over Graph v1.0, against an in-memory Graph (ADR-0103). What is proved: the mapping both ways, paging
  through @odata.nextLink, a 429 waited out per Retry-After, one refresh on a 401, rotation handed on, a revoked grant as
  a refusal, the bearer never sent to a host a response named, moves between lists, adoption of a lost create, and the
  history filter. What is not: that real Graph answers in these shapes; that is the first live run.
*/
const ID = '0b6d1c3e-8f4a-4a52-9a6e-1f2d3c4b5a69'
const task = (over: Partial<CanonicalTask> = {}): CanonicalTask => ({
  id: ID,
  revision: 1,
  title: 'Pay the printer',
  detail: 'Before Friday',
  done: false,
  priority: null,
  dueOn: null,
  externalId: null,
  externalProjectId: null,
  ...over,
})

const world = (opts: { rotated?: string[]; pageSize?: number } = {}) => {
  const g = new FakeGraph()
  if (opts.pageSize !== undefined) g.pageSize = opts.pageSize
  const slept: number[] = []
  const tokens = new RefreshingToken({
    clientId: 'client',
    clientSecret: 'not-a-real-secret-value',
    refreshToken: g.refreshToken,
    fetch: g.fetch,
    onRotated: async (t) => {
      opts.rotated?.push(t)
    },
  })
  const provider = new MicrosoftToDoProvider({
    tokens,
    fetch: g.fetch,
    sleep: async (ms) => {
      slept.push(ms)
    },
    now: () => new Date('2026-12-11T12:00:00Z'),
  })
  return { g, provider, slept, tokens }
}

describe('microsoft to do: the mapping', () => {
  it('maps the office scale onto three steps of importance and back as a band', () => {
    expect([10, 20, 21, 50, 51, 100, null].map((p) => importanceOut(p))).toEqual([
      'high',
      'high',
      'normal',
      'normal',
      'low',
      'low',
      'normal',
    ])
    expect(importanceIn('high')).toEqual({ priority: 20, within: [1, 20] })
    expect(importanceIn('normal')).toEqual({ priority: 50, within: [21, 50] })
    expect(importanceIn('low')).toEqual({ priority: 100, within: [51, 100000] })
    expect(importanceIn('whatever')).toBeNull()
  })

  it('sends a due date as noon UTC and reads any zone midnight back as its own day', () => {
    expect(dueOutMs('2026-12-24')).toEqual({
      dateTime: '2026-12-24T12:00:00.0000000',
      timeZone: 'UTC',
    })
    expect(dueOutMs(null)).toBeNull()
    // The To Do apps write local midnight in UTC: Los Angeles midnight is 08:00 UTC, Sydney midnight the day before 13:00.
    expect(dueInMs({ dateTime: '2026-12-24T08:00:00.0000000', timeZone: 'UTC' })).toBe('2026-12-24')
    expect(dueInMs({ dateTime: '2026-12-23T13:00:00.0000000', timeZone: 'UTC' })).toBe('2026-12-24')
    expect(dueInMs({ dateTime: '2026-12-24T12:00:00.0000000', timeZone: 'UTC' })).toBe('2026-12-24')
    expect(
      dueInMs({ dateTime: '2026-12-24T00:00:00.0000000', timeZone: 'Pacific Standard Time' }),
    ).toBe('2026-12-24')
    expect(dueInMs(null)).toBeNull()
    expect(dueInMs({ dateTime: 'not a date', timeZone: 'UTC' })).toBeNull()
  })

  it('writes title, body with the mark, importance, status and due; reads them back', () => {
    const body = graphBody(task({ priority: 10, done: true, dueOn: '2026-12-24' }))
    expect(body.title).toBe('Pay the printer')
    expect(body.importance).toBe('high')
    expect(body.status).toBe('completed')
    expect(String((body.body as { content: string }).content)).toContain(`[agentic:${ID}]`)
    const back = readGraphTask(
      {
        id: 'T1',
        title: 'Pay the printer',
        status: 'completed',
        importance: 'high',
        body: (body.body as { content: string; contentType: string }) ?? undefined,
        dueDateTime: body.dueDateTime as { dateTime: string; timeZone: string },
        lastModifiedDateTime: '2026-12-11T09:00:00Z',
      },
      'L1',
    )
    expect(back).toMatchObject({
      externalId: 'T1',
      title: 'Pay the printer',
      detail: 'Before Friday',
      done: true,
      priority: 20,
      priorityWithin: [1, 20],
      dueOn: '2026-12-24',
      externalProjectId: 'L1',
      canonicalId: ID,
    })
  })
})

describe('microsoft to do: talking to Graph', () => {
  it('follows @odata.nextLink through every page of lists and tasks', async () => {
    const { g, provider } = world({ pageSize: 2 })
    for (let i = 0; i < 5; i += 1) g.addList(`List ${String(i)}`)
    const inbox = g.defaultList()
    for (let i = 0; i < 7; i += 1) g.addTask(inbox.id, `Task ${String(i)}`)
    const lists = await provider.listLists()
    // 2 seeded (Tasks, Flagged email) + 5; Flagged email is excluded.
    expect(lists.map((l) => l.name)).toEqual([
      'Tasks',
      'List 0',
      'List 1',
      'List 2',
      'List 3',
      'List 4',
    ])
    expect(lists.filter((l) => l.isDefault).map((l) => l.name)).toEqual(['Tasks'])
    expect(g.count('GET /me/todo/lists?')).toBe(4)
    const tasks = await provider.list([inbox.id])
    expect(tasks).toHaveLength(7)
    expect(g.count(`GET /me/todo/lists/${inbox.id}/tasks`)).toBe(4)
  })

  it('waits out a 429 per Retry-After, then succeeds', async () => {
    const { g, provider, slept } = world()
    g.faults.push({ on: 'GET /me/todo/lists', status: 429, retryAfter: 3, times: 2 })
    const lists = await provider.listLists()
    expect(lists.length).toBe(1)
    expect(slept).toEqual([3000, 3000])
  })

  it('calls a throttle that will not lift an outage, and touches nothing', async () => {
    const { g, provider, slept } = world()
    g.faults.push({ on: 'GET /me/todo/lists', status: 429, retryAfter: 2 })
    await expect(provider.listLists()).rejects.toBeInstanceOf(ProviderDownError)
    expect(slept).toEqual([2000, 2000, 2000])
    const g2 = world()
    g2.g.faults.push({ on: 'GET /me/todo/lists', status: 503, retryAfter: 600 })
    await expect(g2.provider.listLists()).rejects.toBeInstanceOf(ProviderDownError)
    expect(g2.slept).toEqual([])
  })

  it('answers a 401 with ONE refresh, and hands a rotated refresh token on', async () => {
    const rotated: string[] = []
    const { g, provider } = world({ rotated })
    await provider.listLists()
    expect(g.tokenCalls.map((c) => c.grant)).toEqual(['refresh_token'])
    g.expireTokens()
    await provider.listLists()
    expect(g.tokenCalls).toHaveLength(2)
    // The second refresh used the token the first one rotated in, and both rotations were handed on.
    expect(g.tokenCalls[1]?.refresh).toBe(rotated[0])
    expect(rotated).toHaveLength(2)
    expect(rotated[1]).toBe(g.refreshToken)
  })

  it('calls a second 401 or a 403 a refusal, not an outage', async () => {
    const { g, provider } = world()
    g.faults.push({ on: 'GET /me/todo/lists', status: 401 })
    await expect(provider.listLists()).rejects.toBeInstanceOf(ProviderAuthError)
    const w = world()
    w.g.faults.push({ on: 'GET /me/todo/lists', status: 403 })
    await expect(w.provider.listLists()).rejects.toBeInstanceOf(ProviderAuthError)
  })

  it('calls a revoked grant a refusal, and the sign-in service down an outage', async () => {
    const { g, provider } = world()
    g.refreshToken = 'something-else'
    const err = await provider.listLists().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ProviderAuthError)
    // The message carries no token and no body.
    expect(String((err as Error).message)).not.toMatch(/rt-|at-|AADSTS/)
    const w = world()
    w.g.faults.push({ on: 'POST /token', status: 503 })
    await expect(w.provider.listLists()).rejects.toBeInstanceOf(ProviderDownError)
  })

  it('never follows a nextLink off Graph with the bearer token', async () => {
    const g = new FakeGraph()
    const sent: string[] = []
    const evil: typeof fetch = async (input, init) => {
      const url = String(input)
      sent.push(url)
      if (url.startsWith('https://graph.microsoft.com/v1.0/me/todo/lists'))
        return new Response(
          JSON.stringify({ value: [], '@odata.nextLink': 'https://evil.example/steal' }),
          {
            status: 200,
          },
        )
      return g.fetch(input, init)
    }
    const provider = new MicrosoftToDoProvider({
      tokens: { token: async () => 'at-x' },
      fetch: evil,
    })
    await expect(provider.listLists()).rejects.toThrow(/outside Graph/)
    expect(sent.some((u) => u.includes('evil.example'))).toBe(false)
  })
})

describe('microsoft to do: tasks in lists', () => {
  it('creates in the list it is told, updates in place, and never makes two', async () => {
    const { g, provider } = world()
    const work = g.addList('Kitchen refit')
    const made = await provider.upsert(task({ listId: work.id, priority: 10, dueOn: '2026-12-24' }))
    expect(made.externalProjectId).toBe(work.id)
    expect(g.byTitle('Pay the printer')).toHaveLength(1)
    const t = g.byTitle('Pay the printer')[0]
    expect(t).toMatchObject({ listId: work.id, importance: 'high', status: 'notStarted' })
    await provider.upsert(
      task({
        listId: work.id,
        externalId: made.externalId,
        externalProjectId: work.id,
        done: true,
      }),
    )
    expect(g.byTitle('Pay the printer')).toHaveLength(1)
    expect(g.byTitle('Pay the printer')[0]?.status).toBe('completed')
  })

  it('adopts its own task when the record of a create was lost', async () => {
    const { g, provider } = world()
    const inbox = g.defaultList()
    await provider.upsert(task())
    const posts = g.count('POST /me/todo/lists/')
    // A crash lost the external id. A fresh provider (a new round) is asked to create it again.
    const p2 = new MicrosoftToDoProvider({
      tokens: new RefreshingToken({
        clientId: 'c',
        clientSecret: 's',
        refreshToken: g.refreshToken,
        fetch: g.fetch,
      }),
      fetch: g.fetch,
    })
    const r = await p2.upsert(task({ title: 'Pay the printer, twice' }))
    expect(r.externalProjectId).toBe(inbox.id)
    expect(g.all().filter((t) => t.title.startsWith('Pay the printer'))).toHaveLength(1)
    expect(g.byTitle('Pay the printer, twice')).toHaveLength(1)
    expect(g.count('POST /me/todo/lists/')).toBe(posts)
  })

  it('moves a task to another list by making it there and removing the old copy', async () => {
    const { g, provider } = world()
    const a = g.addList('A')
    const b = g.addList('B')
    const made = await provider.upsert(task({ listId: a.id }))
    const moved = await provider.upsert(
      task({ listId: b.id, externalId: made.externalId, externalProjectId: a.id }),
    )
    expect(moved.externalProjectId).toBe(b.id)
    expect(g.byTitle('Pay the printer').map((t) => t.listId)).toEqual([b.id])
  })

  it('removes from the given list, or looks in every list; a task already gone is fine', async () => {
    const { g, provider } = world()
    const a = g.addList('A')
    const t = g.addTask(a.id, 'Gone soon')
    await provider.remove(t.id)
    expect(g.byTitle('Gone soon')).toHaveLength(0)
    await expect(provider.remove(t.id, a.id)).resolves.toBeUndefined()
    await expect(provider.remove('never-there')).resolves.toBeUndefined()
  })

  it('imports open work and recent completions, not years of finished history', async () => {
    const { g, provider } = world()
    const inbox = g.defaultList()
    g.addTask(inbox.id, 'Open')
    g.addTask(inbox.id, 'Done last week', {
      status: 'completed',
      completedDateTime: { dateTime: '2026-12-04T10:00:00.0000000', timeZone: 'UTC' },
    })
    g.addTask(inbox.id, 'Done in 2024', {
      status: 'completed',
      completedDateTime: { dateTime: '2024-03-01T10:00:00.0000000', timeZone: 'UTC' },
    })
    g.addTask(inbox.id, 'Ours, done long ago', {
      status: 'completed',
      body: { content: `x\n\n[agentic:${ID}]`, contentType: 'text' },
      completedDateTime: { dateTime: '2024-03-01T10:00:00.0000000', timeZone: 'UTC' },
    })
    const titles = (await provider.list([inbox.id])).map((t) => t.title).sort()
    expect(titles).toEqual(['Done last week', 'Open', 'Ours, done long ago'])
  })

  it('finds or makes a list by name, and renames one', async () => {
    const { g, provider } = world()
    const had = g.addList('Kitchen refit')
    expect((await provider.ensureList('Kitchen refit')).id).toBe(had.id)
    const made = await provider.ensureList('Garden')
    expect(g.listNamed('Garden')?.id).toBe(made.id)
    await provider.ensureList('Garden')
    expect([...g.lists.values()].filter((l) => l.displayName === 'Garden')).toHaveLength(1)
    await provider.renameList(made.id, 'Garden and shed')
    expect(g.lists.get(made.id)?.displayName).toBe('Garden and shed')
  })
})
