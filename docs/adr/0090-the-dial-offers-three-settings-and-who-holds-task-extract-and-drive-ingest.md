# ADR-0090: the dial offers three settings, every specialist holds task.extract, and drive.ingest is the office's alone

- Status: accepted, 9 December 2026 (#387; recommendation approved under mission `BACKLOG-CLOSE-2026-12-09`)
- Migration: `1163_the_dial_offers_only_the_settings_that_differ.sql`
- Code: `web/studio/settings-copy.js` (`autonomy`, `autonomyRetired`, `dialShows`), `web/studio/settings.js` (fallback),
  `web/studio/app.js` (the dial card and its confirmation), `web/studio/settings-ui.css` (`.st-choices`, `.st-dial-note`)
- Proofs: `scripts/isolated/authority.ts` sections 14 and 15, `scripts/isolated/authority-characterization.ts`,
  `tests/web/autonomy-dial.test.ts`
- Builds on: 0421 (the matrix), 0612 (internal work proceeds at `suggest`), 0646 (the dial's sentences), 0741
  (`hq_autonomy_set`), 0863 (`provision_person_office`), ADR-0053

## Context

The dial (`public.autonomy_level`) has four values, and `public.autonomy_policy` answers each of them at each action
level. Grant's decision of 30 September 2026 (0612) made `suggest` x level 1 proceed. From that day the `suggest` and
`act_with_review` rows have been identical:

| | level 0 | level 1 | level 2 | level 3 |
|---|---|---|---|---|
| `suggest` | proceed | proceed | ask | ask |
| `act_with_review` | proceed | proceed | ask | ask |

Nothing else in the office reads the dial: `app.authorize_effect` and `app.may_act_in` look the verdict up in that table
and name no setting. Yet `app.autonomy_choices()` and the page offered the two as different promises, "Ask me first"
and "Act, then show me", and the second promised that routine work would "land in front of you afterwards", which
nothing does differently from the first.

Separately, two enabled capabilities had no specialist holder. `task.extract` (level 1, internal, in reply) was granted
to every specialist only in person offices made by `app.provision_person_office` (0863); the first person office was
made by a migration and its specialists never received it, so `app.authorize_effect` refused any plan step that named a
specialist for it (`specialist_not_granted`). `drive.ingest` (level 2 since 0612) is performed by the `drive.watch`
duty, as the office, and is not in reply (0508).

## Decision

1. **The dial offers three settings: Watch only (`observe`), Ask me first (`suggest`), Act (`act`).** Each one does
   something the other two do not. `app.autonomy_choices()`, the page's fallback and its words drop
   `act_with_review`.
2. **`act_with_review` stays a valid stored value.** The enum value, its four policy rows and `hq_autonomy_set`'s
   acceptance of it are kept, so an office or project already set to it keeps working exactly as before. No setting is
   rewritten: `autonomy_settings` is the history of what a person chose, and nobody chose `suggest` there.
3. **The page shows a held `act_with_review` as "Ask me first", with one plain sentence:** *This was set to “Act, then
   show me”. That setting now does exactly what “Ask me first” does, so it is shown as “Ask me first”. Nothing the team
   does has changed.* The dial is drawn as one stacked list of three, because it sits in a column of about 340px. This is the honest option because it is true at every level: showing the dial with nothing
   chosen would say the office has no setting, and quietly writing `suggest` would record a choice nobody made.
   Pressing "Ask me first" saves `suggest`, which changes nothing the team does. Only "Act" widens, so only "Act" asks
   for confirmation.
4. **Every permanent specialist in every active person office holds `task.extract`,** with 0863's filter
   (`active and permanent and not is_fixture`, tool enabled), written idempotently. New offices already receive it.
5. **`drive.ingest` is office-only by design.** Nothing grants it by default. A plan step that names a specialist for it
   is refused as `specialist_not_granted`, and that refusal is the intended answer: material arriving from somebody
   else's system is not an instruction, and the office's own duty is what asks about it. A person may still grant it to
   a colleague from the Team page; that is their decision, not a default.

## What is pinned

- The dial offers exactly `observe, suggest, act`, and `act_with_review` resolves as `suggest` at every level (1163's
  control block, and both isolated proofs). If somebody later gives `act_with_review` a behaviour of its own, these go
  red, and the page's sentence must be rewritten before they are made green again.
- A project set to `act_with_review` through `hq_autonomy_set` reads back as that value and is answered as a `suggest`
  project is answered, for one tool of each level.
- Every specialist holds `task.extract`; the grant is what lets a specialist's step through (removing it refuses);
  the grant lifts neither the outside-audience floor nor the dial (`observe` still refuses).
- No specialist holds `drive.ingest`; a step naming one is refused; the office itself is asked, not refused.

## Rejected

- **Give `act_with_review` a behaviour of its own** (for example, letting reviewed diary or Notion writes proceed and
  be shown afterwards). That is a new authority over outward effects, which needs its own decision and a review surface
  that does not exist yet. If it is ever wanted, it comes back as a new setting with a new ADR, not as a revival of
  an old sentence.
- **Remove the enum value.** It would break existing rows, `hq_autonomy_set`'s callers and every replica proof that sets
  it, for no change in behaviour.
- **Rewrite stored `act_with_review` rows to `suggest`.** It would record a choice nobody made.

## Deferred: the outside-audience floor comes from the model's declaration

`app.authorize_effect` holds one explicit floor: an effect whose `p_audience` is `outside` never proceeds on its own.
That audience is declared by the planner (the model), not derived from where the effect actually goes. A delivery
capability whose destination is outside the office is protected today by its level (2 or 3) and, where set, by
`tool_permissions.scoped` (one destination at a time, 0640), not by the floor. Deriving the audience from the
destination (the recipient, channel or connected system the step names) would make the floor independent of what the
model says about itself. This is recorded as a follow-up Issue and is not decided here.

Settled by ADR-0093 (#514, migration 1167): for a delivery, the boundary is now given the larger of the declared
audience and the one the destination proves, and an unknown destination is outside.

## What would reverse this

A decision by Grant to make "Act, then show me" mean something the policy table can express differently from `suggest`.
That would be a new migration changing the `act_with_review` rows, a new entry in `app.autonomy_choices()`, a new
sentence in `settings-copy.js`, and these pins rewritten as the new property, in one change.
