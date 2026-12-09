# ADR-0093: who a delivery reaches is read from where it goes, not only from what it says (#514)

- Status: accepted, 9 December 2026 (#514; recommendation pre-approved by Grant)
- Migration: `1167_who_an_effect_reaches_is_read_from_where_it_goes.sql` (`app.destination_audience`, `app.office_address`)
- Code: `src/agents/destination.ts` (which capabilities deliver, the larger-of rule), `src/agents/approval.ts` (`mayAct`
  asks the destination, `governOutward` passes it), `src/handlers/approval-gate.ts` (`EffectAsk.destination`,
  `mayStart`), `src/handlers/attach-gate.ts` (`attachDestination`), `src/agents/perform.ts` (`Executor.destination`,
  `gmail.draft`), and the callers in `calendar-events.ts`, `calendar-tasks.ts`, `tasks-sync.ts`, `notion-import.ts`,
  `notebook.ts`, `generate-gate.ts`, `plan.ts`
- Proofs: `scripts/isolated/outside-floor-from-destination.ts` (critical tier), `tests/agents/outside-floor-from-destination.test.ts`
- Settles: the follow-up ADR-0090 deferred ("the outside-audience floor comes from the model's declaration")

## Context

`app.authorize_effect` holds one floor that no dial setting lifts: an effect whose `p_audience` is `outside` never
proceeds on its own (0611; authority proof §2 and §11). That audience was only ever declared. For a plan step the planner
(a model) declared it; every handler that asks through `governEffect` or `mayStart` declared `office` whatever it was
writing to; `governOutward` declared nothing. A delivery that reached a client but said `office` was protected only by
its capability's level, and at the dial setting `act` a level-2 delivery proceeds.

## Decision

1. **For a capability that delivers, the audience is derived from the destination, and the boundary is given the
   larger of the declared and the derived audience** (`null < office < grant < outside`). A declaration can still add
   the question; it can no longer remove one. The delivering capabilities are `slack.post`, `calendar.write`,
   `notebook.write`, `notion.write`, `task.board.write` and every `gmail.*` capability (a prefix, so a Gmail capability
   added later is covered; Gmail reads are unaffected because the floor starts at level 1). Every other capability keeps
   its declared audience exactly as before.
2. **Unknown is outside.** A delivery that names no destination, names one of a kind its capability does not deliver to
   (a notebook for a Slack post), names one the office's records cannot prove is its own, or whose derivation cannot be
   read (the function missing, an error), is outside. Forgetting to say where fails closed, and the failure can only add
   a question.
3. **What counts as inside, per destination.** Inside only when the office's own records prove it:
   - **email** (gmail.*): every recipient is the office's own address: its person's sign-in address, or the account of a
     connection the office made (`integration_connections.account_ref`). **No domain counts.** A domain is shared with
     strangers (`gmail.com`), and the office keeps no register of domains it owns; an empty recipient list is outside.
   - **calendar**: the office's own calendar (`primary`, which is the connected account's own; an address of the office;
     or, for the operator's office, the deployment's configured `calendar.calendar_id`), with an attendee list that is
     stated (empty is fine) and holds only the office's own addresses.
   - **Slack**: a channel mapped in a workspace this office installed, whose members (read from Slack by the caller) are
     all this office's own Slack person identities or its own bot. The office keeps no record of channel membership, so a
     channel named without its members is outside.
   - **notebook / Notion**: one attached, enabled, to a project of this office. Attaching is a person's act of connecting
     it; nothing else, including a standing yes, makes a destination inside (a person can say yes to writing into a
     client's space, and that yes must not lift the floor; 0640 already refuses a scoped yes for an outside audience).
   - **task board**: the Vikunja board the deployment is connected to, for the operator's office only (connecting it is
     an operator-only act, and the settings are the deployment's).
   - **attach**: attaching a link writes the office's own record of a project and reaches nobody. Every later write to
     what was attached is asked about with that notebook or database as its destination.
   - **a reply draft** (`gmail.draft`): its recipient is the sender of the message it answers, and the step deliberately
     carries no address (`MailRef`), so it is outside. A draft already waits for his yes to its exact words, so this adds
     no question; the reason recorded is now the true one.
4. **Where the derivation lives.** The tool-to-destination mapping is TypeScript beside the capability registry
   (`src/agents/destination.ts`); the inside/outside answer is a separate SQL function, `app.destination_audience(office,
   destination)`, which names destination kinds and never a tool, and which the CALLER (`mayAct`, the one door every
   effect goes through) consults before it asks the boundary. **`app.authorize_effect` is not changed and still names no
   tool** (authority §11); its signature and every other rule in it are untouched.

## What is pinned

- `outside-floor-from-destination` (critical tier): the derivation kind by kind with a positive control for each, one
  office's records never inside for another; at `act` with a standing yes, an outside destination asks whether declared
  inside, undeclared or unnamed, an inside one proceeds as before, a declaration still adds the question, an internal
  capability is untouched; the real plan executor's reply-draft step reaches the boundary as outside whether declared
  `office` or undeclared, and an internal step still performs; a person's own turn writes into the attached notebook and
  not into an unprovable one; a scoped standing yes does not carry an outside destination; neither the boundary nor the
  derivation names a tool. Run against the pre-change wiring it fails 10 of 35.
- The unit tests pin the larger-of rule, the strict reading of the answer, and that `mayAct` sends `outside` when the
  derivation is missing, errors, or is never asked because no destination was named.

## Rejected

- **Change `app.authorize_effect` to derive the audience itself.** It would have to name tools or destinations, which
  §11 forbids so that the rule stays a row rather than a branch, and it would put a second meaning into the one function
  every effect depends on.
- **Count an office-owned domain as inside.** There is no register of owned domains and no surface to keep one; deriving
  "owned" from the person's own address would make every `gmail.com` address inside. If wanted, it returns as a table
  the person edits, with its own ADR.
- **Count a standing yes as proof a destination is inside.** A yes to writing somewhere is not a statement about who is
  there, and would let one answer lift the floor for good.
- **Derive only when a destination is given.** A new delivery that forgot to name one would silently keep the old,
  declared-only behaviour; making the absence outside is what makes the floor independent of the caller.

## Consequences

- Nothing that proceeded before to a destination the office can prove is its own now asks: the handlers name their
  destinations (the attached notebook, the attached Notion databases, the connected board, the office's own calendar),
  and each resolves inside from the records that already gated them.
- A Slack post or a calendar invitation to anyone outside the office asks at every dial setting, as an email always did
  in effect (gmail.send is level 3 and off).
- Order of release: the migration before the worker, as for every boundary change. A worker that reaches a database
  without 1167 reads every delivery as outside and asks; it never proceeds where it should not.

## What would reverse this

A decision that some destination the records cannot prove is the office's should nevertheless count as inside. That is
a new kind (or a new record the person keeps, such as owned domains or channel membership) in `app.destination_audience`,
a positive and a negative control in the proof, and this ADR amended, in one change.
