/**
 * Asking "Shall I make that a to-do?" where an unrecognised turn would otherwise end in prose (#292).
 *
 * `agents/offer-todo.ts` finds the words; this puts the question where it can be answered: a blocker with the plan
 * step's own options (`STEP_OPTIONS`, "Yes, do it" / "No, leave it"), so the Telegram and Slack buttons, the dashboard
 * and a typed "yes" (the open-question reader in `instruction.ts`) all answer it through `app.hq_answer_blocker`. What
 * a yes PERFORMS is written here as data (`on_answer` kind `todo.offer`, one payload per to-do) and done in SQL by
 * `app.answer_todo_offer`, through `app.task_add` with the question's own project and job. Nothing is filed until then.
 *
 * An offer may only promise what the press can perform. So the question is asked only when the database can perform
 * the answer (migration 1160 is applied), and only when the blocker was actually written: a reply that asks a question
 * nobody can answer is the defect this repository has recorded nine times.
 */

import type { TodoOffer } from '../agents/offer-todo.ts'
import { STEP_OPTIONS } from '../agents/perform.ts'
import type { SqlExecutor } from '../db/executor.ts'
import { raiseBlocker } from '../inference/record.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`

/** The kind of `on_answer` a yes performs, and the action fingerprint that keeps it one question per job. */
export const TODO_OFFER_KIND = 'todo.offer'

export interface AskedOffer {
  /** The question that ends the reply. */
  readonly sentence: string
  /** The blocker that asks it, so the message is recorded as asking THAT question. */
  readonly blockerId: string
}

/**
 * Raise the question for an offer and return the sentence that ends the reply, or null when it cannot be asked.
 *
 * Never throws: a turn that could not ask still has its answer, and losing the reply to protect an offer would be the
 * wrong way round.
 */
export async function askToMakeTodos(
  db: SqlExecutor,
  ctx: {
    readonly jobId: string
    readonly projectId: string | null
    readonly offer: TodoOffer
    readonly staffSlug: string
  },
  raise: typeof raiseBlocker = raiseBlocker,
): Promise<AskedOffer | null> {
  const performs = await db
    .execute(
      `select to_regprocedure('app.answer_todo_offer(uuid,uuid,text,text)') is not null as ok`,
    )
    .then((r) => (r.rows[0] as { ok?: unknown } | undefined)?.ok === true)
    .catch(() => false)
  if (!performs) return null
  try {
    const blockerId = await raise(db, {
      jobId: ctx.jobId,
      ...(ctx.projectId === null ? {} : { projectId: ctx.projectId }),
      requestedAction: ctx.offer.sentence,
      whyNeeded:
        ctx.offer.kind === 'obligation'
          ? 'You mentioned it as something owed, and nothing has been filed. Nothing is made unless you say yes.'
          : 'You described the work in passing, and nothing has been filed. Nothing is made unless you say yes.',
      consequencesOfDelay: 'Nothing. Until you answer, no to-do is made.',
      approvalOptions: [...STEP_OPTIONS],
      declineOption: STEP_OPTIONS[1],
      actionFingerprint: TODO_OFFER_KIND,
      originatingAgent: ctx.staffSlug,
      workCanContinue: true,
      onAnswer: {
        option: STEP_OPTIONS[0],
        kind: TODO_OFFER_KIND,
        payloads: ctx.offer.todos.map((t) => ({
          title: t.title,
          ...(t.due_on === null ? {} : { due_on: t.due_on }),
        })),
      },
    })
    return { sentence: ctx.offer.sentence, blockerId }
  } catch (error) {
    // Not asked, and recorded where Governance reads it rather than vanishing (#211).
    const why = (error instanceof Error ? error.message : String(error)).slice(0, 300)
    await db
      .execute(
        `select app.cannot(${lit(ctx.jobId)}::uuid, 'not_capable', 'ask whether to make it a to-do',
           ${lit(ctx.staffSlug)}, ${lit(`the question could not be written: ${why}`)}, null)`,
      )
      .catch(() => undefined)
    return null
  }
}
