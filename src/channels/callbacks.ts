/**
 * Acting on a button press.
 *
 * The adapters normalize a press into an `inbound_commands` row carrying one of
 * §12's six actions. Nothing consumed those rows. This is the consumer, and it
 * is channel-agnostic on purpose: Slack buttons, Slack reactions and Telegram
 * buttons all produce the same six words (`useful`, `not_useful`, `undo`,
 * `open_project`, `mute_24h`, `more_detail`), and a per-channel handler would
 * be three implementations of one intention that then diverge.
 *
 * Two things it fixes that were each half a mechanism:
 *
 * - **`notification_events` had no writer past `delivered`.** 0031's learning
 *   weighs what happened to a notification, and until now the only rows that
 *   ever moved past `delivered` were written by that suite's own fixtures. A
 *   learning input nothing produces is a learning input that is always the same
 *   shape.
 * - **`inbound_commands.callback_action` had no reader.** The column has been
 *   constrained to exactly these six values since 0011 and nothing had ever
 *   looked at one.
 *
 * ## What it deliberately does NOT do
 *
 * `more_detail` is recorded and not acted on. Acting on it means creating work,
 * and creating work is the router's job (§5: adapters may only translate; §9:
 * the Chief of Staff decides who is needed). A processor that quietly enqueued
 * a job would be a second, unaudited entry point into the work system. It is
 * marked processed with a note saying so rather than left to be retried
 * forever — an unprocessable row that stays unprocessed is a loop.
 */

import type { SqlExecutor } from '../db/executor.ts'
import { SlackClient } from '../slack/api.ts'
import { SlackTransport } from '../slack/transport.ts'
import { TelegramClient } from '../telegram/api.ts'
import { TelegramTransport } from '../telegram/transport.ts'
import { DeliveryService, type Transport } from './delivery.ts'
import { applyPreference } from './preference-store.ts'
import { parseInstruction } from './preferences.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`

export type CallbackAction =
  | 'useful'
  | 'not_useful'
  | 'undo'
  | 'open_project'
  | 'mute_24h'
  | 'more_detail'
  | 'approve'
  | 'decline'

export interface ProcessedCallback {
  readonly commandId: string
  readonly action: string
  /** What was done. `noted` means recorded as a signal and nothing else. */
  readonly outcome: 'acted' | 'noted' | 'nothing_to_undo' | 'not_routed' | 'unresolvable'
  readonly note: string
}

interface PendingRow {
  command_id: string
  /** The office of the press itself (the command row's own). Every statement about this press is confined to it. */
  office_id: string
  callback_action: string
  origin_channel: string
  origin_ref: string
  actor: string
  /** From `slack_deliveries`, resolved by the message the button is on. */
  correlation_id: string | null
  project_id: string | null
  output_id: string | null
  /** The job the pressed message came from, for 0083's approval lookup. */
  job_id: string | null
  /** The message itself: which question its buttons showed is decided from when it was sent (0617). */
  delivery_id: string | null
}

/**
 * Everything a press needs, resolved from OUR record of the message.
 *
 * The correlation comes from `slack_deliveries` — which recorded `message_ts`
 * and `correlation_id` together when the message was posted — rather than from
 * the button's own value, which round-trips through a client and is visible to
 * anyone who can inspect the message.
 *
 * A null correlation is a real answer: a press on a message whose delivery row
 * has been purged is a signal with no subject. It is recorded as feedback with
 * no reference rather than discarded, because "Grant pressed 👎 on something"
 * is still information, and rather than guessed at, because attaching it to the
 * wrong output would be worse than attaching it to nothing.
 */
export const PENDING = (limit: number): string => `
  with press as (
    select c.command_id, c.office_id, c.callback_action, c.origin_channel, c.origin_ref, c.actor
    from public.inbound_commands c
    where c.callback_action is not null
      and c.processed_at is null
    order by c.received_at
    limit ${String(limit)}
  )
  select
    press.command_id::text        as command_id,
    press.office_id::text         as office_id,
    press.callback_action         as callback_action,
    press.origin_channel          as origin_channel,
    press.origin_ref              as origin_ref,
    press.actor                   as actor,
    d.delivery_id::text           as delivery_id,
    d.correlation_id::text        as correlation_id,
    j.project_id::text            as project_id,
    j.job_id::text                as job_id,
    o.output_id::text             as output_id
  from press
  -- One join for every channel, which is the practical reason 0039
  -- generalised the table. origin_ref is target:message on both Slack and
  -- Telegram, because both adapters were written to the same envelope.
  left join public.deliveries d
    on d.office_id = press.office_id
   and d.channel = press.origin_channel
   and d.target_ref = split_part(press.origin_ref, ':', 1)
   and d.message_ref = split_part(press.origin_ref, ':', 2)
   -- Two bots number their own messages in the same private chat, so chat + message id alone matched two
   -- deliveries for one press (8 such groups in production). The press knows which bot it came through.
   and (app.command_account(press.office_id, press.command_id) is null
        or d.account_ref = app.command_account(press.office_id, press.command_id))
  left join public.jobs j on j.job_id = d.job_id and j.office_id = press.office_id
  left join lateral (
    -- Through the delivery's JOB, not through its correlation. A correlation
    -- spans every job an instruction spawned, so resolving that way attributes
    -- a 👍 to whichever job finished last (0037). Silently, and with a real
    -- signal, which is the worst combination.
    select o.output_id from public.outputs o
    where o.job_id = j.job_id
    order by o.created_at desc limit 1
  ) o on true
`

/**
 * Claim one press.
 *
 * The UPDATE is the lock: `processed_at is null` in the WHERE means a
 * concurrent second processor changes no rows and gets nothing back. Every
 * duplicate this will meet — a webhook retry that beat the dedupe, two workers,
 * a re-run — arrives while the first is still in flight, so a read-then-write
 * would let both act.
 */
const claim = async (db: SqlExecutor, commandId: string, office: string): Promise<boolean> => {
  const { rows } = await db.execute(`
    update public.inbound_commands
       set processed_at = app.now_utc()
     where command_id = ${lit(commandId)}::uuid
       and office_id = ${lit(office)}::uuid
       and processed_at is null
    returning command_id::text as id
  `)
  return rows.length === 1
}

/**
 * The button vocabulary and the feedback vocabulary are different, on purpose.
 *
 * §12's buttons say `useful` / `not useful`; 0031's `feedback_signal` says
 * `positive` / `negative` / `correction`. Mapping rather than sharing an enum
 * keeps a UI label and a stored signal free to change independently — a button
 * renamed tomorrow must not rewrite what past feedback meant.
 */
const FEEDBACK_SIGNAL: Readonly<Record<string, string>> = {
  useful: 'positive',
  not_useful: 'negative',
}

/**
 * Ask what should have happened instead.
 *
 * Issue #59. Sent on the channel the press came from and nowhere else — a
 * correction asked for on Slack because the button was pressed on Telegram is
 * a question in a room he is not looking at.
 *
 * Deliberately not a model call. It is one sentence, it is the same sentence
 * every time by design, and putting a free model between Grant and a fixed
 * question is how it starts varying in ways nobody asked for.
 *
 * Never throws. This is the follow-up to an acknowledgement that already
 * happened; failing it must not un-record the feedback.
 *
 * Telegram and Slack (#353). It was Telegram only, so a 👎 on Slack was
 * recorded and nothing else happened — the one half of the reaction buttons
 * that does work was missing from the other surface that shows them.
 */
const askForTheCorrection = async (
  db: SqlExecutor,
  row: PendingRow,
  transports: CorrectionTransports,
): Promise<void> => {
  if (row.origin_channel === 'slack') return askOnSlack(db, row, transports)
  if (row.origin_channel !== 'telegram') return
  const [chatId, messageId] = String(row.origin_ref).split(':')
  if (chatId === undefined || chatId === '') return

  const { rows } = await db.execute(`
    select app.callback_ack(b.bot_id, 'not_useful') as ack, b.bot_id::text as bot_id
      from public.telegram_chats c
      join public.telegram_bots b on b.bot_id = c.bot_id and b.enabled
     where c.office_id = ${lit(row.office_id)}::uuid
       and c.chat_id = ${lit(chatId)}
     limit 1
  `)
  const found = rows[0] as { ack?: { token?: string }; bot_id?: string } | undefined
  const token = found?.ack?.token
  if (typeof token !== 'string' || token === '') return

  /*
    Through the delivery layer, carrying the job of the message he pressed
    (#378). This was a bare sendMessage to whatever chat the press row named,
    so anything that could write a press row could make the office speak there
    with nothing deciding and nothing recorded. The job is the provenance: a
    press on a harness job's message is contained like the message itself was,
    and a press whose message we cannot trace has no job, which the guard
    refuses rather than guesses about.
  */
  await new DeliveryService(db, transports.telegram(token)).deliver({
    dedupeKey: `correction:${row.command_id}`,
    accountRef: String(found?.bot_id ?? ''),
    targetRef: chatId,
    // Threaded under the message he marked, so a correction typed twenty
    // minutes later still says which answer it is about.
    threadRef: messageId !== undefined && /^\d+$/.test(messageId) ? messageId : null,
    purpose: 'ack',
    correlationId: row.correlation_id,
    jobId: row.job_id,
    staffId: null,
    body: { text: CORRECTION_QUESTION, silent: true },
  })
}

/** The same sentence on every channel, by design: see `askForTheCorrection`. */
export const CORRECTION_QUESTION =
  'What should I have done instead? Tell me in a sentence and I will ' +
  'take it as an instruction, not just a note.'

/**
 * How a correction question reaches each channel. Production builds the real
 * transports from the token the office's own record resolves; a test passes
 * its own so the question can be observed without a network.
 */
export interface CorrectionTransports {
  readonly telegram: (token: string) => Transport
  readonly slack: (token: string) => Transport
}

const REAL_TRANSPORTS: CorrectionTransports = {
  telegram: (token) => new TelegramTransport(new TelegramClient(token)),
  slack: (token) => new SlackTransport(new SlackClient(token)),
}

/**
 * The Slack half of `askForTheCorrection` (#353).
 *
 * `origin_ref` is `channel:ts` for both a reaction (the message reacted to)
 * and a button (the message the button is on), so the question threads under
 * the message he marked, exactly as Telegram's replies to it.
 *
 * Which bot asks follows ADR-0065, the rule `src/slack/installs.ts` applies to
 * every answer, keyed here by the PRESS's office: an office with an active
 * install is asked with that install's own token and no other; an office
 * without one is asked with the deployment's token only when it is the
 * operator's own office; a revoked install, or a token that cannot be read,
 * asks nothing rather than falling back.
 *
 * Through the delivery layer with the job of the marked message, like the
 * Telegram half (#378): the dedupe key makes a retried press ask once, and a
 * press whose message cannot be traced has no job, which the guard refuses.
 */
const askOnSlack = async (
  db: SqlExecutor,
  row: PendingRow,
  transports: CorrectionTransports,
): Promise<void> => {
  const [channelId, ts] = String(row.origin_ref).split(':')
  if (channelId === undefined || channelId === '' || channelId === 'unknown') return

  const { rows } = await db.execute(`
    select case when i.install_id is not null then i.team_id
                when op.is_operator then d.team_id end as team_id,
           case when i.install_id is not null then
                  case when i.bot_token_ref is null then null else app.resolve_secret(i.bot_token_ref) end
                when op.is_operator and d.bot_token_ref is not null then app.resolve_secret(d.bot_token_ref) end as token
      from (select (${lit(row.office_id)}::uuid = app.operator_office()) as is_operator) op
      left join public.slack_installs i
        on i.office_id = ${lit(row.office_id)}::uuid and i.state = 'active'
      left join lateral (
        select c.team_id, c.bot_token_ref from public.slack_app_credentials c
         where c.enabled and c.revoked_at is null limit 1
      ) d on op.is_operator
     limit 1
  `)
  const found = rows[0] as { team_id?: string | null; token?: string | null } | undefined
  const token = found?.token
  if (typeof token !== 'string' || token === '') return

  await new DeliveryService(db, transports.slack(token)).deliver({
    dedupeKey: `correction:${row.command_id}`,
    accountRef: String(found?.team_id ?? ''),
    targetRef: channelId,
    // A Slack ts is seconds.micros; anything else is not a message to thread under.
    threadRef: ts !== undefined && /^\d+\.\d+$/.test(ts) ? ts : null,
    purpose: 'ack',
    correlationId: row.correlation_id,
    jobId: row.job_id,
    staffId: null,
    body: {
      text: CORRECTION_QUESTION,
      blocks: [{ type: 'section', text: { type: 'mrkdwn', text: CORRECTION_QUESTION } }],
    },
  })
}

const recordFeedback = async (
  db: SqlExecutor,
  row: PendingRow,
  signal: 'useful' | 'not_useful',
): Promise<void> => {
  await db.execute(`
    insert into public.feedback
      (office_id, subject_kind, subject_ref, signal, origin_channel, given_by)
    values (
      ${lit(row.office_id)}::uuid,
      ${row.output_id === null ? `'notification'` : `'output'`},
      ${row.output_id === null ? 'null' : `${lit(row.output_id)}::uuid`},
      ${lit(String(FEEDBACK_SIGNAL[signal]))}::public.feedback_signal,
      ${lit(row.origin_channel)}, ${lit(row.actor)}
    )
  `)
}

/**
 * Move the notification this press was about past `delivered`.
 *
 * `acted` for anything that shows engagement; `dismissed` for a mute, which is
 * the one press that means "stop telling me". The distinction matters because
 * 0031's learning weighs them differently — and because a mute recorded as
 * engagement would teach the system that the notification worked.
 */
const resolveNotification = async (
  db: SqlExecutor,
  row: PendingRow,
  outcome: 'acted' | 'dismissed',
): Promise<void> => {
  if (row.output_id === null) return
  await db.execute(`
    update public.notification_events
       set outcome = ${lit(outcome)}::public.notification_outcome,
           resolved_at = app.now_utc()
     where office_id = ${lit(row.office_id)}::uuid
       and subject_ref = ${lit(row.output_id)}::uuid
       and outcome = 'delivered'
  `)
}

const doUndo = async (db: SqlExecutor, row: PendingRow): Promise<ProcessedCallback> => {
  if (row.correlation_id === null) {
    return {
      commandId: row.command_id,
      action: 'undo',
      outcome: 'unresolvable',
      note: 'the message this button is on has no delivery record; nothing identified to undo',
    }
  }

  const offers = await db.execute(`
    select action_id::text as id, description from app.undo_offers_in(${lit(row.office_id)}::uuid)
    where correlation_id = ${lit(row.correlation_id)}::uuid
    order by undo_deadline
  `)
  const offer = offers.rows[0] as { id?: string; description?: string } | undefined
  if (offer?.id === undefined) {
    // §21's stale-Undo case, and it is expected rather than exceptional: the
    // offer can lapse between the message being posted and the button being
    // pressed, and the message cannot un-draw its own button. Saying "there is
    // nothing left to undo" is the honest answer; silently succeeding is not.
    return {
      commandId: row.command_id,
      action: 'undo',
      outcome: 'nothing_to_undo',
      note: 'the undo offer has expired or was already taken',
    }
  }

  const { rows } = await db.execute(`
    select app.request_undo(${lit(row.office_id)}::uuid, ${lit(offer.id)}::uuid, ${lit(row.actor)},
      ${lit(`${row.origin_channel}:button`)})::text as status
  `)
  return {
    commandId: row.command_id,
    action: 'undo',
    outcome: 'acted',
    note: `undo ${String((rows[0] as { status?: string } | undefined)?.status)}: ${String(offer.description).slice(0, 80)}`,
  }
}

export interface ProcessOptions {
  readonly limit?: number
  /**
   * @deprecated Ignored (0608). It used to be the identity every press was
   * attributed to, whoever pressed, and defaulted to 'grant'. Who pressed is
   * now read from the command the press was recorded as, resolved through the
   * office's own list of people; a press from anybody else is refused.
   */
  readonly subject?: string
  /** How the 👎 correction question is sent. Left out (production), the real Telegram and Slack transports. */
  readonly transports?: Partial<CorrectionTransports>
}

/**
 * Who pressed this button, according to the office: the person the door
 * recorded on the command (`app.command_principal`), and only when the office
 * knows them. Null is a refusal, never a default - an unresolved press is
 * reported as such rather than attributed to whoever is usually pressing.
 */
const pressedBy = async (db: SqlExecutor, row: PendingRow): Promise<string | null> => {
  const { rows } = await db.execute(`
    select app.command_principal(${lit(row.office_id)}::uuid, ${lit(row.command_id)}::uuid) as who,
           app.principal_refusal(app.command_principal(${lit(row.office_id)}::uuid, ${lit(row.command_id)}::uuid)) as refusal
  `)
  const r = rows[0] as { who?: string | null; refusal?: string | null } | undefined
  if (r === undefined || r.refusal !== null || typeof r.who !== 'string' || r.who === '')
    return null
  return r.who
}

/**
 * Process pending presses.
 *
 * Returns what it did to each, rather than a count: a run in which four presses
 * were `unresolvable` and one `acted` is not the same as five acted, and a
 * count cannot tell them apart.
 */
export const processCallbacks = async (
  db: SqlExecutor,
  options: ProcessOptions = {},
): Promise<readonly ProcessedCallback[]> => {
  const { rows } = await db.execute(PENDING(options.limit ?? 25))
  const done: ProcessedCallback[] = []
  const transports: CorrectionTransports = { ...REAL_TRANSPORTS, ...options.transports }

  for (const raw of rows) {
    const row = raw as unknown as PendingRow
    if (!(await claim(db, row.command_id, row.office_id))) continue // someone else has it
    try {
      const action = row.callback_action as CallbackAction
      switch (action) {
        case 'useful':
        case 'not_useful': {
          /*
          Only a person the office knows can give feedback or take something back
          (#388). This used to record `feedback.given_by = row.actor` for anybody the
          Slack door let through, and a stranger's press could claim Grant's undo
          offer and leave him without it. The door refuses strangers now, so this is
          the second lock, for an edge function that has not been redeployed.
        */
          if ((await pressedBy(db, row)) === null) {
            await resolveNotification(db, row, 'dismissed')
            done.push({
              commandId: row.command_id,
              action,
              outcome: 'unresolvable',
              note: 'I could not tell who pressed that, so nothing was recorded',
            })
            break
          }
          await recordFeedback(db, row, action)
          await resolveNotification(db, row, 'acted')

          /*
          A thumbs-down that only records displeasure is half a feature.

          Grant asked for the buttons as *"a means to confirm or to quickly
          confirm something or to correct something"* — and correcting was the
          half that did not exist. 👎 wrote a `negative` row to `feedback` and
          stopped, which tells the office something is wrong and nothing about
          what.

          So it asks. The reply he types then arrives as an ordinary inbound
          message on the same chat, which the instruction handler already
          reads in context (#63) — so the correction lands as an INSTRUCTION,
          which is what it is, rather than as more feedback.

          `feedback`'s own comment draws this line: *"a reaction is a weak
          signal and a typed sentence is not, and treating them alike is how a
          stray emoji becomes a policy."* The reaction opens the door; the
          sentence is the thing worth keeping.
        */
          if (action === 'not_useful') {
            await askForTheCorrection(db, row, transports).catch(() => undefined)
          }

          done.push({
            commandId: row.command_id,
            action,
            outcome: 'acted',
            note:
              row.output_id === null
                ? 'recorded against no output — the delivery record is gone'
                : `recorded against output ${row.output_id}`,
          })
          break
        }

        case 'undo': {
          if ((await pressedBy(db, row)) === null) {
            await resolveNotification(db, row, 'dismissed')
            done.push({
              commandId: row.command_id,
              action,
              outcome: 'unresolvable',
              note: 'I could not tell who pressed that, so nothing was undone',
            })
            break
          }
          const outcome = await doUndo(db, row)
          if (outcome.outcome === 'acted') await resolveNotification(db, row, 'acted')
          done.push(outcome)
          break
        }

        case 'mute_24h': {
          // Through the same parse and the same store as a typed instruction, so
          // there is one implementation of what a mute means and one audit trail.
          // A button that wrote `quiet_until` directly would be a second one.
          //
          // **Deliberately global, not scoped to the project.** Scoping it when
          // we happen to know the project and not when we do not would make one
          // button mean two different things depending on what our own records
          // contain — and the one Grant would find out about is the time it
          // silenced less than he expected. "Mute 24h" on a pager means the
          // pager. The project is still recorded on the audit row.
          const who = await pressedBy(db, row)
          if (who === null) {
            await resolveNotification(db, row, 'dismissed')
            done.push({
              commandId: row.command_id,
              action,
              outcome: 'unresolvable',
              note: 'I could not tell who pressed that, so nothing was changed',
            })
            break
          }
          const applied = await applyPreference(db, parseInstruction('leave me alone today'), {
            office: row.office_id,
            subject: who,
            originChannel: row.origin_channel as 'slack' | 'telegram' | 'voice' | 'teamhq',
            instruction: 'mute 24h (button)',
            commandId: row.command_id,
          })
          await resolveNotification(db, row, 'dismissed')
          done.push({
            commandId: row.command_id,
            action,
            outcome: applied.applied ? 'acted' : 'noted',
            note: applied.applied ? 'quiet for 24 hours' : String(applied.notUnderstood),
          })
          break
        }

        case 'open_project': {
          await resolveNotification(db, row, 'acted')
          done.push({
            commandId: row.command_id,
            action,
            outcome: 'noted',
            note: 'opening a project is a signal, not a request',
          })
          break
        }

        case 'approve':
        case 'decline': {
          // Resolved from the JOB the message came from, never from the button's
          // payload. The payload round-trips through a client and §10 forbids
          // free-form input reaching a lookup; the delivery row is ours, and 0037
          // already established it as the trustworthy end of a button press.
          if (row.job_id === null || row.delivery_id === null) {
            done.push({
              commandId: row.command_id,
              action,
              outcome: 'unresolvable',
              note: 'the delivery record for that message is gone, so I cannot tell what it was asking about',
            })
            break
          }
          /*
          Through app.hq_answer_blocker, the one door that knows what answering
          MEANS: it queues the follow-on for a generation approval, releases the
          parked job, performs what the question promised (a standing grant, the
          files a Drive question named) and records who answered. The buttons used
          to call app.answer_generation_approval directly, which queued a
          notebook.generate for ANY question with a button, released nothing, and
          stored the wrong option for a three-option question.

          Approve is the question's first option and Decline is the option its
          writer named as the No (decline_option), else the last one - the same
          convention the Drive question already follows ("Ignore these").
        */
          const { rows: answered } = await db.execute(`
          select app.hq_answer_blocker(
            -- The office of the job the message came from: the delivery row is ours, so this is not a value
            -- the press carried.
            app.job_office(${lit(row.job_id)}::uuid),
            q.blocker_id,
            case when ${action === 'approve' ? 'true' : 'false'} then q.approval_options[1]
                 else coalesce(q.decline_option, q.approval_options[array_length(q.approval_options, 1)]) end,
            -- Whoever pressed, as the office knows them; refused inside the
            -- function when it does not (0608). Never a default.
            app.command_principal(${lit(row.office_id)}::uuid, ${lit(row.command_id)}::uuid)
          ) as r
          from (select b.blocker_id, b.approval_options, b.decline_option
                  from public.blockers b
                 where b.office_id = ${lit(row.office_id)}::uuid
                   and b.blocker_id = app.approval_for_delivery(${lit(row.office_id)}::uuid, ${lit(row.delivery_id)}::uuid)
                   -- A press that did not come through a production door (stamped synthetic) may only answer
                   -- test traffic: it must not bind a REAL question, whoever its subject resolves to.
                   and (not coalesce((select c.synthetic from public.inbound_commands c
                                       where c.command_id = ${lit(row.command_id)}::uuid
                                         and c.office_id = ${lit(row.office_id)}::uuid), false)
                        or app.harness_job(b.job_id))) q
        `)
          const r = (answered[0] as { r: Record<string, unknown> | null } | undefined)?.r ?? null
          await resolveNotification(db, row, action === 'approve' ? 'acted' : 'dismissed')
          done.push({
            commandId: row.command_id,
            action,
            outcome: r === null || r.error !== undefined ? 'unresolvable' : 'acted',
            note:
              r === null || r.error !== undefined
                ? // The same message can be answered on Slack and on Telegram.
                  // Answering twice is normal, not a fault, and saying "already
                  // answered" is the honest note for the second press.
                  String(r?.error ?? 'nothing was waiting on that message')
                : r.already === true
                  ? `already ${String(r.state)}`
                  : action === 'approve'
                    ? r.job_id === undefined
                      ? 'approved'
                      : `approved — queued as ${String(r.job_id).slice(0, 8)}`
                    : r.kind === undefined && r.approved === undefined
                      ? 'declined'
                      : 'declined; nothing was generated',
          })
          break
        }

        case 'more_detail': {
          await resolveNotification(db, row, 'acted')
          done.push({
            commandId: row.command_id,
            action,
            outcome: 'not_routed',
            note: "more_detail creates work, which is the router's decision, not this processor's",
          })
          break
        }

        default: {
          done.push({
            commandId: row.command_id,
            action: String(row.callback_action),
            outcome: 'noted',
            note: 'no handler for this action',
          })
        }
      }
    } catch (error) {
      // A press that threw before it was answered is released, so the next tick tries it again: a
      // claimed-and-lost approval is a question that looks answered and never was (review of Run 3, F4).
      // Answering is idempotent (hq_answer_blocker reports already), so a retry cannot double it.
      if (row.callback_action === 'approve' || row.callback_action === 'decline') {
        await db
          .execute(
            `update public.inbound_commands set processed_at = null
              where command_id = ${lit(row.command_id)}::uuid and office_id = ${lit(row.office_id)}::uuid`,
          )
          .catch(() => undefined)
      }
      throw error
    }
  }

  return done
}
