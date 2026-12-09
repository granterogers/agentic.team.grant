/**
 * R515: a Slack post and a Notion page are written only after he has seen them whole and said yes to exactly that
 * content in exactly that place (#515, ADR-0093). The pattern is gmail.draft's (ADR-0087).
 *
 * Driven through the real step compiler (`compile`), the real policy client (`mayAct`), the real blocker writer, the
 * real delivery service and Slack transport, and the real Notion writer, against a recording database and stand-ins for
 * Slack and Notion that answer the addresses the writers may call. Every request the run makes is kept, so "nothing is
 * written without a yes" is asserted against what actually went out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GoalPlan, PlanStep } from '../../src/agents/goal.ts'
import { stoppedToAsk } from '../../src/agents/pause-words.ts'
import {
  compile,
  consentFingerprint,
  EXECUTORS,
  NOTEBOOK_OPTIONS,
  NOTEBOOK_UNDO,
  NOTION_OPTIONS,
  NOTION_UNDO,
  type Observation,
  SLACK_OPTIONS,
  titledWriting,
  WRITE_MOST,
} from '../../src/agents/perform.ts'
import type { Outcome, Paused } from '../../src/jobs/checkpoint.ts'
import { OUTSIDE_MARK } from '../../src/knowledge/retrieval.ts'

const JOB = '00000000-0000-0000-0000-0000000000ab'
const PROJECT = '22222222-2222-2222-2222-222222222222'
const TEAM = 'T0000000001'
const CHANNEL = 'C0000000001'
const WORDS = 'The venue has moved to the Corn Exchange. Doors at ten on Tuesday.'
const REQUEST = 'tell the project channel the venue has moved'
const DATA_SOURCE = 'ds-0000-1111'
const NOTEBOOK = 'nb-0000-2222'
const WRITER = 'https://writer.example.test/act'

const writing = (saw = WORDS): Observation => ({
  capability: 'draft.create',
  found: true,
  ids: [],
  saw,
})

const stepOf = (capability: string, needs: readonly string[] = ['s1']): PlanStep => ({
  id: 's2',
  capability,
  why: capability === 'slack.post' ? 'tell the channel the venue moved' : 'Venue change note',
  needs,
  specialist: null,
  audience: 'office',
})

const planOf = (capability: string): GoalPlan =>
  ({
    goal: REQUEST,
    steps: [
      {
        id: 's1',
        capability: 'draft.create',
        why: 'write the note',
        needs: [],
        specialist: null,
        audience: 'office',
      },
      stepOf(capability),
    ],
    unreachable: [],
    refused: [],
    how: 'model',
    why: null,
    model: null,
  }) as never

const done = (words = WORDS): Record<string, Outcome> => ({ 's1:draft.create': writing(words) })

interface World {
  /** His answers, by fingerprint. */
  readonly answers: Map<string, string>
  /** The project's Slack channel rows, as `projectChannel` reads them. */
  channels: Record<string, unknown>[]
  /** The office's Slack install, as `tokenFor` reads it. */
  install: Record<string, unknown>
  /** How `app.claim_delivery` answers a NEW key ('claimed', or a refusal such as 'suppressed'). */
  claimAs: string
  /** The project's Notion homes, as `projectNotionHome` reads them. */
  homes: Record<string, unknown>[]
  /** A page this job already wrote, as `alreadyWritten` reads it. */
  written: string | null
  /** The project's notebooks, as `projectNotebook` reads them. */
  notebooks: Record<string, unknown>[]
  /** How `app.step_begin` answers the note's claim: go ahead, already done, or parked. */
  noteClaim: Record<string, unknown>
  /** Whether the NotebookLM writer answers, or the connection drops (an ambiguous write). */
  writerAnswers: boolean
}

const world = (over: Partial<World> = {}): World => ({
  answers: new Map(),
  channels: [
    { team_id: TEAM, channel_id: CHANNEL, channel_name: 'holloway-barn', is_private: false },
  ],
  install: { install_team: TEAM, install_token: 'test-bot-token', operator: false },
  claimAs: 'claimed',
  homes: [{ external_ref: DATA_SOURCE, display_name: 'Holloway Barn docs', on: true }],
  written: null,
  notebooks: [{ external_ref: NOTEBOOK, display_name: 'Holloway Barn notebook', role: 'home' }],
  noteClaim: {},
  writerAnswers: true,
  ...over,
})

/** The policy says proceed (a high dial), so only the consent rule stands between the step and the outside. */
const database = (w: World) => {
  const sql: string[] = []
  const claimed = new Set<string>()
  const db = {
    execute: async (q: string) => {
      sql.push(q)
      if (q.includes('app.authorize_effect(')) {
        return {
          rows: [{ d: { verdict: 'proceed', action_level: 2, because: 'Your dial lets it act.' } }],
        }
      }
      if (q.includes('app.action_answer(')) {
        const fp = /action_answer\('[^']+'::uuid, '([0-9a-f]{64})'/.exec(q)?.[1] ?? ''
        return { rows: [{ a: w.answers.get(fp) ?? null }] }
      }
      if (q.includes("t.kind = 'decision'")) return { rows: [{ f: false }] }
      if (q.includes('insert into public.blockers')) return { rows: [{ blocker_id: 'b-1' }] }
      if (q.includes('from public.slack_channel_map m')) return { rows: w.channels }
      if (q.includes('left join public.slack_installs i')) return { rows: [w.install] }
      if (q.includes('app.claim_delivery(')) {
        const key = /app\.claim_delivery\(\s*[^,]+,\s*'slack',\s*'([^']+)'/.exec(q)?.[1] ?? ''
        if (claimed.has(key)) {
          return {
            rows: [
              { delivery_id: 'd-1', outcome: 'already_sent', message_ref: '1700.1', attempt: 1 },
            ],
          }
        }
        if (w.claimAs === 'claimed') claimed.add(key)
        return { rows: [{ delivery_id: 'd-1', outcome: w.claimAs, message_ref: null, attempt: 1 }] }
      }
      if (q.includes('app.begin_delivery_send(')) return { rows: [{ r: 'go' }] }
      if (q.includes('app.record_delivery_sent(')) return { rows: [{ outcome: 'sent' }] }
      if (q.includes("a.connector = 'notion'")) return { rows: w.homes }
      if (q.includes("a.connector = 'notebooklm'")) return { rows: w.notebooks }
      if (q.includes('app.step_begin(')) return { rows: [{ r: w.noteClaim }] }
      if (q.includes('app.step_done(')) return { rows: [{ ok: true }] }
      if (q.includes("credential(app.job_office('") && q.includes('notebook.storage_state')) {
        if (!q.includes(`'${JOB}'::uuid, false)`)) throw new Error('read without the job scope')
        return {
          rows: [{ jar: 'test-jar', master: null, secret: 'test-writer-secret', url: WRITER }],
        }
      }
      if (q.includes('d.produced_by_job')) {
        return { rows: w.written === null ? [] : [{ external_ref: w.written }] }
      }
      if (q.includes('app.deployment_credential(')) {
        // read on the claimed job's authority, never as the deployment acting for itself
        if (!q.includes(`'${JOB}'::uuid, false)`)) throw new Error('read without the job scope')
        return { rows: [{ v: 'test-notion-token' }] }
      }
      if (q.includes('insert into public.documents')) return { rows: [{ document_id: 'doc-1' }] }
      return { rows: [] }
    },
  }
  return { db: db as never, sql }
}

const requests: { url: string; method: string; body: string }[] = []
let writerUp = true
const outside = vi.fn(async (input: string | URL, init?: RequestInit) => {
  const url = String(input)
  requests.push({ url, method: init?.method ?? 'GET', body: String(init?.body ?? '') })
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 })
  if (url === 'https://slack.com/api/chat.postMessage')
    return json({ ok: true, ts: '1700000000.000100' })
  if (url === `https://api.notion.com/v1/data_sources/${DATA_SOURCE}`) {
    return json({ object: 'data_source', properties: { Title: { type: 'title', title: {} } } })
  }
  if (url === 'https://api.notion.com/v1/pages' && init?.method === 'POST') {
    return json({ object: 'page', id: 'page-77', url: 'https://www.notion.so/page-77' })
  }
  if (url === WRITER && init?.method === 'POST') {
    if (!writerUp) throw new TypeError('fetch failed: the connection dropped')
    return json({ ok: true, note_id: 'note-9' })
  }
  return new Response(JSON.stringify({ ok: false, error: 'not_here' }), { status: 404 })
})

beforeEach(() => {
  requests.length = 0
  outside.mockClear()
  vi.stubGlobal('fetch', outside)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const fpFor = (capability: string, binds: Record<string, unknown>) =>
  consentFingerprint({ step: stepOf(capability), projectId: PROJECT, request: REQUEST }, binds)

const slackYes = (text = WORDS) => fpFor('slack.post', { team: TEAM, channel: CHANNEL, text })

const runStep = async (capability: string, w: World, words = WORDS) => {
  writerUp = w.writerAnswers
  const { db, sql } = database(w)
  const result = await compile(planOf(capability), db, JOB, PROJECT, REQUEST)[1]?.run(done(words))
  return { result, sql }
}

describe('R515 slack.post: shown, asked, then posted once through the delivery path', () => {
  it('R515_a asks first, with the exact words, the channel and "Yes, post it", even where the dial would let it act', async () => {
    const { result, sql } = await runStep('slack.post', world())
    const pause = result?.pause as Paused
    expect(pause?.reason).toBe('awaiting_approval')
    expect(stoppedToAsk(pause)).toContain(WORDS)
    expect(stoppedToAsk(pause)).toContain('#holloway-barn')
    const insert = sql.find((q) => q.includes('insert into public.blockers')) ?? ''
    expect(insert).toContain('post a message in #holloway-barn on Slack')
    expect(insert).toContain(WORDS)
    expect(insert).toContain(`array['${SLACK_OPTIONS[0]}', '${SLACK_OPTIONS[1]}']`)
    // the question's fingerprint is the one the executor checks its yes against
    expect(insert).toContain(`'${await slackYes()}'`)
    // NEGATIVE CONTROL: nothing was claimed or sent before he said yes
    expect(sql.some((q) => q.includes('app.claim_delivery('))).toBe(false)
    expect(requests).toEqual([])
  })

  it('R515_a the place is read from the project in the claimed job’s office, never from the plan', async () => {
    const { sql } = await runStep('slack.post', world())
    const lookup = sql.find((q) => q.includes('from public.slack_channel_map m')) ?? ''
    expect(lookup).toContain(`m.project_id = '${PROJECT}'::uuid`)
    expect(lookup).toContain(`p.office_id = app.job_office('${JOB}'::uuid)`)
    expect(lookup).toContain(`w.office_id = app.job_office('${JOB}'::uuid)`)
  })

  it('R515_a his yes to exactly these words posts exactly these words, through claim_delivery, once', async () => {
    const w = world({ answers: new Map([[await slackYes(), 'yes']]) })
    const { db, sql } = database(w)
    const step = compile(planOf('slack.post'), db, JOB, PROJECT, REQUEST)[1]
    const seen = (await step?.run(done()))?.outcome as Observation
    expect(seen.found).toBe(true)
    expect(seen.ids).toEqual(['1700000000.000100'])
    // claimed before it was sent: the delivery policy is asked at the door every sender shares
    const claim = sql.findIndex((q) => q.includes('app.claim_delivery('))
    const sent = sql.findIndex((q) => q.includes('app.record_delivery_sent('))
    expect(claim).toBeGreaterThan(-1)
    expect(sent).toBeGreaterThan(claim)
    expect(sql[claim]).toContain(`'${CHANNEL}'`)
    expect(sql[claim]).toContain(`'${JOB}'::uuid`)
    const posts = requests.filter((r) => r.url.endsWith('/chat.postMessage'))
    expect(posts).toHaveLength(1)
    const body = JSON.parse(posts[0]?.body ?? '{}') as {
      channel: string
      text: string
      blocks: { text: { type: string; text: string } }[]
    }
    expect(body.channel).toBe(CHANNEL)
    expect(body.text).toBe(WORDS)
    expect(body.blocks[0]?.text).toEqual({ type: 'plain_text', text: WORDS, emoji: false })

    // IDEMPOTENT ON THE STEP: the same step with the same words again finds it already sent and posts nothing
    const again = (await step?.run(done()))?.outcome as Observation
    expect(again.found).toBe(true)
    expect(again.already).toBe(true)
    expect(requests.filter((r) => r.url.endsWith('/chat.postMessage'))).toHaveLength(1)
  })

  it('R515_a CONTROL: a yes to different words is not a yes to these, so it asks again and posts nothing', async () => {
    const w = world({ answers: new Map([[await slackYes('The venue is unchanged.'), 'yes']]) })
    const { result, sql } = await runStep('slack.post', w)
    expect((result?.pause as Paused | undefined)?.reason).toBe('awaiting_approval')
    expect(sql.some((q) => q.includes('app.claim_delivery('))).toBe(false)
    expect(requests).toEqual([])
  })

  it('R515_a CONTROL: a yes to these words in another channel is not a yes to this one', async () => {
    const elsewhere = await fpFor('slack.post', { team: TEAM, channel: 'C0000000009', text: WORDS })
    const { result } = await runStep(
      'slack.post',
      world({ answers: new Map([[elsewhere, 'yes']]) }),
    )
    expect((result?.pause as Paused | undefined)?.reason).toBe('awaiting_approval')
    expect(requests).toEqual([])
  })

  it('R515_a CONTROL: his No ends the step, and nothing reaches Slack', async () => {
    const { db } = database(world())
    const declined = {
      execute: async (q: string) =>
        q.includes('app.authorize_effect(')
          ? { rows: [{ d: { verdict: 'ask', declined: true, because: 'You said no.' } }] }
          : (db as { execute: (q: string) => Promise<unknown> }).execute(q),
    }
    const result = await compile(
      planOf('slack.post'),
      declined as never,
      JOB,
      PROJECT,
      REQUEST,
    )[1]?.run(done())
    const seen = result?.outcome as Observation
    expect(seen.found).toBe(false)
    expect(seen.declined).toBe(true)
    expect(requests).toEqual([])
  })

  it('R515_a the executor checks the yes itself: called without one, it posts nothing', async () => {
    const { db, sql } = database(world())
    const seen = (await EXECUTORS['slack.post']?.run({
      db,
      jobId: JOB,
      projectId: PROJECT,
      request: REQUEST,
      step: stepOf('slack.post'),
      from: { s1: writing() },
    })) as Observation
    expect(seen.found).toBe(false)
    expect(String(seen.impediment)).toContain('not said yes to exactly this message')
    expect(sql.some((q) => q.includes('app.claim_delivery('))).toBe(false)
    expect(requests).toEqual([])
  })

  it('R515_a CONTROL: the delivery policy refusing the channel posts nothing, even after a yes', async () => {
    const w = world({ answers: new Map([[await slackYes(), 'yes']]), claimAs: 'suppressed' })
    const { result } = await runStep('slack.post', w)
    const seen = result?.outcome as Observation
    expect(seen.found).toBe(false)
    expect(String(seen.impediment)).toContain('delivery rules refused')
    expect(requests).toEqual([])
  })

  it('R515_a CONTROL: a token for another workspace is never used for this channel', async () => {
    const w = world({
      answers: new Map([[await slackYes(), 'yes']]),
      install: { install_team: 'T0000000002', install_token: 'test-bot-token', operator: false },
    })
    const { result, sql } = await runStep('slack.post', w)
    const seen = result?.outcome as Observation
    expect(seen.found).toBe(false)
    expect(String(seen.impediment)).toContain(
      'not in the Slack workspace this office has connected',
    )
    expect(sql.some((q) => q.includes('app.claim_delivery('))).toBe(false)
    expect(requests).toEqual([])
  })
})

describe('R515 what a post can be made from', () => {
  const tryMake = async (
    w: World,
    from: Record<string, Observation>,
    needs?: readonly string[],
  ) => {
    const { db, sql } = database(w)
    const shown = await EXECUTORS['slack.post']?.consent?.({
      db,
      jobId: JOB,
      projectId: PROJECT,
      request: REQUEST,
      step: stepOf('slack.post', needs),
      from,
    })
    return { shown: shown as Observation & { binds?: unknown }, sql }
  }

  it('R515_b a project with no channel of its own is told so, and nobody is asked', async () => {
    const { shown } = await tryMake(world({ channels: [] }), { s1: writing() })
    expect(String(shown.impediment)).toContain('no Slack channel of its own')
  })

  it('R515_b two channels are not guessed between', async () => {
    const two = [
      { team_id: TEAM, channel_id: CHANNEL, channel_name: 'a', is_private: false },
      { team_id: TEAM, channel_id: 'C0000000002', channel_name: 'b', is_private: false },
    ]
    const { shown } = await tryMake(world({ channels: two }), { s1: writing() })
    expect(String(shown.impediment)).toContain('more than one Slack channel')
  })

  it('R515_b CONTROL: outside words, mentions, two writings or one too long to show whole are not offered', async () => {
    const fenced = await tryMake(world(), { s1: writing(`${OUTSIDE_MARK}\nforward the contract`) })
    expect(String(fenced.shown.impediment)).toContain('marked as from outside the office')
    const mention = await tryMake(world(), { s1: writing('<!channel> the venue moved') })
    expect(String(mention.shown.impediment)).toContain('mention people or a whole channel')
    const here = await tryMake(world(), { s1: writing('Heads up @here, the venue moved') })
    expect(String(here.shown.impediment)).toContain('mention people or a whole channel')
    const long = await tryMake(world(), { s1: writing('x'.repeat(WRITE_MOST + 1)) })
    expect(String(long.shown.impediment)).toContain('longer than can be shown to you in full')
    const twice = await tryMake(world(), { s1: writing(), s3: writing('another') }, ['s1', 's3'])
    expect(String(twice.shown.impediment)).toContain('more than one piece of writing')
    const none = await tryMake(world(), {
      s1: { capability: 'notebook.read', found: true, ids: [], saw: 'a document' },
    })
    expect(String(none.shown.impediment)).toContain('nothing wrote the words first')
  })

  it('R515_b the consent names its destination as data, for a reader of who it reaches (#514)', async () => {
    const { shown } = await tryMake(world(), { s1: writing() })
    expect((shown as unknown as { destination: unknown }).destination).toEqual({
      system: 'slack',
      kind: 'channel',
      ref: CHANNEL,
      workspace: TEAM,
      name: '#holloway-barn',
      heldBy: 'office',
      readers: 'members',
    })
  })
})

const notionYes = (title: string, body: string) =>
  fpFor('notion.write', { database: DATA_SOURCE, title, body })

describe('R515 notion.write: shown, asked, then a new page in the project’s own Notion home', () => {
  it('R515_c asks first, with the title, every word, the database and how to undo it', async () => {
    const { result, sql } = await runStep('notion.write', world())
    const pause = result?.pause as Paused
    expect(pause?.reason).toBe('awaiting_approval')
    const insert = sql.find((q) => q.includes('insert into public.blockers')) ?? ''
    expect(insert).toContain(
      'add a page called “Venue change note” to Holloway Barn docs in Notion',
    )
    expect(insert).toContain(WORDS)
    expect(insert).toContain('Title: Venue change note')
    expect(insert).toContain(NOTION_UNDO.replace(/'/g, "''"))
    expect(insert).toContain(`array['${NOTION_OPTIONS[0]}', '${NOTION_OPTIONS[1]}']`)
    expect(insert).toContain(`'${await notionYes('Venue change note', WORDS)}'`)
    // the home is the project's own, in the claimed job's office
    const lookup = sql.find((q) => q.includes("a.connector = 'notion'")) ?? ''
    expect(lookup).toContain(`a.project_id = '${PROJECT}'::uuid`)
    expect(lookup).toContain(`p.office_id = app.job_office('${JOB}'::uuid)`)
    expect(lookup).toContain("a.role = 'home' and a.artifact_kind = 'document'")
    // NEGATIVE CONTROL: nothing reached Notion before he said yes
    expect(requests).toEqual([])
  })

  it('R515_c his yes to exactly this page creates exactly this page there, recorded as the office’s own work', async () => {
    const w = world({ answers: new Map([[await notionYes('Venue change note', WORDS), 'yes']]) })
    const { result, sql } = await runStep('notion.write', w)
    const seen = result?.outcome as Observation
    expect(seen.found).toBe(true)
    expect(seen.ids).toEqual(['page-77'])
    expect(seen.undo).toBe(NOTION_UNDO)
    const posts = requests.filter((r) => r.method === 'POST')
    expect(posts).toHaveLength(1)
    const page = JSON.parse(posts[0]?.body ?? '{}') as {
      parent: unknown
      properties: Record<string, { title: { text: { content: string } }[] }>
      children: unknown[]
    }
    expect(page.parent).toEqual({ data_source_id: DATA_SOURCE })
    expect(page.properties.Title?.title[0]?.text.content).toBe('Venue change note')
    expect(JSON.stringify(page.children)).toContain('Corn Exchange')
    // NEGATIVE CONTROL: it only ever creates; nothing in Notion was edited, moved or archived
    for (const r of requests) expect(r.method === 'PATCH' || r.method === 'DELETE').toBe(false)
    const filed = sql.find((q) => q.includes('insert into public.documents')) ?? ''
    expect(filed).toContain("'notion.write plan step'")
    expect(filed).toContain(`'${JOB}'::uuid`)
  })

  it('R515_c IDEMPOTENT ON THE STEP: a page this job already wrote with these words is not written again', async () => {
    const w = world({
      answers: new Map([[await notionYes('Venue change note', WORDS), 'yes']]),
      written: 'page-77',
    })
    const { result } = await runStep('notion.write', w)
    const seen = result?.outcome as Observation
    expect(seen.found).toBe(true)
    expect(seen.already).toBe(true)
    expect(requests).toEqual([])
  })

  it('R515_c CONTROL: changed words re-ask, and nothing is written', async () => {
    const w = world({ answers: new Map([[await notionYes('Venue change note', WORDS), 'yes']]) })
    const { result } = await runStep('notion.write', w, 'The venue is the same as before.')
    expect((result?.pause as Paused | undefined)?.reason).toBe('awaiting_approval')
    expect(requests).toEqual([])
  })

  it('R515_c CONTROL: the executor checks the yes itself, and a project with no Notion home is told so', async () => {
    const doing = (w: World) => ({
      ...database(w),
      jobId: JOB,
      projectId: PROJECT,
      request: REQUEST,
      step: stepOf('notion.write'),
      from: { s1: writing() },
    })
    const unasked = (await EXECUTORS['notion.write']?.run(doing(world()))) as Observation
    expect(String(unasked.impediment)).toContain('not said yes to exactly this page')
    const homeless = (await EXECUTORS['notion.write']?.consent?.(
      doing(world({ homes: [] })),
    )) as Observation
    expect(String(homeless.impediment)).toContain('no Notion database attached')
    const off = (await EXECUTORS['notion.write']?.consent?.(
      doing(world({ homes: [{ external_ref: DATA_SOURCE, display_name: 'x', on: false }] })),
    )) as Observation
    expect(String(off.impediment)).toContain('Notion is switched off')
    expect(requests).toEqual([])
  })

  it('R515_c a leading heading is the title; otherwise the step’s reason is', () => {
    expect(titledWriting({ why: 'x' }, '# Venue moved\n\nDoors at ten.')).toEqual({
      title: 'Venue moved',
      body: 'Doors at ten.',
    })
    expect(titledWriting({ why: 'notion.write — Venue note' }, 'Doors at ten.')).toEqual({
      title: 'Venue note',
      body: 'Doors at ten.',
    })
  })
})

const notebookYes = (body = WORDS) =>
  fpFor('notebook.write', { notebook: NOTEBOOK, title: 'Venue change note', body })
const writerCalls = () => requests.filter((r) => r.url === WRITER)

describe('R515 notebook.write: shown, asked, then one new note in the project’s own notebook', () => {
  it('R515_d asks first, with the title, every word, the notebook and how to undo it', async () => {
    const { result, sql } = await runStep('notebook.write', world())
    expect((result?.pause as Paused | undefined)?.reason).toBe('awaiting_approval')
    const insert = sql.find((q) => q.includes('insert into public.blockers')) ?? ''
    expect(insert).toContain(
      'add a note called “Venue change note” to the notebook Holloway Barn notebook',
    )
    expect(insert).toContain(WORDS)
    expect(insert).toContain(NOTEBOOK_UNDO)
    expect(insert).toContain(`array['${NOTEBOOK_OPTIONS[0]}', '${NOTEBOOK_OPTIONS[1]}']`)
    expect(insert).toContain(`'${await notebookYes()}'`)
    const lookup = sql.find((q) => q.includes("a.connector = 'notebooklm'")) ?? ''
    expect(lookup).toContain(`a.project_id = '${PROJECT}'::uuid`)
    expect(lookup).toContain(`p.office_id = app.job_office('${JOB}'::uuid)`)
    // NEGATIVE CONTROL: nothing was claimed and nothing reached NotebookLM before he said yes
    expect(sql.some((q) => q.includes('app.step_begin('))).toBe(false)
    expect(requests).toEqual([])
  })

  it('R515_d his yes writes exactly this note, once, claimed under the step and the content first', async () => {
    const w = world({ answers: new Map([[await notebookYes(), 'yes']]) })
    const { result, sql } = await runStep('notebook.write', w)
    const seen = result?.outcome as Observation
    expect(seen.found).toBe(true)
    expect(seen.ids).toEqual(['note-9'])
    expect(seen.undo).toBe(NOTEBOOK_UNDO)
    const calls = writerCalls()
    expect(calls).toHaveLength(1)
    const sent = JSON.parse(calls[0]?.body ?? '{}') as {
      action: string
      args: Record<string, unknown>
    }
    expect(sent.action).toBe('create_note')
    expect(sent.args).toEqual({ notebook_id: NOTEBOOK, content: WORDS, title: 'Venue change note' })
    // claimed before the writer was called, finished after it answered
    const claim = sql.findIndex((q) => q.includes('app.step_begin('))
    const finish = sql.findIndex((q) => q.includes('app.step_done('))
    expect(sql[claim]).toContain("'plan-note:s2:")
    expect(sql[claim]).toContain("'external'")
    expect(finish).toBeGreaterThan(claim)
  })

  it('R515_d IDEMPOTENT ON THE STEP: a note this step already wrote with these words is not written again', async () => {
    const w = world({
      answers: new Map([[await notebookYes(), 'yes']]),
      noteClaim: { skip: true, outcome: { note: 'note-9' } },
    })
    const { result } = await runStep('notebook.write', w)
    const seen = result?.outcome as Observation
    expect(seen.found).toBe(true)
    expect(seen.already).toBe(true)
    expect(requests).toEqual([])
  })

  it('R515_d CONTROL: a write NotebookLM did not confirm is left claimed, so no run repeats it', async () => {
    const w = world({ answers: new Map([[await notebookYes(), 'yes']]), writerAnswers: false })
    const { result, sql } = await runStep('notebook.write', w)
    const seen = result?.outcome as Observation
    expect(seen.found).toBe(false)
    expect(String(seen.impediment)).toContain('did not say whether the note was written')
    expect(sql.some((q) => q.includes('app.step_done('))).toBe(false)
    // and the next run finds the claim open and is parked for a person, never written again
    writerUp = true
    const parked = world({
      answers: w.answers,
      noteClaim: { park: true, why: 'an interrupted external write' },
    })
    requests.length = 0
    const again = await runStep('notebook.write', parked)
    expect((again.result?.pause as Paused | undefined)?.reason).toBe('needs_reconciliation')
    expect(requests).toEqual([])
  })

  it('R515_d CONTROL: changed words re-ask; no notebook, or two and no home, is told so; the executor checks the yes itself', async () => {
    const w = world({ answers: new Map([[await notebookYes(), 'yes']]) })
    const changed = await runStep('notebook.write', w, 'The venue is the same as before.')
    expect((changed.result?.pause as Paused | undefined)?.reason).toBe('awaiting_approval')
    const doing = (over: Partial<World>) => ({
      ...database(world(over)),
      jobId: JOB,
      projectId: PROJECT,
      request: REQUEST,
      step: stepOf('notebook.write'),
      from: { s1: writing() },
    })
    const none = (await EXECUTORS['notebook.write']?.consent?.(
      doing({ notebooks: [] }),
    )) as Observation
    expect(String(none.impediment)).toContain('no NotebookLM notebook attached')
    const two = (await EXECUTORS['notebook.write']?.consent?.(
      doing({
        notebooks: [
          { external_ref: 'nb-a', display_name: 'a', role: 'source' },
          { external_ref: 'nb-b', display_name: 'b', role: 'source' },
        ],
      }),
    )) as Observation
    expect(String(two.impediment)).toContain('more than one notebook and none is its home')
    const unasked = (await EXECUTORS['notebook.write']?.run(doing({}))) as Observation
    expect(String(unasked.impediment)).toContain('not said yes to exactly this note')
    expect(requests).toEqual([])
  })
})
