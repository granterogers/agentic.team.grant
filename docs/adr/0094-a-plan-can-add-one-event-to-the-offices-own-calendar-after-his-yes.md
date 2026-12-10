# ADR-0094: a plan can add one event to the office's own calendar after his yes to the exact event

- Status: accepted, 10 December 2026
- Issue: #519 (the calendar half; the MCP `tools/call` half stays refused, as ADR-0093 says)
- Supersedes: the `calendar.write` deferral in ADR-0093 (`0093-a-plan-can-post-write-a-page-or-a-note-after-his-yes-and-calendar-and-mcp-still-wait.md`)
- Migration: `1177_a_plan_can_add_one_event_to_the_offices_own_calendar_after_his_yes.sql`
- Code: `src/agents/plan-event.ts` (`eventFromStep`, `eventBinds`, `eventShown`, `writePlanEvent`), `src/agents/perform.ts`
  (the `calendar.write` executor, `calendarEventToMake`), `src/agents/goal.ts` (`PlanStep.event`, `eventShape`, the
  planner's rule 9 and the office zone it is given), `src/google/calendar-events.ts` (`findPlanEvent`,
  `insertPlanEvent`, `PLAN_STEP_TAG`)
- Tests: `tests/agents/an-event-is-shown-before-it-is-added.test.ts`; replica proof `plan-calendar-519` (extended tier)

## Context

ADR-0093 left `calendar.write` refused at compile for two reasons. A plan step had no structured inputs, so an event's
title, time and guests could only come from a model's prose, and the office trusts no parser to turn that into a time.
And Google was disconnected in production. Google has been reconnected. This ADR settles the first reason.

## Decision

1. **The event is structured fields on the step, not prose and not a separate step.** The planner's `calendar.write`
   step carries `"event": {"title", "start", "end", "attendees"}`, with start and end as wall-clock times
   (`YYYY-MM-DDTHH:MM`) in the office's zone. `validate` keeps those four fields and their types only on a
   `calendar.write` step (`eventShape`); a calendar id, an invitation setting or anything else the model adds is dropped.
   An earlier "compose the event" step was considered and not taken: it would need a new registry capability, and the
   unasked-draft filter (`withoutUnaskedDrafts`) would drop a `draft.create` used that way from "put X in my calendar",
   taking the calendar step with it. Structured fields on the step answer the actual gap (no structured inputs), travel
   with the plan as data, and are recorded as the validated `event` on the step's observation in `job_steps`. The
   event never comes from an earlier step's text: that would be parsing prose again. So
   `tests/agents/every-dependent-step-consumes.test.ts` names `calendar.write` as self-contained, and checks that it
   carries nothing from upstream into what it writes.

2. **Code decides whether the fields are an event, strictly, when the step runs (`eventFromStep`).**
   - The zone is the office's (`officeTimezone`). A time with no offset is read in it; a time carrying another offset is
     refused, never converted. A wall time the clocks skip is refused. Times are to the minute.
   - It starts in the future and within 365 days, ends after it starts, and lasts at most 12 hours.
   - The title is 1 to 200 characters and carries no outside-material marker.
   - At most 20 guests, each a bare, plausible address; they are lowercased, listed once and sorted.
   Anything else ends the step with an Observation that says what is missing. Nothing is asked and nothing is written.
   The planner is told today's date in the office's zone so it can write "Tuesday" as a date (rule 9), and to put a
   missing day or time in `unreachable` rather than guess. The question is the check on a wrong date: it spells out the
   weekday, the date with its year, the times, the zone and how many days away it is.

3. **gmail.draft's pattern (ADR-0087, ADR-0093).** `consent` builds the event and the question; `compile` binds
   `{calendar, title, start, end, zone, attendees, invitations: 'none'}` into the approval fingerprint and always asks
   (`alwaysAsk`). That holds at a dial that would let the work act, and against the diary duty's standing yes for
   `calendar.write` (0424). `run` checks `app.action_answer` for the same fingerprint before it writes (`saidYesTo`). Any
   change to a bound field is a new question.

4. **Only the office's own calendar.** The calendar is always `primary`, the calendar of the Google account the office
   is connected to. It is never `calendar.calendar_id` and never an id from the plan. The token is read on the claimed
   job's authority (`withJobScope`), so another office's job is never served this office's Google. The step needs
   `calendar.enabled` and a calendar write scope, and says so if either is missing.

5. **One new event, and no invitation email (`sendUpdates=none`).** An invitation is a message to the guests, and a plan
   step does not send messages. The question says no invitation is sent, and also that a guest on Google Calendar may
   still see the event appear in their calendar. The event carries only what he was shown: the title, the times, the
   zone and the guests. It has no description, and guests cannot invite others. A plan step never changes, moves or
   deletes an event. The undo is stated before he answers: delete the event in Google Calendar, and choose not to notify
   the guests.

6. **At most once.** The event carries a private tag (`agenticPlanStep` = the job, the step and the fingerprint). This
   tag is distinct from the project-calendar sync's `agenticEventId`, so that sync can never adopt or delete a plan's
   event. The write is also claimed in `job_steps` under the same key. A run first asks Google for the tag: an event
   found there means nothing is written, which covers a crash after Google accepted the event. If the claim is already
   finished, nothing is written either, so an event he deleted is not made again. If the write may or may not have
   reached Google (a dropped connection or a 5xx), the claim is left open: the next run finds the event by its tag, or
   is parked (`needs_reconciliation`) and never sends a second event.

7. **Who it reaches is read from its guests (#514).** The executor names `to.calendar('primary', guests)`.
   `app.destination_audience` reads that as `office` only when every guest is provably the office's own; any other guest
   makes it `outside`. Outside still asks, because the step always asks, and his yes to the exact fingerprint lets it
   proceed (proved in `plan-calendar-519`). `calendar.write` is deliberately not in the validator's `DELIVERS_TO_PEOPLE`.
   Booking a meeting with a client is ordinary work, and the floor plus the always-ask question are what protect it.
   Rule 9 tells the planner this, so rule 6 does not push it to refuse such a step.

8. **1177 makes the registry say this.** It changes the row's description, whose first sentence the planner reads, so
   that sentence says what the step carries and names no dotted tool. It replaces the verb "never a timed event" with
   what a plan step may and may not do, and names the executor in `delivered_by` next to the two jobs that already
   deliver it. Level, `enabled`, `in_reply` and `scoped` are unchanged. The migration checks its own result and can be
   applied twice.

## Consequences

- A plan can add "Site visit, Tuesday 15:00 to 16:00, with dana@client.example" to his calendar. He reads the event in
  words, and nothing happens until he says yes to exactly that event.
- A single-step plan still goes to the conversational cascade, not to a plan (`planAndPursue` starts a plan of two or
  more steps). So a bare "put X in my calendar" reaches this executor only when the planner composes it with another
  step, for example reading the calendar first. Letting a lone `calendar.write` step run as a plan is a separate decision
  and is not made here.
- One live run on the TEST office, with Google connected, is still owed (#519 item 4).
- All-day events are not made by a plan step. A dated task still reaches the diary as an all-day event through the hourly
  sync (ADR-0020).
