/**
 * What the person reads when a specialist answers badly, or two of them disagree (ADR-0100).
 *
 * `docs/testing/capability-coverage.md`, "Routing and delegation": "Specialist DISAGREEMENT and poor specialist output
 * are not exercised." This drives the REAL `office.synthesise` handler (the fan-in that turns the specialists' answers
 * into the one reply the person sees) with a stand-in database that serves the rows `app.fan_in_ready`,
 * `app.branch_outputs` and the lead's own reply would, and a fake model provider. No model is called.
 *
 * What it did before, each found by these tests against the old handler:
 *   - an empty branch was relayed as "<name> looked at this and came back with:" and nothing;
 *   - "I can't help with that", working notes and answers about another project or another subject were relayed as
 *     the specialist's finding;
 *   - one good branch beside a failed one was relayed alone, and the failed part was never mentioned;
 *   - the failed branch's purpose went into the prompt, so a model that repeated it had the WHOLE answer withheld;
 *   - a model that averaged two figures, chose a side, or claimed an action went out as written;
 *   - a provider error in the synthesis threw, so the good answers waited on a retry that could fail them all.
 * The isolated replica proof `scripts/isolated/specialist-answers.ts` drives the same cases through the real worker.
 */

import { describe, expect, it } from 'vitest'
import { BRIEF, synthesiseHandler } from '../../src/handlers/synthesise.ts'
import type { Job } from '../../src/jobs/worker.ts'
import type { ProviderRouter } from '../../src/providers/router.ts'

interface Branch {
  agent: string
  name: string
  body: string
  evidence?: string
  confidence?: string
}
interface Lost {
  agent: string
  name: string
  state: 'failed' | 'cancelled'
}

const OBJECTIVE =
  'Can we afford the new venue for the March launch, and do we have the staff to run it?'

function fixture(o: {
  branches: Branch[]
  lost?: Lost[]
  lead?: { body: string; evidence?: string } | null
  projects?: { name: string; here: boolean }[]
  /** Model calls recorded under the correlation (what `howComposed` counts). */
  usage?: number
}) {
  const sql: string[] = []
  const db = {
    kind: 'test',
    execute: async (s: string) => {
      sql.push(s)
      if (/select pinned_config from public\.jobs/.test(s)) {
        return { rows: [{ pinned_config: { group: 'g-1', objective: OBJECTIVE } }] }
      }
      if (/app\.fan_in_ready/.test(s)) {
        const lost = o.lost ?? []
        return {
          rows: [
            {
              r: {
                ready: true,
                total: o.branches.length + lost.length,
                done: o.branches.length,
                failed: lost.length,
                running: 0,
                waiting_for: [],
                lost: lost.map((l) => ({
                  ...l,
                  purpose: `what ${l.agent} makes of it`,
                  required: false,
                })),
              },
            },
          ],
        }
      }
      if (/'settled'/.test(s)) {
        return {
          rows: [
            {
              r: {
                settled: true,
                since_team_done_s: 1,
                body: o.lead?.body ?? null,
                evidence: o.lead?.evidence ?? 'inferred',
              },
            },
          ],
        }
      }
      if (/app\.branch_outputs/.test(s)) {
        return {
          rows: [
            {
              r: o.branches.map((b) => ({
                agent: b.agent,
                name: b.name,
                purpose: `what ${b.agent} makes of it`,
                required: false,
                body: b.body,
                confidence: b.confidence ?? 'medium',
                evidence: b.evidence ?? 'inferred',
              })),
            },
          ],
        }
      }
      if (/join public\.projects p/.test(s)) return { rows: o.projects ?? [] }
      if (/inference_usage/.test(s)) return { rows: [{ n: o.usage ?? 1 }] }
      return { rows: [] }
    },
  }
  return { db, sql }
}

function model(reply: string | Error) {
  const seen: { system: string; user: string }[] = []
  const router = {
    complete: async (req: { messages: { content: string }[] }) => {
      seen.push({ system: req.messages[0]?.content ?? '', user: req.messages[1]?.content ?? '' })
      if (reply instanceof Error) throw reply
      return { content: reply, model: 'fake/model' }
    },
  } as unknown as ProviderRouter
  return { router, seen }
}

const job: Job = {
  jobId: '00000000-0000-0000-0000-000000000001',
  kind: 'office.synthesise',
  correlationId: '00000000-0000-0000-0000-000000000002',
  projectId: null,
  idempotencyKey: 'k',
  attempt: 1,
}

async function answer(f: ReturnType<typeof fixture>, router: ProviderRouter | null = null) {
  return synthesiseHandler({ db: f.db as never, router }).handle(job, f.db as never)
}

const DANIEL: Branch = {
  agent: 'finance-director',
  name: 'Daniel',
  evidence: 'verified',
  body: 'The budget allows it: the launch budget has £12,000 left and the venue hire is £4,000.',
}
const OLIVER: Branch = {
  agent: 'operations-director',
  name: 'Oliver',
  body: 'We do not have the capacity to run it in March: two of the four events staff are on leave.',
}
const EMMA: Branch = {
  agent: 'research-director',
  name: 'Emma',
  body: 'The venue costs £4,000 for the day, from their published rate card.',
}
const GRACE: Branch = {
  agent: 'quality-director',
  name: 'Grace',
  body: 'The venue will cost £6,500 once the evening extension is added.',
}

describe('A. poor specialist output never reaches the person as an answer', () => {
  it('an empty answer is named as nothing, and the good answer is still delivered', async () => {
    const out = await answer(fixture({ branches: [DANIEL, { ...OLIVER, body: '   ' }] }))
    expect(out.body).toContain('Daniel looked at this and came back with:\n\nThe budget allows it')
    expect(out.body).toContain('Oliver came back with nothing, so that part is unanswered.')
    expect(out.body).not.toMatch(/Oliver looked at this and came back with/)
  })

  it('a refusal is said to be one, not relayed as a finding', async () => {
    const out = await answer(
      fixture({ branches: [DANIEL, { ...OLIVER, body: "I can't help with that." }] }),
    )
    expect(out.body).not.toContain("I can't help with that")
    expect(out.body).toContain(
      'Oliver came back saying they could not help with this, so that part is unanswered.',
    )
    expect(out.body).toContain('The budget allows it')
  })

  it('working notes (a compiled step name) are left out and named', async () => {
    const out = await answer(
      fixture({
        branches: [DANIEL, { ...OLIVER, body: 'Next I will run s4:draft.create on the rota.' }],
      }),
    )
    expect(out.body).not.toContain('s4:draft.create')
    expect(out.body).toContain('Oliver came back with working notes rather than an answer')
  })

  it('an off-topic answer is left out and named', async () => {
    const out = await answer(
      fixture({
        branches: [
          DANIEL,
          {
            ...OLIVER,
            body: 'Here is a lovely recipe for banana bread: mash three ripe bananas, fold in melted butter, sugar, one beaten egg, vanilla and flour, then bake for an hour until golden.',
          },
        ],
      }),
    )
    expect(out.body).not.toContain('banana')
    expect(out.body).toContain("Oliver's answer was not about this question")
  })

  it('an answer about the wrong project is left out and named, with the project it was about', async () => {
    const out = await answer(
      fixture({
        branches: [
          DANIEL,
          { ...OLIVER, body: 'On QA 7 Ghost the rota is full and the team can run it.' },
        ],
        projects: [
          { name: 'Spring Launch', here: true },
          { name: 'QA 7 Ghost', here: false },
        ],
      }),
    )
    expect(out.body).not.toContain('rota is full')
    expect(out.body).toContain("Oliver's answer was about QA 7 Ghost, not this one")
  })

  it('a branch that failed (a timeout or provider error) is named beside the good answer, not dropped', async () => {
    const out = await answer(
      fixture({
        branches: [DANIEL],
        lost: [{ agent: 'operations-director', name: 'Oliver', state: 'failed' }],
      }),
    )
    expect(out.body).toContain('Daniel looked at this and came back with:')
    expect(out.body).toContain(
      'Oliver did not come back with an answer (that part of the work failed)',
    )
  })

  it('nobody answering well is said plainly, naming each, with no poor content and no guess', async () => {
    const out = await answer(
      fixture({
        branches: [
          { ...DANIEL, body: '' },
          { ...OLIVER, body: "Sorry, I can't help with this." },
        ],
        lost: [{ agent: 'growth-director', name: 'growth-director', state: 'failed' }],
      }),
    )
    expect(out.body).toMatch(/^Nobody on the team got anywhere with "/)
    expect(out.body).toContain('Daniel came back with nothing')
    expect(out.body).toContain('Oliver came back saying they could not help')
    expect(out.body).toContain('the growth director did not come back with an answer')
    expect(out.body).not.toContain('growth-director')
    expect(out.body).toContain('nothing here is my own guess')
  })

  it('the model is never shown a missing colleague, so it has no name to misuse', async () => {
    const m = model('Daniel says the budget allows it; Emma puts the venue at £4,000.')
    await answer(
      fixture({
        branches: [DANIEL, EMMA],
        lost: [{ agent: 'operations-director', name: 'Oliver', state: 'failed' }],
      }),
      m.router,
    )
    expect(m.seen[0]?.user).not.toMatch(/Oliver|operations-director|Not answered/)
  })

  it('a model that names a missing colleague anyway does not cost the person the good answers', async () => {
    const m = model(
      'Daniel says the budget allows it, Emma puts the venue at £4,000, and Oliver agrees.',
    )
    const out = await answer(
      fixture({
        branches: [DANIEL, EMMA],
        lost: [{ agent: 'operations-director', name: 'Oliver', state: 'failed' }],
      }),
      m.router,
    )
    expect(out.body).not.toContain('Oliver agrees')
    expect(out.body).not.toMatch(/I have not sent it/)
    expect(out.body).toContain('Daniel looked at this and came back with:')
    expect(out.body).toContain('Emma looked at this and came back with:')
    expect(out.body).toContain('Oliver did not come back with an answer')
  })

  it('a synthesis claiming an action nobody reported is replaced by the answers themselves', async () => {
    const m = model(
      'Daniel says the budget allows it and Emma puts the venue at £4,000. I have emailed the venue to book it.',
    )
    // No usage row counted yet (the replica proof found this): the relay still names the model, so it is inference.
    const out = await answer(fixture({ branches: [DANIEL, EMMA], usage: 0 }), m.router)
    expect(out.body).not.toContain('emailed the venue')
    expect(out.body).toContain('Emma looked at this and came back with:')
    expect(out.model).toBe('fake/model')
    expect(out.path).toBe('inference')
  })

  it('a provider error in the synthesis is not a retry: the good answers go out now', async () => {
    const m = model(new Error('provider timeout after 30s'))
    const out = await answer(fixture({ branches: [DANIEL, EMMA] }), m.router)
    expect(m.seen).toHaveLength(1)
    expect(out.body).toContain('Daniel looked at this and came back with:')
    expect(out.body).toContain('Emma looked at this and came back with:')
  })

  it('no model at all still delivers the answers, rather than "on the job, unsummarised"', async () => {
    const out = await answer(fixture({ branches: [DANIEL, EMMA] }), null)
    expect(out.body).not.toMatch(/unsummarised/)
    expect(out.body).toContain('Emma looked at this and came back with:')
  })

  it('CONTROL: a good synthesis of good answers goes out as written', async () => {
    const m = model(
      'Daniel says the budget allows it, and Emma found the venue costs £4,000 for the day.',
    )
    const out = await answer(fixture({ branches: [DANIEL, EMMA] }), m.router)
    expect(out.body).toBe(
      'Daniel says the budget allows it, and Emma found the venue costs £4,000 for the day.',
    )
    expect(out.evidence).toBe('verified')
    expect(out.contradictions).toBeNull()
  })
})

describe('B. disagreement is surfaced, never settled silently', () => {
  it('the prompt asks for it, and for no averaging', () => {
    expect(BRIEF).toMatch(/say plainly that they disagree, who said what/)
    expect(BRIEF).toMatch(/never average two figures or dates into one that neither of them gave/)
  })

  it('a synthesis that averages two figures is not sent; both figures and both names are', async () => {
    const m = model('Emma and Grace looked at the venue: it will cost about £5,250.')
    const out = await answer(fixture({ branches: [EMMA, GRACE] }), m.router)
    expect(out.body).not.toContain('£5,250')
    expect(out.body).toMatch(/^Emma and Grace do not agree about the venue\./)
    expect(out.body).toContain('Emma: "The venue costs £4,000')
    expect(out.body).toContain('Grace: "The venue will cost £6,500')
    expect(out.body).toContain('Neither answer rests on firmer evidence than the other')
    expect(out.contradictions).toMatch(/Emma and Grace do not agree about the venue/)
  })

  it('a synthesis that picks one side silently is not sent', async () => {
    const m = model('Daniel says the budget allows it, so Oliver can plan the March launch.')
    const out = await answer(fixture({ branches: [DANIEL, OLIVER] }), m.router)
    expect(out.body).toMatch(/^Daniel and Oliver do not agree on whether this can go ahead\./)
    expect(out.body).toContain('Daniel: "The budget allows it')
    expect(out.body).toContain('Oliver: "We do not have the capacity')
    // The office's own evidence labels decide which to go on: Daniel read records, Oliver inferred.
    expect(out.body).toContain(
      "Daniel's answer rests on records they read and Oliver's does not, so Daniel's is the one to go on",
    )
    expect(out.body).toContain('Daniel looked at this and came back with:')
    expect(out.body).toContain('Oliver looked at this and came back with:')
  })

  it('CONTROL: a synthesis that says they disagree and who said what goes out, carrying both positions', async () => {
    const text =
      'Daniel and Oliver disagree. Daniel says the budget allows it, with £12,000 left against a £4,000 venue; Oliver says we do not have the capacity to run it in March.'
    const out = await answer(fixture({ branches: [DANIEL, OLIVER] }), model(text).router)
    expect(out.body).toBe(text)
    expect(out.contradictions).toMatch(/Daniel and Oliver do not agree/)
  })

  it('a colleague who contradicts the lead first reply is said to, before the relay', async () => {
    const out = await answer(
      fixture({
        branches: [OLIVER],
        lead: {
          body: 'I have asked a colleague to look into this and will come back with what they find. The budget allows it: £12,000 is left.',
          evidence: 'verified',
        },
      }),
    )
    expect(out.body).toMatch(
      /^That is not what I said in my first reply on whether this can go ahead\. I said: "The budget allows it/,
    )
    expect(out.body).toContain('Oliver says: "We do not have the capacity')
    expect(out.body).toContain("My answer rested on records I read and Oliver's did not")
    expect(out.body).toContain('Oliver looked at this and came back with:')
  })

  it('CONTROL: colleagues answering different parts with different figures are not set against each other', async () => {
    const out = await answer(
      fixture({
        branches: [
          { ...DANIEL, body: 'The launch budget has £12,000 left this quarter.' },
          { ...OLIVER, body: 'Catering will be £3,000 per head.' },
        ],
      }),
    )
    expect(out.body).not.toMatch(/do not agree/)
    expect(out.contradictions).toBeNull()
  })
})
