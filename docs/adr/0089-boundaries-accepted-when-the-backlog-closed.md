# ADR-0089: the boundaries accepted when the backlog closed (#397, #412, #414, #415, #288)

- Status: accepted, 9 December 2026, under mission `BACKLOG-CLOSE-2026-12-09` (Grant: "anything that requires my input
  … create a recommendation and I approve that recommendation")
- Issues: #397, #412, #414, #415, #288
- Code: `web/studio/app.js` (the classic composer's addressee picker removed); test `tests/web/no-direct-addressing.test.ts`

Each of these Issues asked for a decision, not more code. The recommendation below is the decision. Each one also says
what would reopen it, so it is not mistaken for a permanent rule.

## 1. A typed "yes" in the dashboard or a live call binds by session and one open question (#397)

The forwarded and quoted cases are closed: Telegram quotes and `external_reply`, Slack unfurls and permalinks,
`copyMessage`, and Slack's `team_id` bound through `slack_workspaces` (ADR-0065). The only residual case is a free-typed
"yes" in the dashboard chat or a live voice call. It binds by the session plus "exactly one open question in the previous
turn's tree" (`app.open_questions_for_reply`, latest body in 1042), and it is refused whenever more than one question is
open. Both channels are the owner's own authenticated first-person sessions, with no forward or third-party path into
them. The question card's buttons already bind by id (`answer_blocker`, `p_blocker_id`).

**Decision:** accept this as the boundary. **Reopen if** either channel gains a way for text Grant did not type to arrive
as his turn: a paste-from-message feature, a shared session, or a second person in the same session.

## 2. Reasoning in the answer field: the layered guard is the boundary (#412)

Provider reasoning fields are ignored. `deliberationLeak` refuses strong evidence of deliberation. The structured answer
envelope (`src/providers/envelope.ts`) can be switched on per office through `system_config` key
`answers.envelope_offices` (0887), and it is on for the Sample. The measured leak rate was 0 in 4,254 answers. Widening the
envelope to Grant's office risks failed turns on fallback models with long prompts (2 of 12 came back empty in the
measurement), which is a worse failure than a rare leak.

**Decision:** keep the heuristic guard as the boundary for his office, and keep the envelope for the Sample. **Reopen if**
a leak reaches him: add his office id to `answers.envelope_offices`, which is a one-row change and needs no deploy.

## 3. The release gate is gate:safe plus verify:critical (#414)

`gate:safe` fingerprints every office before and after and fails if one moved. `verify:critical` holds the replica proofs
that guard tenant isolation, approvals, jobs, delivery, tasks and provenance. `npm run gate` spends model calls and presses
on live offices, so it is an end-to-end run the owner authorises (the production flags are set for that run only), not a
release gate.
`docs/testing/gate-reach.md` records this. The suites now use the TEST office or the Sample, and the inserts without an
office went from 272 to 0 (#403).

## 4. Grant speaks to the chief of staff; no page addresses a specialist (#415)

| Surface | State |
|---|---|
| Team HQ | Never sent addressing. The room shows the chief's voice (`bcMini.roomVoices`). |
| The classic page (`/classic`, unlinked) | Its "Ask: the whole team / <specialist>" picker is removed (this ADR). Every typed message goes to the chief. |
| Telegram | One bot listens. The six retired staff bots are switched-off rows. |
| Slack | One app. A leading mention is stripped (`src/slack/events.ts`). Colleagues post results under their own names, which the principle allows: they report, they are not addressed. |
| Server doors | `say_in_project(p_addressed_to)` and the voice function's `to`/`also` stay, for operator and harness use. About 15 containment proofs use them, and removing them would break those proofs with no user-visible gain. |

`tests/web/no-direct-addressing.test.ts` fails if a page draws an addressee picker or calls `chat.send`/`chat.ask` with
anybody named.

## 5. ContextPack is not built (#288)

A plan's context is assembled per executor. Nothing measured shows two executors in one plan reading inconsistent
context, and the Issue was labelled optional-future. **Decision:** do not build it. If it is ever built, it is assembled
in memory per run and never persisted (the lesson of `public.relations`). **Reopen if** a defect is measured where two
executors in one plan act on different context.
