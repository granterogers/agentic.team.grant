/**
 * A thumbs down asks what should have happened instead, on Slack as on Telegram (#353).
 *
 * `askForTheCorrection` returned early unless the press came from Telegram, so
 * a 👎 on Slack was recorded and nothing else happened: the one half of the
 * reaction buttons that does work was missing from the other surface that
 * shows them. Pinned here against a scripted executor and recording
 * transports, so the question can be observed without a network:
 *
 *   - a Slack 👎 asks once, through the delivery layer, threaded under the
 *     message he marked, with the token the PRESS's office resolves;
 *   - a 👍 asks nothing (recorded only, by decision);
 *   - an office with no token asks nothing rather than borrowing one;
 *   - Telegram's behaviour is unchanged.
 */
import { describe, expect, it } from 'vitest'
import { CORRECTION_QUESTION, processCallbacks } from '../../src/channels/callbacks.ts'
import type { SendRequest, SendResult, Transport } from '../../src/channels/delivery.ts'
import type { SqlExecutor, SqlResult } from '../../src/db/executor.ts'

const COMMAND = 'aaaaaaaa-0000-0000-0000-000000000001'
const OFFICE = 'ffffffff-0000-0000-0000-00000000000f'
const JOB = '99999999-0000-0000-0000-000000000009'

interface Press {
  readonly action: 'useful' | 'not_useful'
  readonly channel: 'slack' | 'telegram'
  readonly originRef: string
  /** What the Slack token lookup returns for the press's office; null is "no install, not the operator". */
  readonly slack?: { team_id: string | null; token: string | null } | null
}

class Scripted implements SqlExecutor {
  readonly kind = 'scripted'
  readonly statements: string[] = []
  constructor(private readonly press: Press) {}

  async execute(sql: string): Promise<SqlResult> {
    this.statements.push(sql)
    if (sql.includes('from public.inbound_commands c')) {
      return {
        rows: [
          {
            command_id: COMMAND,
            office_id: OFFICE,
            callback_action: this.press.action,
            origin_channel: this.press.channel,
            origin_ref: this.press.originRef,
            actor: 'U0GRANT',
            correlation_id: null,
            project_id: null,
            output_id: null,
            job_id: JOB,
            delivery_id: null,
          },
        ],
      }
    }
    if (sql.includes('update public.inbound_commands')) return { rows: [{ id: COMMAND }] }
    if (sql.includes('app.command_principal') && sql.includes('principal_refusal')) {
      return { rows: [{ who: 'grant', refusal: null }] }
    }
    if (sql.includes('public.slack_installs')) {
      const s =
        this.press.slack === undefined
          ? { team_id: 'T0OWN', token: 'slack-test-token' }
          : this.press.slack
      return { rows: s === null ? [{ team_id: null, token: null }] : [s] }
    }
    if (sql.includes('public.telegram_chats')) {
      return { rows: [{ ack: { token: 'telegram-test-token' }, bot_id: 'bot-1' }] }
    }
    // The delivery layer's claim, fence and record: ours to send, once.
    if (sql.includes('app.claim_delivery')) {
      return {
        rows: [
          {
            delivery_id: 'dddddddd-0000-0000-0000-000000000004',
            outcome: 'claimed',
            message_ref: null,
            attempt: 1,
          },
        ],
      }
    }
    if (sql.includes('app.begin_delivery_send')) return { rows: [{ r: 'go' }] }
    if (sql.includes('app.record_delivery_sent')) return { rows: [{ outcome: 'sent' }] }
    return { rows: [] }
  }
}

class Recording implements Transport {
  readonly sent: SendRequest[] = []
  constructor(readonly channel: 'slack' | 'telegram') {}
  async send(request: SendRequest): Promise<SendResult> {
    this.sent.push(request)
    return { messageRef: this.channel === 'slack' ? '1789252099.000100' : '42' }
  }
}

const run = async (press: Press) => {
  const db = new Scripted(press)
  const slack = new Recording('slack')
  const telegram = new Recording('telegram')
  const tokens: { slack: string[]; telegram: string[] } = { slack: [], telegram: [] }
  const done = await processCallbacks(db, {
    transports: {
      slack: (token) => {
        tokens.slack.push(token)
        return slack
      },
      telegram: (token) => {
        tokens.telegram.push(token)
        return telegram
      },
    },
  })
  return { db, slack, telegram, tokens, done }
}

describe('#353 — a thumbs down on Slack asks for the correction', () => {
  it('asks once, threaded under the marked message, with the office’s own token', async () => {
    const { slack, telegram, tokens, done } = await run({
      action: 'not_useful',
      channel: 'slack',
      originRef: 'C0PROJECT:1789252035.147200',
    })
    expect(done[0]?.outcome).toBe('acted')
    expect(slack.sent).toHaveLength(1)
    const sent = slack.sent[0]
    expect(sent?.targetRef).toBe('C0PROJECT')
    expect(sent?.threadRef).toBe('1789252035.147200')
    expect(sent?.dedupeKey).toBe(`correction:${COMMAND}`)
    expect(sent?.purpose).toBe('ack')
    const body = sent?.body as { text: string; blocks: unknown[] }
    expect(body.text).toBe(CORRECTION_QUESTION)
    expect(JSON.stringify(body.blocks)).toContain('What should I have done instead?')
    expect(tokens.slack).toEqual(['slack-test-token'])
    expect(telegram.sent).toHaveLength(0)
    expect(tokens.telegram).toEqual([])
  })

  it('goes through the delivery layer with the job of the marked message and the workspace as the account', async () => {
    const { db } = await run({
      action: 'not_useful',
      channel: 'slack',
      originRef: 'C0PROJECT:1789252035.147200',
    })
    const claim = db.statements.find((s) => s.includes('app.claim_delivery'))
    expect(claim).toContain(`'slack'`)
    expect(claim).toContain(`'correction:${COMMAND}'`)
    expect(claim).toContain(`'T0OWN'`)
    expect(claim).toContain(`'${JOB}'::uuid`)
  })

  it('chooses the token by the press’s office, under ADR-0065’s rule', async () => {
    const { db } = await run({
      action: 'not_useful',
      channel: 'slack',
      originRef: 'C0PROJECT:1789252035.147200',
    })
    const lookup = db.statements.find((s) => s.includes('public.slack_installs'))
    expect(lookup).toContain(`'${OFFICE}'::uuid`)
    expect(lookup).toContain(`i.state = 'active'`)
    // the deployment's token only for the operator's own office
    expect(lookup).toMatch(/d on op\.is_operator/)
    expect(lookup).toContain('app.operator_office()')
  })

  it('asks nothing when the office has no Slack token, rather than borrowing one', async () => {
    const { slack, done } = await run({
      action: 'not_useful',
      channel: 'slack',
      originRef: 'C0PROJECT:1789252035.147200',
      slack: null,
    })
    expect(done[0]?.outcome).toBe('acted') // the feedback is still recorded
    expect(slack.sent).toHaveLength(0)
  })

  it('a press on a message with no ts still asks, unthreaded', async () => {
    const { slack } = await run({
      action: 'not_useful',
      channel: 'slack',
      originRef: 'C0PROJECT:unknown',
    })
    expect(slack.sent).toHaveLength(1)
    expect(slack.sent[0]?.threadRef).toBeNull()
  })

  it('a thumbs UP is recorded only and asks nothing, on either channel', async () => {
    for (const channel of ['slack', 'telegram'] as const) {
      const { db, slack, telegram } = await run({
        action: 'useful',
        channel,
        originRef: channel === 'slack' ? 'C0PROJECT:1789252035.147200' : '1386:77',
      })
      expect(db.statements.some((s) => s.includes('insert into public.feedback'))).toBe(true)
      expect(slack.sent).toHaveLength(0)
      expect(telegram.sent).toHaveLength(0)
    }
  })
})

describe('#353 — Telegram is unchanged', () => {
  it('asks once on Telegram, replying to the marked message, and never touches Slack', async () => {
    const { slack, telegram, tokens } = await run({
      action: 'not_useful',
      channel: 'telegram',
      originRef: '1386648496:77',
    })
    expect(telegram.sent).toHaveLength(1)
    const sent = telegram.sent[0]
    expect(sent?.targetRef).toBe('1386648496')
    expect(sent?.threadRef).toBe('77')
    expect(sent?.dedupeKey).toBe(`correction:${COMMAND}`)
    expect(sent?.body).toEqual({ text: CORRECTION_QUESTION, silent: true })
    expect(tokens.telegram).toEqual(['telegram-test-token'])
    expect(slack.sent).toHaveLength(0)
    expect(tokens.slack).toEqual([])
  })
})
