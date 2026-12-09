# ADR-0088: a request the office answered with a question waits on Needs me, and a to-do is only ever offered

- Status: accepted, 9 December 2026 (owner decisions on #300 "ship it" and #292 "ask, never auto-create", mission
  `BACKLOG-CLOSE-2026-12-09`)
- Migration: `1160_a_request_the_office_answered_with_a_question_waits_on_needs_me.sql`
- Code: `src/agents/offer-todo.ts`, `src/handlers/todo-offer.ts`, `src/handlers/instruction.ts` (the end of an answered
  turn), `src/simulation/{dimensions,evaluate,transport}.ts`
- Proofs: `scripts/isolated/ux-be/21-a-request-answered-with-a-question-waits-on-needs-me.sql` (gate entry
  `ux-a-request-answered-with-a-question-waits-on-needs-me`); tests `tests/agents/an-obligation-stated-as-a-fact-is-offered.test.ts`,
  `tests/handlers/todo-offer.test.ts`, `tests/simulation/offered-is-its-own-verdict.test.ts`

## Context

**#300.** Over 30 days of real traffic, 57 turns ended with a question and 49 had nothing canonically pending, so nothing
was on Needs me or the Governance page. Broken down, 44 of those were the office being conversational (a `question`
answered with a clarifying question, a `thought` or `suggestion` met with "shall I?", a greeting). Five were "you asked
me to do something, I could not, and I need an answer before I can": roughly one every six days.

**#292.** An obligation stated as a fact ("the funding officer is going to want that paperwork before the tenth") and
several pieces of work stated as prose both fell through to the unrecognised `thought`, and got a pleasant remark. The
office already knew it had not understood (`Classification.recognised` is false) and did nothing with that. #289
records that a false positive here costs the person the work, and `noaction.thinking-aloud` is a real family.

## Decision

1. **Waiting on you is three canonical facts, the prose last** (`app.raise_unanswered_request`): the turn's routing
   decision is `direct_command` or `assignment`; nothing (task, document, blocker, impediment) exists in its correlation
   family; and the answer's last sentence ends in a question mark. A colleague's branch and harness traffic never
   qualify. Every condition is decided in SQL, so the caller (the #211 point in `instruction.ts`, where an actionable
   turn ends having done nothing) cannot widen it.
2. **It is a continuing blocker** (`work_can_continue = true`, so no to-do is filed), ONE per job ever, on Needs me,
   with one button, "Leave it", which closes it and does nothing else. The answer itself is given in the conversation.
3. **It closes itself** when he writes again in the same conversation (threaded as `app.conversation_before` threads)
   or when an effect lands in the family. A page of things already answered conversationally is worse than an empty one.
4. **The reply that asked is not given buttons bound to it**: `app.open_approval_for_job` skips the kind, so Approve on
   that message cannot press "Leave it".
5. **A to-do is offered, never filed.** When a turn was not recognised, ended having done nothing, and the person's own
   words name a counterparty, a deliverable and a resolvable date, or two or more clauses of work in three closed,
   clause-anchored shapes, the reply ends with a question composed in code ("Shall I make that a to-do: send the funding
   officer the paperwork, due the 10th?"), asked as a blocker with the plan step's options (`STEP_OPTIONS`). A yes files
   the to-dos in SQL (`app.answer_todo_offer`, through `app.task_add`, the function `app.hq_task_add` calls, with the
   question's project and job); a no files nothing. The offer is asked only when the database can perform the answer.
6. **The harness scores an offer as its own verdict, `offered`**, never a pass: it counts against the rate as a failure
   does and is printed apart. Offering on a message that asked for nothing is a failure, which is what holds the negative
   control at 100%.

## Consequences

- Roughly one new Needs me row every six days, additive: no existing row or reader changes behaviour except
  `app.open_approval_for_job`, which now skips one new kind.
- `task.implied` moves from 0/2 failing to 0/2 failing-or-offered (2 offered); `task.extract` from 1 fail to 1 offered;
  `noaction.thinking-aloud` stays 2/2 (seed 1, comprehension door). No family in the default, held-out or seed-77
  corpora is offered falsely.
- Deploy order: migration 1160 before the worker. A worker without the migration offers nothing and raises nothing
  (both are guarded), so the reverse order is safe but inert.

## What would reverse this, and why not to

- Widening the cut to `question`, `thought` or `suggestion` intents puts the office's politeness on the page and buries
  the five that matter (#300's measurement).
- Filing the offered to-do without asking reopens #289's false-positive cost, and the detector is deliberately narrow
  because of it: a miss costs a to-do he adds himself.
- Scoring `offered` as a pass would let a family improve its number by asking instead of understanding.
