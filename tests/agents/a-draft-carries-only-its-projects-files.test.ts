/**
 * R516: a draft reply may carry files, only the dashboard project's own, each named with its size in the question, and
 * the files' ids are part of what his yes is a yes to (#516, ADR-0087 addendum). It is never sent.
 *
 * Driven through the real step compiler (`compile`), the real policy client, the real blocker writer and the real Gmail
 * writer, against a recording database (whose `app.draft_attachable_files` answer the test sets) and a stand-in Gmail.
 * The database's own refusal of another project's or another office's file is proven against a real replica by
 * `scripts/isolated/draft-attachments-516.ts`; this file proves what the worker does with the answer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GoalPlan, PlanStep } from '../../src/agents/goal.ts'
import {
  attachmentName,
  compile,
  consentFingerprint,
  draftAttachments,
  filesNamed,
  type Observation,
  type ProjectFile,
} from '../../src/agents/perform.ts'
import {
  DRAFT_ATTACHMENTS_MOST_BYTES,
  DRAFT_ATTACHMENTS_MOST_FILES,
} from '../../src/google/mail.ts'
import type { Outcome, Paused } from '../../src/jobs/checkpoint.ts'

const JOB = '00000000-0000-0000-0000-0000000005a6'
const PROJECT = '22222222-2222-2222-2222-222222222222'
const OTHER = '33333333-3333-3333-3333-333333333333'
const REPLY = 'Hi Ben,\n\nTuesday works. The price list is attached.\n\nGrant'
const REQUEST = 'reply to Ben saying Tuesday works and attach the price list'

const file = (over: Partial<ProjectFile> = {}): ProjectFile => ({
  id: 'd0000001-0000-0000-0000-000000000001',
  projectId: PROJECT,
  title: 'Price list.pdf',
  mime: 'application/pdf',
  size: 2048,
  path: `${PROJECT}/upload/price.pdf`,
  ...over,
})
const PRICE = file()
const PLAN_FILE = file({
  id: 'd0000002-0000-0000-0000-000000000002',
  title: 'Floor plan',
  size: 3 * 1024 * 1024,
  path: `${PROJECT}/upload/plan.pdf`,
})

const draftStep: PlanStep = {
  id: 's3',
  capability: 'gmail.draft',
  why: 'put the reply to Ben in my drafts',
  needs: ['s1', 's2'],
  specialist: null,
  audience: 'grant',
}
const plan = {
  goal: 'reply to Ben',
  steps: [
    {
      id: 's1',
      capability: 'gmail.search',
      why: 'find Ben’s email',
      needs: [],
      specialist: null,
      audience: 'grant',
    },
    {
      id: 's2',
      capability: 'draft.create',
      why: 'write the reply',
      needs: ['s1'],
      specialist: null,
      audience: 'grant',
    },
    draftStep,
  ],
  unreachable: [],
  refused: [],
  how: 'model',
  why: null,
  model: null,
} as unknown as GoalPlan
const done = (): Record<string, Outcome> => ({
  's1:gmail.search': {
    capability: 'gmail.search',
    found: true,
    ids: ['msg-1'],
    saw: '[m1] “Venue for Tuesday” from Ben',
    untrusted: true,
    messages: [
      {
        id: 'msg-1',
        subject: 'Venue for Tuesday',
        from: 'Ben',
        sentAt: '2026-12-01',
        matchedSearch: true,
      },
    ],
  } as Observation,
  's2:draft.create': {
    capability: 'draft.create',
    found: true,
    ids: [],
    saw: REPLY,
  } as Observation,
})

/** The policy says proceed, so only the consent rule stands between the step and Gmail; the project's files are set here. */
const database = (answers: Map<string, string>, held: () => readonly ProjectFile[] | Error) => {
  const sql: string[] = []
  const db = {
    execute: async (q: string) => {
      sql.push(q)
      if (q.includes('app.draft_attachable_files(')) {
        const files = held()
        if (files instanceof Error) throw files
        return {
          rows: files.map((f) => ({
            id: f.id,
            project: f.projectId,
            title: f.title,
            mime_type: f.mime,
            byte_size: f.size,
            storage_path: f.path,
          })),
        }
      }
      if (q.includes('app.authorize_effect(')) {
        return {
          rows: [{ d: { verdict: 'proceed', action_level: 1, because: 'Your dial lets it act.' } }],
        }
      }
      if (q.includes('app.action_answer(')) {
        const fp = /action_answer\('[^']+'::uuid, '([0-9a-f]{64})'/.exec(q)?.[1] ?? ''
        return { rows: [{ a: answers.get(fp) ?? null }] }
      }
      if (q.includes("t.kind = 'decision'")) return { rows: [{ f: false }] }
      if (q.includes('insert into public.blockers')) return { rows: [{ blocker_id: 'b-1' }] }
      if (q.includes("key = 'gmail.enabled'")) return { rows: [{ on: true }] }
      if (q.includes("key = 'google.client_id'")) {
        return { rows: [{ client_id: 'cid', client_secret: 'secret', refresh_token: 'refresh' }] }
      }
      return { rows: [] }
    },
  }
  return { db: db as never, sql }
}

const requests: { url: string; method: string; body: string }[] = []
const gmail = vi.fn(async (input: string | URL, init?: RequestInit) => {
  const url = String(input)
  requests.push({ url, method: init?.method ?? 'GET', body: String(init?.body ?? '') })
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 })
  if (url === 'https://oauth2.googleapis.com/token') {
    return json({
      access_token: 'token',
      expires_in: 3600,
      scope:
        'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose',
    })
  }
  if (url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages/msg-1')) {
    return json({
      id: 'msg-1',
      threadId: 'thread-9',
      payload: {
        headers: [
          { name: 'From', value: 'Ben Hartley <ben@example.com>' },
          { name: 'Subject', value: 'Venue for Tuesday' },
          { name: 'Message-ID', value: '<abc@mail.example.com>' },
        ],
      },
    })
  }
  if (url === 'https://gmail.googleapis.com/gmail/v1/users/me/drafts' && init?.method === 'POST') {
    return json({ id: 'r-77', message: { threadId: 'thread-9' } })
  }
  return new Response(JSON.stringify({ error: { code: 404, message: 'not here' } }), {
    status: 404,
  })
})

beforeEach(() => {
  requests.length = 0
  gmail.mockClear()
  vi.stubGlobal('fetch', gmail)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const fpFor = (files: readonly ProjectFile[]) =>
  consentFingerprint(
    { step: draftStep, projectId: PROJECT, request: REQUEST },
    {
      replyTo: 'msg-1',
      body: REPLY,
      ...(files.length === 0 ? {} : { attach: files.map((f) => ({ id: f.id, bytes: f.size })) }),
    },
  )

const bytesOf = (n: number, fill = 7) => new Uint8Array(n).fill(fill)

describe('R516 the question names each file, and his yes is a yes to exactly those files', () => {
  it('R516_a asks with each file by name and size, and the files’ ids are in the fingerprint', async () => {
    const { db, sql } = database(new Map(), () => [
      PRICE,
      file({ id: 'd-unnamed', title: 'Wine menu.pdf' }),
    ])
    const pause = (await compile(plan, db, JOB, PROJECT, REQUEST)[2]?.run(done()))?.pause as Paused
    expect(pause?.reason).toBe('awaiting_approval')
    const insert = sql.find((q) => q.includes('insert into public.blockers')) ?? ''
    expect(insert).toContain('with one file attached in your Gmail Drafts')
    expect(insert).toContain('- Price list.pdf (2 KB)')
    // a file the request does not name is not attached, nor shown
    expect(insert).not.toContain('Wine menu')
    expect(insert).toContain(`'${await fpFor([PRICE])}'`)
    expect(insert).not.toContain(`'${await fpFor([])}'`)
    expect(requests).toEqual([])
  })

  it('R516_b a yes to the draft WITHOUT the file is not a yes to it with the file: it asks again and writes nothing', async () => {
    const { db, sql } = database(new Map([[await fpFor([]), 'yes']]), () => [PRICE])
    const result = await compile(plan, db, JOB, PROJECT, REQUEST)[2]?.run(done())
    expect((result?.pause as Paused | undefined)?.reason).toBe('awaiting_approval')
    expect(sql.some((q) => q.includes('insert into public.blockers'))).toBe(true)
    expect(requests).toEqual([])
  })

  it('R516_b the attachment set changing between his yes and the write (another file, or the same file replaced) is a new question', async () => {
    const yes = new Map([[await fpFor([PRICE]), 'yes']])
    const grown = database(yes, () => [file({ size: 4096 })])
    const a = await compile(plan, grown.db, JOB, PROJECT, `${REQUEST} and the floor plan`)[2]?.run(
      done(),
    )
    expect((a?.pause as Paused | undefined)?.reason).toBe('awaiting_approval')
    const more = database(yes, () => [PRICE, PLAN_FILE])
    const b = await compile(plan, more.db, JOB, PROJECT, `${REQUEST} and the floor plan`)[2]?.run(
      done(),
    )
    expect((b?.pause as Paused | undefined)?.reason).toBe('awaiting_approval')
    // and the fingerprints themselves differ, so no yes can be carried over
    const fps = new Set([
      await fpFor([]),
      await fpFor([PRICE]),
      await fpFor([file({ size: 4096 })]),
      await fpFor([PRICE, PLAN_FILE]),
    ])
    expect(fps.size).toBe(4)
    expect(requests).toEqual([])
  })

  it('R516_c his yes to exactly these files puts the reply in Drafts with the file attached, read from the project’s storage', async () => {
    const { db } = database(new Map([[await fpFor([PRICE]), 'yes']]), () => [PRICE])
    const read: string[] = []
    const files = async (path: string) => {
      read.push(path)
      return bytesOf(2048)
    }
    const result = await compile(
      plan,
      db,
      JOB,
      PROJECT,
      REQUEST,
      undefined,
      1,
      undefined,
      files,
    )[2]?.run(done())
    const seen = result?.outcome as Observation
    expect(seen.found).toBe(true)
    expect(seen.sent).toBe(false)
    expect(seen.attached).toEqual([PRICE.id])
    expect(seen.saw).toContain('with Price list.pdf attached')
    expect(read).toEqual([PRICE.path])
    const post = requests.find((r) => r.url.endsWith('/drafts') && r.method === 'POST')
    const raw = Buffer.from(
      (JSON.parse(post?.body ?? '{}') as { message: { raw: string } }).message.raw
        .replace(/-/g, '+')
        .replace(/_/g, '/'),
      'base64',
    ).toString('utf8')
    expect(raw).toMatch(/Content-Type: multipart\/mixed; boundary="=_ga_[0-9a-f]{24}"/)
    expect(raw).toContain('filename="Price list.pdf"')
    for (const r of requests) expect(r.url).not.toMatch(/\/send\b/)
  })
})

describe('R516 only the project’s own files, and only what a draft can carry', () => {
  const ask = (held: () => readonly ProjectFile[] | Error, request = REQUEST) =>
    draftAttachments({
      db: database(new Map(), held).db,
      jobId: JOB,
      projectId: PROJECT,
      request,
      step: draftStep,
    })

  it('R516_d a file of another project is refused, even when the reader returned it', async () => {
    const outside = await ask(() => [
      PRICE,
      file({ id: 'd-other', projectId: OTHER, title: 'Bank details.pdf' }),
    ])
    expect(String((outside as Observation).impediment)).toContain(
      'not one of this dashboard project’s stored files',
    )
    // and through the step: nothing is asked and nothing reaches Google
    const { db, sql } = database(new Map(), () => [file({ projectId: OTHER })])
    const result = await compile(plan, db, JOB, PROJECT, REQUEST)[2]?.run(done())
    expect((result?.outcome as Observation | undefined)?.found).toBe(false)
    expect(sql.some((q) => q.includes('insert into public.blockers'))).toBe(false)
    expect(requests).toEqual([])
  })

  it('R516_d a file the project does not hold is never attached: the question says nothing is attached', async () => {
    // the project holds no "bank details"; another project's file of that name never reaches the list (the database's answer)
    const { db, sql } = database(new Map(), () => [PRICE])
    await compile(plan, db, JOB, PROJECT, 'reply to Ben and attach the bank details')[2]?.run(
      done(),
    )
    const insert = sql.find((q) => q.includes('insert into public.blockers')) ?? ''
    expect(insert).toContain(
      'Nothing is attached: no file this dashboard project holds is named in the request.',
    )
    expect(insert).not.toContain('Price list')
  })

  it('R516_e above the size cap, or more files than a draft carries, it is refused before he is asked', async () => {
    const big = await ask(
      () => [
        file({ size: DRAFT_ATTACHMENTS_MOST_BYTES - 1024 }),
        file({ id: 'd-2', title: 'Floor plan', size: 4096 }),
      ],
      `${REQUEST} and the floor plan`,
    )
    expect(String((big as Observation).impediment)).toContain(
      'more than the 18.0 MB a Gmail draft can carry',
    )
    const many = Array.from({ length: DRAFT_ATTACHMENTS_MOST_FILES + 1 }, (_, i) =>
      file({ id: `d-${String(i)}`, title: `Drawing number ${String(i + 1)}` }),
    )
    const tooMany = await ask(
      () => many,
      `attach ${many.map((f) => f.title.toLowerCase()).join(', ')}`,
    )
    expect(String((tooMany as Observation).impediment)).toContain(
      `a draft carries at most ${String(DRAFT_ATTACHMENTS_MOST_FILES)}`,
    )
  })

  it('R516_e CONTROL: no word asking to attach means the project’s files are not even read', async () => {
    const { db, sql } = database(new Map(), () => [PRICE])
    const none = await draftAttachments({
      db,
      jobId: JOB,
      projectId: PROJECT,
      request: 'reply to Ben about the price list',
      step: draftStep,
    })
    expect(none).toEqual({ files: [], asked: false })
    expect(sql.some((q) => q.includes('app.draft_attachable_files('))).toBe(false)
  })

  it('R516_f a file that changed size since his yes, cannot be read, or has no reader stops the draft', async () => {
    const yes = new Map([[await fpFor([PRICE]), 'yes']])
    const changed = await compile(
      plan,
      database(yes, () => [PRICE]).db,
      JOB,
      PROJECT,
      REQUEST,
      undefined,
      1,
      undefined,
      async () => bytesOf(4096),
    )[2]?.run(done())
    expect(String((changed?.outcome as Observation | undefined)?.impediment)).toContain(
      'is not the file you said yes to any more',
    )
    const unreadable = await compile(
      plan,
      database(yes, () => [PRICE]).db,
      JOB,
      PROJECT,
      REQUEST,
      undefined,
      1,
      undefined,
      async () => null,
    )[2]?.run(done())
    expect(String((unreadable?.outcome as Observation | undefined)?.impediment)).toContain(
      'could not be read',
    )
    const noReader = await compile(
      plan,
      database(yes, () => [PRICE]).db,
      JOB,
      PROJECT,
      REQUEST,
    )[2]?.run(done())
    expect(String((noReader?.outcome as Observation | undefined)?.impediment)).toContain(
      'cannot be read from here',
    )
    expect(requests.filter((r) => r.url.endsWith('/drafts'))).toEqual([])
  })

  it('R516_f the list of files that cannot be read refuses rather than offering a draft without them', async () => {
    const failed = await ask(() => new Error('connection lost'))
    expect(String((failed as Observation).impediment)).toContain('could not be read')
  })
})

describe('R516 which files a request names', () => {
  it('R516_g names match whole words, with or without the extension, the longer name winning', () => {
    const files = [
      file({ id: 'a', title: 'Price list.pdf' }),
      file({ id: 'b', title: 'Price list 2027.pdf' }),
      file({ id: 'c', title: 'CV' }),
      file({ id: 'd', title: 'Café menu' }),
    ]
    expect(filesNamed(files, 'attach the price list 2027').map((f) => f.id)).toEqual(['b'])
    expect(filesNamed(files, 'attach the Price List.pdf').map((f) => f.id)).toEqual(['a'])
    // too short to be a name, and a name inside another word is not the name
    expect(filesNamed(files, 'attach my cv and the pricelists')).toEqual([])
    expect(filesNamed(files, 'attach the CAFÉ MENU').map((f) => f.id)).toEqual(['d'])
  })

  it('R516_g a file travels under its title, with its usual extension when the title has none', () => {
    expect(attachmentName({ title: 'Floor plan', mime: 'application/pdf' })).toBe('Floor plan.pdf')
    expect(attachmentName({ title: 'Price list.pdf', mime: 'application/pdf' })).toBe(
      'Price list.pdf',
    )
    expect(attachmentName({ title: 'Mystery', mime: 'application/x-unknown' })).toBe('Mystery')
  })
})
