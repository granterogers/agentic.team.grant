# ADR-0086: what the QA handoff of 7 December settled, so it is not undone by accident

- Status: accepted, 9 December 2026 (Team HQ QA handoff, 7 December 2026; Grant's verdicts of 8 December)
- Releases: 0.195.0 to 0.211.0. Each finding's state is in `docs/HANDOFF.md` (entry of 9 December).
- Migrations: 1148 to 1159
- Proofs: `verify:qa-1207-f19`, `verify:qa-1207-f57`, `verify:qa-1207-saves`; replica proofs `scripts/isolated/ux-be/18`,
  `19` and `20` (extended gate)

## Context

A person spent a day using Team HQ as a stranger would. They filed 69 findings (F01 to F69) and a ranked UX scheme.
Grant ruled ranks 1 to 5 "Do now" and the rest "Later", except for some small copy and keyboard items. Most fixes are
ordinary bug fixes, and their commits say why. The rules below are choices, though: someone tidying the code later
could reverse one and not notice what it was for.

## Decisions

1. **One press stops a repeating reminder, and Undo is offered (F57, 0.209.0).** Stop repeating used to need a second
   press within about a second. Now the series stops at once. A toast offers Undo for eight seconds, and it sits outside
   everything a redraw replaces, so a redraw cannot take Undo away. Remove keeps its two-press confirmation, keyed by
   what it would do rather than by the button, so it survives a redraw. Do not go back to two presses for Stop: a
   stopped series is fully reversible, and a deleted to-do is not.
2. **Reminders keep the office's clock and say which one (1157).** Every My Tasks item carries the office zone. The
   zone is named once above the list. A UTC office reads "Times are shown in UTC". Whether the office zone should follow
   the person when they travel is Grant's decision, and it is not made here.
3. **An archived project stops asking (1158).** `app.project_live` is the one test. My Tasks, due reminders, pending
   decisions and the "needs you" counts leave out rows of an archived project. Nothing is written to those rows, so
   unarchiving brings them all back. Do not archive or delete the rows themselves.
4. **Every request in Settings → Requests can be answered there (1156, F69).** A decision waiting in Settings carries
   its own answers. A request with no answer buttons is a dead end and counts as a defect.
5. **Search reads inside documents (F31, 0.208.0).** An office search matches a document's passages as well as its
   title. A search that failed is asked again after ten seconds rather than showing "no results".
6. **A drawing that changes the size it is measured at settles (F19, 0.210.0).** The calendar's large and medium
   drawings each measured the other's box and flipped about 36 times a second. Every flip replaced the page and lost
   the focus. Rule: a second size flip within 1.5 s settles on the smaller size for that viewport. Any module that picks
   its drawing from its own box must obey it. `verify:qa-1207-f19` fails without it.
7. **Each Settings tab has its own address (F09).** Closing Settings restores the address the person came from. A sheet
   that leaves the address behind breaks Back and reload.
8. **A layer gives the focus back to what opened it (F60, F11).** Escape closes the frontmost layer and returns focus
   to that layer's own trigger, never to a landmark.
9. **A new to-do appears the moment it is sent (F20).** A refused save takes it away again and says why. The add form
   used to show nothing for about three seconds.
10. **Chores the office writes are written in words (1159, F05).** A reconnect chore reads "Reconnect Google Calendar"
    (`app.service_words`), never `google_calendar — oauth_client`. It is found again by its key, not its title, so the
    title can change. My Tasks marks office chores "From the office" and folds repeats of a finished one into a single
    line with a count.
11. **Bookkeeping stays out of Activity (F68).** The worker's commit receipts ("Recorded a finding") are hidden behind
    a "Show system lines" toggle. Activity is for things that happened to the person's items.
12. **Which office you are in is always named (F01).** The header reads "Your office" or "Sample office · read only".
    The signed-in address is in the tooltip, not the header, because the full address squeezed the project name off a
    narrow header.

## Consequences

- F17 (Activity credits "You" for a to-do the team added in chat) is deferred. The ledger would have to record who
  made each addition, and it does not yet.
- A layout where modules overlap is allowed by design (free canvas). It is not a regression.
