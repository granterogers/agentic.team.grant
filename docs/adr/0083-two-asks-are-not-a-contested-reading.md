# ADR-0083: two asks in one sentence are not a contested reading, and an asked question governs its own span

- Status: accepted, 7 December 2026 (issue #319)
- Code: `src/agents/intent.ts` (`ruleReading`, `asked`, `separateAsks`)
- Proof: `tests/agents/two-asks-are-not-contested-319.test.ts` (16 tests). It covers:
  - the issue's two sentences;
  - the frozen two-domain material, `scripts/sessions/twodomain.ts`, committed on 23 September, before the fix;
  - ten fresh sentences written after the fix;
  - the routing outcome;
  - the controls.

## Context

`classifyIntent` called a reading contested whenever more than one intent rule matched. A contested reading is
`confident: false`, and `routing_decisions_unconfident_stays_small` then caps the roster at one specialist. That cap is
right for a genuinely ambiguous message. It was wrong for a message that asked for two things:

> Find out how the three big competitors price their onboarding, and then tell me what that means for whether we
> should keep ours free.

This argued question, suggestion and light_investigation, so it read as contested, and one specialist was convened for a
research-then-strategy request. The delegation span (an earlier fix, recorded in `intent.ts`) had already taught the
classifier that the mood of a sentence is set by its main clause, but only at or above `assignment`.

## Decision

The intent class does not change: §6 still takes the cheapest reading. Only what counts as contested changes.

1. **An asked question governs its own span.** After "tell me" or "let me know" followed by whether, if or a wh-word,
   a suggestion or discussion rule is the content of the question. It is kept in the audit trail as
   `<rule> (inside the question)` and excluded from the reading. Only those two opinion moods are suppressed. A
   delegation, an investigation or a command inside the question still counts. Position decides: a suggestion BEFORE
   the question is the message's own.
2. **Two asks in one sentence are not contested.** This needs every clause, read alone by the same rules, to argue at
   most one class, and the clauses together to argue exactly the message's classes. All clauses that argue a class must
   be in one sentence. Then the reading is confident, and the reason says "one sentence with N asks, each in its own
   clause".
3. **The confidence cap is untouched.** It is enforced by a CHECK constraint and exists for a good reason. This ADR
   changes the input to it, never the cap.

## What stays contested, deliberately

- **A clause that is contested by itself**, such as "Maybe have a look at whether we should raise prices?" or "What if
  we moved the deadline?"
- **Two sentences**, such as "What is our margin? I need you to check." The delegation's own control requires it: a
  question that stands as its own sentence is the message's own.
- **A suggestion made before a question**, such as "We should keep it free. Tell me if you agree."

## Measured

Every turn in the 18 pure session corpora (319 sentences) was classified before and after. Three changed, all from
unconfident to confident, and no intent changed:
- the two research-then-strategy sentences;
- one "two tasks and a question" sentence (`rem-several`). It used to be routed to "ask rather than convene"; its
  question part is now routed by subject, like any other confident question. Task creation runs on its own path and is
  unaffected.

## Rejected

- **Loosening the confidence cap.** The cap is right, and the defect was upstream of it.
- **Treating any multi-clause message as uncontested.** "What is our margin? I need you to check." is one request about
  one thing, and #249 and #254 show what an over-broad rescue costs.

## What would reverse it

A real message where clauses in one sentence argue different classes and the reading really was ambiguous. If one is
found, prefer narrowing `separateAsks` (for example, to coordinators that mark a sequence) over removing it.
