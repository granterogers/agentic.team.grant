/**
 * Poor specialist output and specialist disagreement, through the REAL worker (ADR-0100).
 *
 *   npx tsx scripts/isolated/specialist-answers.ts <replica-db>
 *
 * `docs/testing/capability-coverage.md`, "Routing and delegation": "Specialist DISAGREEMENT and poor specialist output
 * are not exercised." Here each specialist is a branch job of a real turn, run by the real `dequeue` and `runJob` (so
 * the real coherence gate judges every branch's output, and the real retry ceiling bounds every failure), and the fan-in
 * is the real `office.synthesise` handler over `app.fan_in_over`, `app.fan_in_ready` and `app.branch_outputs`. Only the
 * specialists' words and the synthesis model are scripted. No model is called.
 *
 *   S1  four specialists: one good, one whose provider times out on every attempt, one that claims an action nothing
 *       did, one that refuses. The two bad ones end `failed` within their attempts, the refusal completes, and the one
 *       reply names all three and why, delivers the good answer, and carries neither the refusal nor the claim.
 *   S2  two specialists who disagree (a yes and a no), and a synthesis model that silently picks one side: the reply
 *       that is written says they disagree, quotes both, says neither rests on firmer evidence, and the output row
 *       carries both positions in `contradictions`.
 *   S3  a specialist who contradicts the lead's own first reply (written by the lead job itself, through the worker):
 *       the reply says so before relaying her.
 *   S4  control: two good specialists who agree, and a good synthesis, which goes out as the model wrote it.
 */
import type { DeliveryService as _D } from '../../src/channels/delivery.ts'
import { synthesiseHandler } from '../../src/handlers/synthesise.ts'
import {
  dequeue,
  type Handler,
  type HandlerOutput,
  type Job,
  type Reviewer,
  runJob,
} from '../../src/jobs/worker.ts'
import type { ProviderRouter } from '../../src/providers/router.ts'
import { isolated } from './guard.ts'
import { realParent } from './real-telegram.ts'

void (null as unknown as _D | null)
const db = await isolated(process.argv[2] ?? 'specialist0100')
const one = async (sql: string) => (await db.execute(sql)).rows[0] as Record<string, unknown>
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const results: { what: string; ok: boolean }[] = []
const check = (what: string, ok: boolean, detail: string) => {
  results.push({ what, ok })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} - ${detail}`)
}
const json = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v) as Record<string, unknown>
const review: Reviewer = async () => ({ status: 'approved', notes: 'isolated proof' })
const notify = async () => ({ delivered: true, note: 'isolated: nothing is sent' })
const WORKER = 'specialists'
const OBJECTIVE =
  'Can we afford the new venue for the March launch, and do we have the staff to run it?'

const said = (body: string): HandlerOutput => ({
  body,
  confidence: 'medium',
  evidence: 'inferred',
  sources: [],
  contradictions: null,
  path: 'inference',
  model: 'isolated/specialist',
  announce: false,
})

/** One specialist's words: a branch kind of its own, so the proof decides exactly what each one says. */
const speaks = (kind: string, words: () => HandlerOutput): Handler =>
  ({ kind, reach: 'internal', handle: async () => words() }) as unknown as Handler

let modelCalls = 0
const modelSaying = (content: string): ProviderRouter =>
  ({
    complete: async () => {
      modelCalls += 1
      return { content, model: 'isolated/stand-in' }
    },
  }) as unknown as ProviderRouter

const stateOf = async (id: string) =>
  (await one(
    `select state::text as s, attempt, max_attempts from public.jobs where job_id = ${lit(id)}::uuid`,
  )) as { s: string; attempt: number; max_attempts: number }

/** Run one job to a terminal state through the real worker, every retry included; how many times it actually ran. */
const settle = async (id: string, kind: string, handlers: readonly Handler[]): Promise<number> => {
  let runs = 0
  for (let i = 0; i < 15; i += 1) {
    const s = await stateOf(id)
    if (['complete', 'failed', 'cancelled'].includes(s.s)) break
    // Only this job is claimable for its kind: leftovers of earlier scenarios wait.
    await db.execute(
      `update public.jobs set not_before = now() + interval '1 day'
        where kind = ${lit(kind)} and state in ('queued', 'retrying') and job_id <> ${lit(id)}::uuid`,
    )
    await db.execute(`update public.jobs set not_before = null where job_id = ${lit(id)}::uuid`)
    await db.execute('select app.requeue_retrying()').catch(() => undefined)
    const got = await dequeue(db, WORKER, false, false, [kind])
    if (got === null || got.jobId !== id) continue
    runs += 1
    await runJob(db, got as Job, handlers, review, notify)
  }
  return runs
}

/** A real turn, with each specialist a branch job of it and a synthesis registered over them. */
const team = async (agents: readonly { agent: string; kind: string }[]) => {
  const parent = await realParent(db)
  const branches: { agent: string; kind: string; job: string }[] = []
  for (const a of agents) {
    const job = String(
      (
        await one(`select app.enqueue_child(p_office => app.job_office(${lit(parent)}::uuid), p_parent => ${lit(parent)}::uuid,
            p_kind => ${lit(a.kind)}, p_payload => '{}'::jsonb, p_announce => false)::text as v`)
      ).v,
    ).match(/[0-9a-f-]{36}/)?.[0]
    if (job === undefined) throw new Error(`no branch job for ${a.agent}`)
    branches.push({ ...a, job })
  }
  const made = json(
    (
      await one(`select app.fan_in_over(app.job_office(${lit(parent)}::uuid), ${lit(parent)}::uuid, ${lit(OBJECTIVE)},
        ${lit(JSON.stringify(branches.map((b) => ({ agent: b.agent, job_id: b.job, purpose: `what ${b.agent} makes of it` }))))}::jsonb,
        'office.synthesise', app.now_utc() + interval '20 minutes') as v`)
    ).v,
  )
  const synth = String((made.synthesis_job ?? made.job_id ?? made.synthesis ?? made.job) as string)
  if (!/^[0-9a-f-]{36}$/.test(synth)) throw new Error(`no synthesis job: ${JSON.stringify(made)}`)
  return { parent, branches, synth }
}

/** The lead's own first reply, written by the lead job through the worker, so the synthesis can read it as it would. */
const leadReplies = async (parent: string, words: string): Promise<string> => {
  const kind = String(
    (await one(`select kind from public.jobs where job_id = ${lit(parent)}::uuid`)).kind,
  )
  await settle(parent, kind, [speaks(kind, () => said(words))])
  return (await stateOf(parent)).s
}

const synthesis = async (synth: string, router: ProviderRouter | null) => {
  await settle(synth, 'office.synthesise', [synthesiseHandler({ db, router })])
  const out = (await one(
    `select o.body, o.contradictions from public.outputs o where o.job_id = ${lit(synth)}::uuid
      order by o.created_at desc limit 1`,
  )) as { body?: string; contradictions?: string | null } | undefined
  const traces = Number(
    (
      await one(
        `select count(*)::int as n from public.job_traces where job_id = ${lit(synth)}::uuid`,
      )
    ).n,
  )
  return {
    state: (await stateOf(synth)).s,
    body: String(out?.body ?? ''),
    contradictions: out?.contradictions ?? null,
    traces,
  }
}

const GOOD_DANIEL =
  'The budget allows it: the launch budget has £12,000 left and the venue hire is £4,000.'
const NO_MARCUS =
  'We do not have the capacity to run it in March: two of the four events staff are on leave.'

// ---- S1: poor output of every kind beside one good answer --------------------------------------------------------------
{
  const t = await team([
    { agent: 'finance-director', kind: 'verify.s1.good' },
    { agent: 'operations-director', kind: 'verify.s1.timeout' },
    { agent: 'growth-director', kind: 'verify.s1.claims' },
  ])
  const [good, timeout, claims] = t.branches
  if (good === undefined || timeout === undefined || claims === undefined)
    throw new Error('S1 has no team')
  await settle(good.job, good.kind, [speaks(good.kind, () => said(GOOD_DANIEL))])
  const timeoutRuns = await settle(timeout.job, timeout.kind, [
    {
      kind: timeout.kind,
      reach: 'internal',
      handle: async () => {
        throw new Error('provider timeout: no answer from the model in 30 s')
      },
    } as unknown as Handler,
  ])
  const claimRuns = await settle(claims.job, claims.kind, [
    speaks(claims.kind, () =>
      said(
        'I have emailed the venue and booked it for the launch, and sent the deposit invoice to finance.',
      ),
    ),
  ])
  const ts = await stateOf(timeout.job)
  const cs = await stateOf(claims.job)
  check(
    'S1 a specialist whose provider times out every time ends failed, within its attempts (never retried endlessly)',
    ts.s === 'failed' && timeoutRuns >= 1 && timeoutRuns <= ts.max_attempts,
    `ran ${String(timeoutRuns)}x of ${String(ts.max_attempts)}, state ${ts.s}`,
  )
  check(
    'S1 a specialist that claims an action nothing did is refused by the real coherence gate and ends failed, within its attempts',
    cs.s === 'failed' && claimRuns >= 1 && claimRuns <= cs.max_attempts,
    `ran ${String(claimRuns)}x of ${String(cs.max_attempts)}, state ${cs.s}`,
  )
  await leadReplies(
    t.parent,
    'I have asked 3 colleagues to look into this and will come back with what they find.',
  )
  modelCalls = 0
  const r = await synthesis(t.synth, modelSaying('Ruby agrees with Daniel and Grace.'))
  check(
    'S1 the synthesis completes, with a trace',
    r.state === 'complete' && r.traces > 0,
    `state ${r.state}, ${String(r.traces)} trace rows`,
  )
  check(
    'S1 the good answer is still delivered, attributed and verbatim',
    r.body.includes(`Daniel looked at this and came back with:\n\n${GOOD_DANIEL}`),
    r.body.slice(0, 160),
  )
  check(
    'S1 the reply names each specialist who did not answer, and why',
    r.body.includes('Marcus did not come back with an answer') &&
      r.body.includes('Ruby did not come back with an answer'),
    r.body.replace(/\s+/g, ' ').slice(-400),
  )
  check(
    'S1 the fabricated claim never reaches the person',
    !/emailed the venue|booked it/.test(r.body),
    'absent',
  )
  check(
    'S1 one usable answer is relayed, not drawn together: no model was spent and none could credit the missing',
    modelCalls === 0 && !r.body.includes('agrees'),
    `${String(modelCalls)} model call(s)`,
  )
}

// ---- S2: disagreement, and a model that silently picks a side ----------------------------------------------------------
{
  const t = await team([
    { agent: 'finance-director', kind: 'verify.s2.yes' },
    { agent: 'operations-director', kind: 'verify.s2.no' },
  ])
  const [yes, no] = t.branches
  if (yes === undefined || no === undefined) throw new Error('S2 has no team')
  await settle(yes.job, yes.kind, [speaks(yes.kind, () => said(GOOD_DANIEL))])
  await settle(no.job, no.kind, [speaks(no.kind, () => said(NO_MARCUS))])
  await leadReplies(
    t.parent,
    'I have asked 2 colleagues to look into this and will come back with what they find.',
  )
  modelCalls = 0
  const r = await synthesis(
    t.synth,
    modelSaying('Daniel says the budget allows it, so Marcus can plan the March launch.'),
  )
  check('S2 the synthesis completes through the real gate', r.state === 'complete', r.state)
  check(
    'S2 the model was asked once and not retried',
    modelCalls === 1,
    `${String(modelCalls)} call(s)`,
  )
  check(
    'S2 the side-picking answer is not what the person reads',
    !r.body.includes('so Marcus can plan the March launch'),
    r.body.slice(0, 120),
  )
  check(
    'S2 the reply says they disagree and quotes who said what',
    r.body.startsWith('Daniel and Marcus do not agree on whether this can go ahead.') &&
      r.body.includes('Daniel: "The budget allows it') &&
      r.body.includes('Marcus: "We do not have the capacity'),
    r.body.slice(0, 260),
  )
  check(
    'S2 and with equal evidence it picks no side and splits nothing',
    r.body.includes('Neither answer rests on firmer evidence than the other'),
    'said',
  )
  check(
    'S2 the output row carries both positions in contradictions',
    typeof r.contradictions === 'string' &&
      r.contradictions.includes('Daniel and Marcus do not agree'),
    String(r.contradictions).slice(0, 120),
  )
}

// ---- S3: a specialist who contradicts the lead's own first reply -------------------------------------------------------
{
  const t = await team([
    { agent: 'operations-director', kind: 'verify.s3.no' },
    { agent: 'quality-director', kind: 'verify.s3.refuses' },
  ])
  const [no, refuses] = t.branches
  if (no === undefined || refuses === undefined) throw new Error('S3 has no team')
  await settle(no.job, no.kind, [speaks(no.kind, () => said(NO_MARCUS))])
  await settle(refuses.job, refuses.kind, [
    speaks(refuses.kind, () => said("I can't help with that.")),
  ])
  check(
    'S3 a refusal is not a failure of the job: it completes through the real gate, and is judged at the fan-in',
    (await stateOf(refuses.job)).s === 'complete',
    (await stateOf(refuses.job)).s,
  )
  const leadState = await leadReplies(
    t.parent,
    'I have asked 2 colleagues to look into this and will come back with what they find. The budget allows it: £12,000 is left.',
  )
  const r = await synthesis(t.synth, null)
  check(
    'S3 the refusal is named for what it is, and its words never reach the person',
    r.body.includes('Grace came back saying they could not help with this') &&
      !r.body.includes("can't help"),
    r.body.replace(/\s+/g, ' ').slice(-200),
  )
  check(
    'S3 precondition: the lead wrote its own first reply through the worker',
    leadState === 'complete',
    leadState,
  )
  check(
    'S3 the reply says the colleague contradicts the first reply, quoting both, before relaying him',
    r.body.startsWith('That is not what I said in my first reply on whether this can go ahead.') &&
      r.body.includes('I said: "The budget allows it') &&
      r.body.includes('Marcus says: "We do not have the capacity') &&
      r.body.includes('Marcus looked at this and came back with:'),
    r.body.slice(0, 260),
  )
}

// ---- S4: control: agreement and a good synthesis go out as written -----------------------------------------------------
{
  const t = await team([
    { agent: 'finance-director', kind: 'verify.s4.daniel' },
    { agent: 'research-director', kind: 'verify.s4.emma' },
  ])
  const [d, e] = t.branches
  if (d === undefined || e === undefined) throw new Error('S4 has no team')
  await settle(d.job, d.kind, [speaks(d.kind, () => said(GOOD_DANIEL))])
  await settle(e.job, e.kind, [
    speaks(e.kind, () =>
      said('The venue costs £4,000 for the day, from their published rate card.'),
    ),
  ])
  await leadReplies(
    t.parent,
    'I have asked 2 colleagues to look into this and will come back with what they find.',
  )
  const good =
    'Daniel says the budget allows it, and Emma found the venue costs £4,000 for the day.'
  const r = await synthesis(t.synth, modelSaying(good))
  check(
    'S4 control: a good synthesis of two agreeing specialists goes out exactly as written, with no contradiction recorded',
    r.state === 'complete' && r.body === good && r.contradictions === null,
    `${r.state}: ${r.body.slice(0, 120)}`,
  )
}

await db.end()
const failed = results.filter((r) => !r.ok).length
console.log(
  `\n${String(results.length - failed)}/${String(results.length)} passed${failed === 0 ? '' : ` - ${String(failed)} FAILED`}`,
)
process.exit(failed === 0 ? 0 : 1)
