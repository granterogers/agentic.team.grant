-- 1177 — a plan can add one event to the office's own calendar, after his yes to the exact event (#519, ADR-0094)
--
-- `calendar.write` was granted and nothing in `src/agents/perform.ts` performed it as a plan step, so the planner was
-- shown it as NOT YET BUILT (ADR-0087, ADR-0093 deferred it: a plan step had no structured inputs, and Google was
-- disconnected). The step now carries its event as structured fields (a title, a start and an end as wall-clock times
-- in the office's zone, and guests' addresses), which code reads strictly (src/agents/plan-event.ts) and never parses
-- out of prose. The executor follows gmail.draft's pattern: it shows Grant the event in words (the day, the time in the
-- office's zone, the length, every guest, which calendar, that no invitation is emailed, and how to undo it), waits for
-- his yes to exactly that whatever the dial or the diary duty's standing yes says, checks that yes again itself, and
-- adds ONE new event to the connected account's own primary calendar, at most once. It never changes, moves or deletes
-- an event, and it never sends an invitation (sendUpdates=none).
--
-- So the row says what performs it (0298) and what a plan step needs (0368), in the words the planner reads: it is
-- shown the FIRST SENTENCE of a description (`catalogueSheet`), so that sentence carries the shape and no dotted tool
-- name. The three verbs 0277 wrote for the diary sync stay; the fourth ("never a timed event") is no longer true and is
-- replaced by what a plan step may and may not do.
--
-- Nothing else changes: not the level (2), not `enabled`, not `in_reply`, not `scoped`, no staff grant, no standing
-- authorization, no other row.

begin;

do $g$
begin
  if not exists (select 1 from public.tool_permissions where tool = 'calendar.write') then
    raise exception '1177: there is no calendar.write row; nothing was changed';
  end if;
end
$g$;

update public.tool_permissions
   set description =
         'Add one new event, with the title, times and guests the step carries, to the office''s own Google Calendar '
         'once Grant has approved it. The step must carry an event: a title, a start and an end as wall-clock times in '
         'the office''s time zone, and the email addresses of any guests written in the request; never guess a day, a '
         'time or an address. He is shown the event in words and asked before anything is added, whatever the autonomy '
         'setting says, and no invitation email is sent. It never changes, moves or deletes an event. Separately, dated '
         'tasks reach the diary as all-day events on the hourly sync, and a project''s own events are kept in step with '
         'Google.',
       verbs = array[
         'on the hourly sync, put a task that has a DATE into the diary as an all-day event',
         'move that event when the date changes, and remove it when the task is done',
         'only ever touch events the office created, matched on a stored tag',
         'as a step of a plan, add one new timed event to the office''s own calendar after Grant''s yes to its exact title, time and guests',
         'never in a reply, never another calendar, never an invitation email, and never change, move or delete an event from a plan'
       ],
       delivered_by =
         'src/agents/perform.ts, the calendar.write plan step, through src/agents/plan-event.ts and '
         'src/google/calendar-events.ts (one new event on the primary calendar, sendUpdates=none, claimed in job_steps) '
         'only after his yes to the exact event; job kinds google.write_calendar_tasks and calendar.sync_events'
 where tool = 'calendar.write';

-- Drive it: the row says what it should, and nothing else moved.
do $drive$
declare
  r record;
begin
  select tool, enabled, level, in_reply, scoped, delivered_by, description, verbs,
         split_part(description, '.', 1) as first
    into r
    from public.tool_permissions where tool = 'calendar.write';
  if position('src/agents/perform.ts' in r.delivered_by) = 0
     or position('src/agents/plan-event.ts' in r.delivered_by) = 0 then
    raise exception '1177: calendar.write does not name what performs it: %', r.delivered_by;
  end if;
  -- The jobs that already deliver it are still named (0298), so check:callers-style readers lose nothing.
  if position('google.write_calendar_tasks' in r.delivered_by) = 0
     or position('calendar.sync_events' in r.delivered_by) = 0 then
    raise exception '1177: calendar.write no longer names the jobs that deliver it: %', r.delivered_by;
  end if;
  if r.level <> 2 or not r.enabled or r.in_reply or r.scoped then
    raise exception '1177: calendar.write moved: level %, enabled %, in_reply %, scoped %',
      r.level, r.enabled, r.in_reply, r.scoped;
  end if;
  /*
    `catalogueSheet` shows the planner what comes before the first full stop, cut at 150 characters, so a dotted tool
    name in the first sentence would cut it short. It fits, and it says what the step needs.
  */
  if length(r.first) > 150 or length(r.first) < 60 then
    raise exception '1177: the first sentence of calendar.write is % characters: %', length(r.first), r.first;
  end if;
  if position('one new event' in r.first) = 0 or position('own Google Calendar' in r.first) = 0
     or position('the step carries' in r.first) = 0 then
    raise exception '1177: the first sentence of calendar.write does not say what it needs: %', r.first;
  end if;
  if r.first ~ '[a-z]+\.[a-z]+' then
    raise exception '1177: the first sentence of calendar.write names a dotted tool: %', r.first;
  end if;
  if position('no invitation email is sent' in r.description) = 0
     or position('never changes, moves or deletes' in r.description) = 0 then
    raise exception '1177: calendar.write does not say it sends no invitation and never changes an event';
  end if;
  if coalesce(array_length(r.verbs, 1), 0) <> 5
     or exists (select 1 from unnest(r.verbs) v where v like '%never a timed event%') then
    raise exception '1177: calendar.write verbs are not the five this migration writes: %', r.verbs;
  end if;
end
$drive$;

commit;
