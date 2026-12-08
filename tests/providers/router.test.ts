import { describe, expect, it, vi } from 'vitest'
import type { SqlExecutor, SqlResult } from '../../src/db/executor.ts'
import { PaidCallPreventedError } from '../../src/providers/guards.ts'
import {
  EmptyCompletionError,
  NoUsableModelError,
  ProviderRouter,
  ProviderUnavailableError,
} from '../../src/providers/router.ts'

/** Answers only the queries the router issues; records everything. */
class FakeDb implements SqlExecutor {
  readonly kind = 'fake'
  readonly statements: string[] = []

  constructor(
    private readonly models: Record<string, unknown>[],
    private readonly available = true,
  ) {}

  async execute(sql: string): Promise<SqlResult> {
    this.statements.push(sql)
    /*
      #127 (0394) moved the allow-list behind `app.model_order`, which returns
      it already ordered and carrying the reason for each row. Matched on the
      function name rather than on `usable_models`, which the router no longer
      mentions — a double that keys on text the code has stopped saying returns
      an empty list and every test fails as "no usable model".
    */
    if (sql.includes('app.model_order(')) return { rows: this.models }
    if (sql.includes('provider_available')) return { rows: [{ ok: this.available }] }
    return { rows: [] }
  }

  calls(fragment: string): string[] {
    return this.statements.filter((s) => s.includes(fragment))
  }
}

const model = (id: string, prompt = '0', completion = '0'): Record<string, unknown> => ({
  provider: 'openrouter',
  model_id: id,
  pricing_prompt: prompt,
  pricing_completion: completion,
  base_url: 'https://openrouter.ai/api/v1',
  free_only: true,
  secret_ref: null,
  // What `app.model_order` says about this row. The router carries `why` into
  // the trace, so a double that omitted it would exercise the ordering and
  // never the explaining.
  standing: 'unproven',
  why: `no record yet for (unattributed) (0 of 20 calls needed)`,
})

const ok = (cost: number | null = 0, content = 'hello'): typeof fetch =>
  vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          model: 'minimax/minimax-m3:free',
          choices: [{ message: { content } }],
          usage: { cost, prompt_tokens: 3, completion_tokens: 2 },
        }),
        { status: 200 },
      ),
  ) as unknown as typeof fetch

const MESSAGES = [{ role: 'user', content: 'hi' }] as const

describe('the happy path', () => {
  it('completes and reports zero cost', async () => {
    const db = new FakeDb([model('minimax/minimax-m3:free')])
    const router = new ProviderRouter(db, 'key', ok())
    const result = await router.complete({ messages: MESSAGES })

    expect(result.content).toBe('hello')
    expect(result.cost).toBe(0)
    expect(result.promptTokens).toBe(3)
  })

  it('picks the highest-priority usable model when none is named', async () => {
    // No "default model" constant exists: §4 requires model identifiers to be
    // configuration, and here they are measurement.
    const db = new FakeDb([model('first/one:free'), model('second/two:free')])
    const fetchImpl = ok()
    await new ProviderRouter(db, 'key', fetchImpl).complete({ messages: MESSAGES })

    const body = JSON.parse((vi.mocked(fetchImpl).mock.calls[0]?.[1]?.body ?? '{}') as string)
    expect(body.model).toBe('first/one:free')
  })

  it('sends the forced guards on every request', async () => {
    const db = new FakeDb([model('minimax/minimax-m3:free')])
    const fetchImpl = ok()
    await new ProviderRouter(db, 'key', fetchImpl).complete({ messages: MESSAGES })

    const body = JSON.parse((vi.mocked(fetchImpl).mock.calls[0]?.[1]?.body ?? '{}') as string)
    expect(body.provider).toEqual({
      allow_fallbacks: false,
      data_collection: 'deny',
      max_price: { prompt: 0, completion: 0, request: 0, image: 0 },
    })
  })

  it('records provider success', async () => {
    const db = new FakeDb([model('minimax/minimax-m3:free')])
    await new ProviderRouter(db, 'key', ok()).complete({ messages: MESSAGES })
    expect(db.calls('record_provider_success')).toHaveLength(1)
  })
})

describe('layer 3 — an unmeasured model cannot be reached', () => {
  it('refuses a model absent from usable_models', async () => {
    const db = new FakeDb([model('minimax/minimax-m3:free')])
    const fetchImpl = ok()
    const router = new ProviderRouter(db, 'key', fetchImpl)

    await expect(router.complete({ messages: MESSAGES, model: 'openai/gpt-4o' })).rejects.toThrow(
      PaidCallPreventedError,
    )
    // The point: no request was made at all.
    expect(vi.mocked(fetchImpl)).not.toHaveBeenCalled()
  })

  it('refuses openrouter/auto even if the view somehow returned it', async () => {
    const db = new FakeDb([model('openrouter/auto')])
    const fetchImpl = ok()
    await expect(
      new ProviderRouter(db, 'key', fetchImpl).complete({
        messages: MESSAGES,
        model: 'openrouter/auto',
      }),
    ).rejects.toThrow(/dynamically priced/)
    expect(vi.mocked(fetchImpl)).not.toHaveBeenCalled()
  })

  it('raises a distinct, actionable error when nothing is usable', async () => {
    // §11: when free resources are insufficient, queue non-urgent work — which
    // needs a distinguishable error, not a generic failure.
    const db = new FakeDb([])
    await expect(
      new ProviderRouter(db, 'key', ok()).complete({ messages: MESSAGES }),
    ).rejects.toThrow(NoUsableModelError)
  })
})

describe('layer 4 — a charged response is a defect, not an expense', () => {
  it('throws when the response reports a cost', async () => {
    const db = new FakeDb([model('minimax/minimax-m3:free')])
    await expect(
      new ProviderRouter(db, 'key', ok(0.0001)).complete({ messages: MESSAGES }),
    ).rejects.toThrow(/an earlier layer was bypassed/)
  })

  it('trips the breaker when that happens', async () => {
    const db = new FakeDb([model('minimax/minimax-m3:free')])
    await new ProviderRouter(db, 'key', ok(0.0001)).complete({ messages: MESSAGES }).catch(() => {})
    expect(db.calls('record_provider_failure')).toHaveLength(1)
    expect(db.calls('record_provider_success')).toHaveLength(0)
  })

  it('throws when the provider reports no cost at all', async () => {
    const db = new FakeDb([model('minimax/minimax-m3:free')])
    await expect(
      new ProviderRouter(db, 'key', ok(null)).complete({ messages: MESSAGES }),
    ).rejects.toThrow(/cannot be verified as within budget/)
  })
})

describe('circuit breaker', () => {
  it('refuses before calling when the breaker is open', async () => {
    const db = new FakeDb([model('minimax/minimax-m3:free')], false)
    const fetchImpl = ok()
    await expect(
      new ProviderRouter(db, 'key', fetchImpl).complete({ messages: MESSAGES }),
    ).rejects.toThrow(ProviderUnavailableError)
    expect(vi.mocked(fetchImpl)).not.toHaveBeenCalled()
  })

  it('records a failure when the provider returns an error', async () => {
    const db = new FakeDb([model('minimax/minimax-m3:free')])
    const failing = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { code: 429, message: 'rate limited' } }), {
          status: 429,
        }),
    ) as unknown as typeof fetch

    await expect(
      new ProviderRouter(db, 'key', failing).complete({ messages: MESSAGES }),
    ).rejects.toThrow(/refused/)
    expect(db.calls('record_provider_failure')).toHaveLength(1)
  })

  it('records a failure when the transport throws', async () => {
    const db = new FakeDb([model('minimax/minimax-m3:free')])
    const throwing = vi.fn(async () => {
      throw new Error('ECONNRESET')
    }) as unknown as typeof fetch

    await expect(
      new ProviderRouter(db, 'key', throwing).complete({ messages: MESSAGES }),
    ).rejects.toThrow('ECONNRESET')
    expect(db.calls('record_provider_failure')).toHaveLength(1)
  })
})

describe('§15 — secrets never reach stored error text', () => {
  // Fabricated token SHAPES, which is the whole point: redaction must be
  // tested against something that looks real. None is a credential. The
  // per-line markers are needed because the exemption covers only the line it
  // is on and the one after — deliberately narrow, so a marker cannot silently
  // blanket a whole file.
  it.each([
    // secret-scan:allow-shape
    ['xoxb-1234567890-abcdefghij', 'a Slack token'],
    // secret-scan:allow-shape
    ['sk-proj-abcdefghijklmnop', 'an OpenAI key'],
    // secret-scan:allow-shape
    ['sbp_0123456789abcdef0123', 'a Supabase token'],
    // secret-scan:allow-shape
    ['Bearer someverylongsecretvalue', 'an Authorization header'],
  ])('redacts %s from a provider error (%s)', async (secret) => {
    const db = new FakeDb([model('minimax/minimax-m3:free')])
    const leaking = vi.fn(async () => {
      throw new Error(`connect failed for https://x/y?auth=${secret}`)
    }) as unknown as typeof fetch

    await new ProviderRouter(db, 'key', leaking).complete({ messages: MESSAGES }).catch(() => {})

    const recorded = db.calls('record_provider_failure').join('\n')
    /*
      `[redacted:` rather than `[REDACTED]`: the four patterns that used to live
      inline in `recordFailure` are now the shared list in
      `src/text/secrets.ts`, which names the family it caught so a redacted log
      line still says what KIND of credential was there.

      The second assertion is the one that matters and is unchanged.
    */
    expect(recorded).toContain('[redacted:')
    expect(recorded).not.toContain(secret)
  })
})

describe('an empty completion is an explicit failure, not an empty string', () => {
  // Every free model on this tier is a reasoning model, and reasoning tokens
  // come out of the same completion budget. Measured: max_tokens 8 spent all
  // eight on reasoning and returned content: null.
  const reasoningOnly = (): typeof fetch =>
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            model: 'cohere/north-mini-code:free',
            choices: [
              { finish_reason: 'length', message: { content: null, reasoning: 'thinking…' } },
            ],
            usage: {
              cost: 0,
              prompt_tokens: 7,
              completion_tokens: 8,
              completion_tokens_details: { reasoning_tokens: 8 },
            },
          }),
          { status: 200 },
        ),
    ) as unknown as typeof fetch

  it('throws rather than returning empty content', async () => {
    const db = new FakeDb([model('cohere/north-mini-code:free')])
    await expect(
      new ProviderRouter(db, 'key', reasoningOnly()).complete({ messages: MESSAGES, maxTokens: 8 }),
    ).rejects.toThrow(EmptyCompletionError)
  })

  it('names the reasoning budget as the cause, so the fix is obvious', async () => {
    const db = new FakeDb([model('cohere/north-mini-code:free')])
    await expect(
      new ProviderRouter(db, 'key', reasoningOnly()).complete({ messages: MESSAGES, maxTokens: 8 }),
    ).rejects.toThrow(/8 tokens spent on reasoning — raise maxTokens/)
  })

  it('does NOT trip the breaker — the provider did its job', async () => {
    const db = new FakeDb([model('cohere/north-mini-code:free')])
    await new ProviderRouter(db, 'key', reasoningOnly())
      .complete({ messages: MESSAGES, maxTokens: 8 })
      .catch(() => {})
    expect(db.calls('record_provider_failure')).toHaveLength(0)
    expect(db.calls('record_provider_success')).toHaveLength(1)
  })

  it('treats whitespace-only content as empty', async () => {
    const db = new FakeDb([model('minimax/minimax-m3:free')])
    await expect(
      new ProviderRouter(db, 'key', ok(0, '   \n  ')).complete({ messages: MESSAGES }),
    ).rejects.toThrow(EmptyCompletionError)
  })

  it('never carries chain-of-thought into the result (§6)', async () => {
    // The response type has no `reasoning` field at all, so there is nothing to
    // forward by accident. This asserts the contract holds end to end.
    const db = new FakeDb([model('minimax/minimax-m3:free')])
    const withReasoning = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            model: 'minimax/minimax-m3:free',
            choices: [
              {
                finish_reason: 'stop',
                message: { content: 'ready', reasoning: 'SECRET CHAIN OF THOUGHT' },
              },
            ],
            usage: { cost: 0, prompt_tokens: 3, completion_tokens: 1 },
          }),
          { status: 200 },
        ),
    ) as unknown as typeof fetch

    const result = await new ProviderRouter(db, 'key', withReasoning).complete({
      messages: MESSAGES,
    })
    expect(JSON.stringify(result)).not.toContain('SECRET CHAIN OF THOUGHT')
    expect(Object.keys(result)).not.toContain('reasoning')
  })
})

/**
 * A fetch that answers each call from a queue of scripted responses.
 *
 * At module scope rather than inside one describe: #127's ordering tests need
 * the same two helpers, and a second copy of a test double is a second thing
 * to keep in step.
 */
const scripted = (
  responses: readonly (() => Response)[],
): { impl: typeof fetch; bodies: () => Record<string, unknown>[] } => {
  const seen: Record<string, unknown>[] = []
  let i = 0
  const impl = vi.fn(async (_url: string, init: { body: string }) => {
    seen.push(JSON.parse(init.body) as Record<string, unknown>)
    const make = responses[Math.min(i, responses.length - 1)]
    i += 1
    return (make as () => Response)()
  }) as unknown as typeof fetch
  return { impl, bodies: () => seen }
}

const answered = (model: string): Response =>
  new Response(
    JSON.stringify({
      model,
      choices: [{ message: { content: 'the answer' } }],
      usage: { cost: 0, prompt_tokens: 3, completion_tokens: 2 },
    }),
    { status: 200 },
  )

describe('failover — a rate-limited free model is normal, not fatal', () => {
  const rateLimited = (): Response =>
    new Response(JSON.stringify({ error: { code: 429, message: 'rate-limited upstream' } }), {
      status: 200,
    })
  const emptyReply = (model: string): Response =>
    new Response(
      JSON.stringify({
        model,
        choices: [{ message: { content: '' }, finish_reason: 'length' }],
        usage: { cost: 0, prompt_tokens: 3, completion_tokens: 0 },
      }),
      { status: 200 },
    )

  it('moves to the next model when the first is rate-limited', async () => {
    const db = new FakeDb([model('first/one:free'), model('second/two:free')])
    const { impl, bodies } = scripted([rateLimited, () => answered('second/two:free')])
    const result = await new ProviderRouter(db, 'k', impl).complete({ messages: MESSAGES })

    expect(result.content).toBe('the answer')
    expect(result.model).toBe('second/two:free')
    // The models tried, in the priority order measurement produced — and each
    // tried exactly once. A rate limit means wait, so re-asking the same model
    // is how a temporary limit becomes a longer one.
    expect(bodies().map((b) => b.model)).toEqual(['first/one:free', 'second/two:free'])
  })

  it('fails over on an empty completion too', async () => {
    const db = new FakeDb([model('first/one:free'), model('second/two:free')])
    const { impl } = scripted([
      () => emptyReply('first/one:free'),
      () => answered('second/two:free'),
    ])
    const result = await new ProviderRouter(db, 'k', impl).complete({ messages: MESSAGES })
    expect(result.model).toBe('second/two:free')
  })

  it('records every attempt, failures included (§11)', async () => {
    const db = new FakeDb([model('first/one:free'), model('second/two:free')])
    const { impl } = scripted([rateLimited, () => answered('second/two:free')])
    await new ProviderRouter(db, 'k', impl).complete({ messages: MESSAGES })
    // Two usage rows: one rate_limited, one ok. A failover that only recorded
    // the success would make the free tier look healthier than it is, and §11
    // exists so spend and behaviour are both measured rather than assumed.
    const usage = db.calls('record_inference_usage').concat(db.calls('inference_usage'))
    expect(usage.length).toBeGreaterThanOrEqual(2)
  })

  it('attributes the usage row to the job, not just to the thread', async () => {
    // The defect this pins: `account()` took a correlation id and nothing
    // else, so every row the worker ever wrote had a null `job_id`. 49 rows
    // out of 172 in production had one, and all 49 came from two avatar
    // scripts filling it in by hand.
    //
    // A correlation id cannot stand in for it. One correlation id covers a
    // parent job and every child it spawns, so "the job with that correlation
    // id" is not a job — which is why cost per outcome needs this column and
    // could not be computed from what was there.
    const db = new FakeDb([model('first/one:free')])
    const { impl } = scripted([() => answered('first/one:free')])
    const jobId = '11111111-2222-3333-4444-555555555555'
    const correlationId = '99999999-8888-7777-6666-555555555555'
    await new ProviderRouter(db, 'k', impl).complete({ messages: MESSAGES, jobId, correlationId })

    const usage = db.calls('inference_usage')
    expect(usage.length).toBeGreaterThanOrEqual(1)
    const insert = usage.join('\n')
    expect(insert).toContain(jobId)
    expect(insert).toContain(correlationId)
  })

  it('leaves job_id null rather than inventing one when the caller has no job', async () => {
    // A generated uuid here would be worse than a null: it would look like an
    // attribution and join to nothing, and the coverage figure on the cost
    // page — which is the thing that tells Grant how much to trust the
    // number — would read 100% while being entirely wrong.
    const db = new FakeDb([model('first/one:free')])
    const { impl } = scripted([() => answered('first/one:free')])
    await new ProviderRouter(db, 'k', impl).complete({ messages: MESSAGES })
    const insert = db.calls('inference_usage').join('\n')
    expect(insert).toContain('null::uuid')
  })

  it('stops after the attempt budget rather than walking the whole registry', async () => {
    const db = new FakeDb([
      model('a/one:free'),
      model('b/two:free'),
      model('c/three:free'),
      model('d/four:free'),
      model('e/five:free'),
    ])
    const { impl, bodies } = scripted([rateLimited])
    await expect(
      new ProviderRouter(db, 'k', impl).complete({ messages: MESSAGES }),
    ).rejects.toThrow(/all 4 candidate model\(s\) failed/)
    // M1: four, the documented chain depth (it was three, which left the free tier unreachable).
    expect(bodies()).toHaveLength(4)
  })

  it('names every model it tried, because "inference failed" is not actionable', async () => {
    const db = new FakeDb([model('a/one:free'), model('b/two:free')])
    const { impl } = scripted([rateLimited])
    const error: Error = await new ProviderRouter(db, 'k', impl)
      .complete({ messages: MESSAGES })
      .then(() => new Error('it resolved, which it must not'))
      .catch((e: unknown) => e as Error)
    expect(error.message).toContain('a/one:free')
    expect(error.message).toContain('b/two:free')
    expect(error.message).toContain('429')
  })

  it('does not wrap a lone failure — one candidate is not a failover', async () => {
    // Wrapping here would cost every caller the ability to tell an empty
    // completion from a rate limit, in exchange for no information at all.
    const db = new FakeDb([model('only/one:free')])
    const { impl } = scripted([() => emptyReply('only/one:free')])
    await expect(
      new ProviderRouter(db, 'k', impl).complete({ messages: MESSAGES }),
    ).rejects.toBeInstanceOf(EmptyCompletionError)
  })

  it('honours a caller-named model exactly, and never substitutes another', async () => {
    // Silently answering with a different model would make the recorded
    // provenance a lie, and provenance is the thing §10 will not compromise.
    const db = new FakeDb([model('first/one:free'), model('second/two:free')])
    const { impl, bodies } = scripted([rateLimited])
    await expect(
      new ProviderRouter(db, 'k', impl).complete({
        messages: MESSAGES,
        model: 'second/two:free',
      }),
    ).rejects.toThrow(/refused/)
    expect(bodies().map((b) => b.model)).toEqual(['second/two:free'])
  })

  it('does NOT fail over when a response was charged for', async () => {
    // §11's whole point. A model that charged us is a defect in the
    // allow-list; moving to the next model would hide it behind a success.
    const db = new FakeDb([model('first/one:free'), model('second/two:free')])
    const { impl, bodies } = scripted([
      () =>
        new Response(
          JSON.stringify({
            model: 'first/one:free',
            choices: [{ message: { content: 'hi' } }],
            usage: { cost: 0.02, prompt_tokens: 3, completion_tokens: 2 },
          }),
          { status: 200 },
        ),
    ])
    await expect(
      new ProviderRouter(db, 'k', impl).complete({ messages: MESSAGES }),
    ).rejects.toBeInstanceOf(PaidCallPreventedError)
    expect(bodies()).toHaveLength(1)
  })

  it('does NOT fail over when the breaker is open — that is about the provider', async () => {
    const db = new FakeDb([model('first/one:free'), model('second/two:free')], false)
    const { impl, bodies } = scripted([() => answered('first/one:free')])
    await expect(
      new ProviderRouter(db, 'k', impl).complete({ messages: MESSAGES }),
    ).rejects.toBeInstanceOf(ProviderUnavailableError)
    expect(bodies()).toHaveLength(0)
  })
})

describe('#127 — the order is measured, taken as given, and explained', () => {
  /*
    The failure this guards against is specific and has happened here before:
    a list assembled twice, disagreeing. `loadAllowList` used to restate the
    view's ORDER BY because a view's ordering does not survive being selected
    from — and when `model_priority` was added to one copy and not the other,
    the first real paid request went to three free models instead.

    `app.model_order` now returns the list already ordered, so the router must
    take that order and must not re-derive it. Asserted by handing it an order
    that no sort the router could invent would produce: reverse-alphabetical,
    with the alphabetically-first model last.
  */
  it('tries models in the order the database returned, not one of its own', async () => {
    const db = new FakeDb([
      model('zebra/last:free'),
      model('alpha/first:free'),
      model('middle/one:free'),
    ])
    const { impl, bodies } = scripted([
      () => new Response(JSON.stringify({ error: { message: 'rate limited' } }), { status: 429 }),
      () => answered('alpha/first:free'),
    ])
    const result = await new ProviderRouter(db, 'k', impl).complete({ messages: MESSAGES })
    expect(result.model).toBe('alpha/first:free')
    expect(bodies().map((b) => (b as { model: string }).model)).toEqual([
      'zebra/last:free',
      'alpha/first:free',
    ])
  })

  /*
    #127's last acceptance criterion: the router explains its choice in the
    trace. Written from the same row the order came from, so the explanation
    cannot drift from the decision it explains.
  */
  it('records which model answered and on what evidence', async () => {
    const db = new FakeDb([model('first/one:free')])
    const { impl } = scripted([() => answered('first/one:free')])
    await new ProviderRouter(db, 'k', impl).complete({
      messages: MESSAGES,
      jobId: '11111111-1111-1111-1111-111111111111',
    })
    const traced = db.calls('job_trace_add')
    expect(traced).toHaveLength(1)
    expect(traced[0]).toContain('decision')
    expect(traced[0]).toContain('first/one:free')
    expect(traced[0]).toContain('no record yet')
  })

  /*
    And a call with no job writes nothing. `job_traces.job_id` is a foreign key
    to `jobs`, so a trace for a call that belongs to no job could not be stored
    even if it were wanted — and a write that always fails is the shape of a
    feature nobody notices is broken.
  */
  it('writes no trace for a call that belongs to no job', async () => {
    const db = new FakeDb([model('first/one:free')])
    const { impl } = scripted([() => answered('first/one:free')])
    await new ProviderRouter(db, 'k', impl).complete({ messages: MESSAGES })
    expect(db.calls('job_trace_add')).toHaveLength(0)
  })

  /*
    The kind is still read from the job rather than passed in, so nobody can pass the wrong one. Since QA F24 (8 December) it is
    read in its own one-row statement (about a millisecond) so the ranking, which costs the database about half a second, can be
    shared by every job of that kind. The ranking is asked for that kind by name.
  */
  it('asks for the record of the job kind, read from the job', async () => {
    const db = new FakeDb([model('first/one:free')])
    const { impl } = scripted([() => answered('first/one:free')])
    await new ProviderRouter(db, 'k', impl).complete({
      messages: MESSAGES,
      jobId: '11111111-1111-1111-1111-111111111111',
    })
    const kind = db.calls('select j.kind from public.jobs j')
    expect(kind).toHaveLength(1)
    expect(kind[0]).toContain("'11111111-1111-1111-1111-111111111111'::uuid")
    const asked = db.calls('app.model_order(')
    expect(asked).toHaveLength(1)
    // The fake has no such job, so the record's own name for unattributed calls is used.
    expect(asked[0]).toContain("app.model_order('(unattributed)')")
  })
})

describe('the ranked model list is read once per few seconds, not once per call (cowork round, 1 December)', () => {
  it('two calls a moment apart read the ranking once', async () => {
    const db = new FakeDb([model('minimax/minimax-m3:free')])
    const router = new ProviderRouter(db, 'key', ok())
    await router.complete({ messages: MESSAGES })
    await router.complete({ messages: MESSAGES })
    expect(db.calls('app.model_order(').length).toBe(1)
  })

  it('F24: routers on the same database share one read per job kind', async () => {
    const db = new FakeDb([model('minimax/minimax-m3:free')])
    await new ProviderRouter(db, 'key', ok()).complete({ messages: MESSAGES })
    await new ProviderRouter(db, 'key', ok()).complete({ messages: MESSAGES })
    expect(db.calls('app.model_order(').length).toBe(1)
  })

  it('F24: jobs that start together share one read rather than all missing at once', async () => {
    const db = new FakeDb([model('minimax/minimax-m3:free')])
    await Promise.all(
      [1, 2, 3].map((i) =>
        new ProviderRouter(db, 'key', ok()).complete({
          messages: MESSAGES,
          jobId: `0000000${String(i)}-1111-1111-1111-111111111111`,
        }),
      ),
    )
    expect(db.calls('app.model_order(').length).toBe(1)
  })

  it('F24: another database never answers from this one, and a different kind reads its own', async () => {
    const a = new FakeDb([model('minimax/minimax-m3:free')])
    const b = new FakeDb([model('minimax/minimax-m3:free')])
    await new ProviderRouter(a, 'key', ok()).complete({ messages: MESSAGES })
    await new ProviderRouter(b, 'key', ok()).complete({ messages: MESSAGES })
    expect(a.calls('app.model_order(').length).toBe(1)
    expect(b.calls('app.model_order(').length).toBe(1)

    class KindDb extends FakeDb {
      override async execute(sql: string): Promise<SqlResult> {
        if (sql.includes('select j.kind from public.jobs j'))
          return { rows: [{ kind: sql.includes("'22222222") ? 'research' : 'office.instruction' }] }
        return super.execute(sql)
      }
    }
    const k = new KindDb([model('minimax/minimax-m3:free')])
    await new ProviderRouter(k, 'key', ok()).complete({
      messages: MESSAGES,
      jobId: '22222222-1111-1111-1111-111111111111',
    })
    await new ProviderRouter(k, 'key', ok()).complete({
      messages: MESSAGES,
      jobId: '33333333-1111-1111-1111-111111111111',
    })
    const asked = k.calls('app.model_order(')
    expect(asked).toHaveLength(2)
    expect(asked.some((s) => s.includes("app.model_order('research')"))).toBe(true)
    expect(asked.some((s) => s.includes("app.model_order('office.instruction')"))).toBe(true)
  })

  it('F24: a failed read is not kept, so the next call asks again', async () => {
    let fail = true
    class FlakyDb extends FakeDb {
      override async execute(sql: string): Promise<SqlResult> {
        if (sql.includes('app.model_order(') && fail) {
          fail = false
          this.statements.push(sql)
          throw new Error('statement timeout')
        }
        return super.execute(sql)
      }
    }
    const db = new FlakyDb([model('minimax/minimax-m3:free')])
    await expect(
      new ProviderRouter(db, 'key', ok()).complete({ messages: MESSAGES }),
    ).rejects.toThrow()
    await new ProviderRouter(db, 'key', ok()).complete({ messages: MESSAGES })
    expect(db.calls('app.model_order(').length).toBe(2)
  })
})
