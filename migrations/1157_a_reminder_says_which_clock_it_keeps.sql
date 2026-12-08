-- 1157 — a reminder says which clock it keeps (QA handoff of 7 December 2026, F57, second half)
--
-- "Remind me every Monday at 9" was confirmed in the chat as "09:00 (Europe/Athens)" and listed on My Tasks as "07:00": the
-- office keeps reminders on its own wall clock (app.office_timezone), and the page printed remind_at in whatever zone the
-- browser was in. The acceptance: times use one time zone, and the zone is shown once.
--
-- app.my_tasks already works out "today" in the office's zone; each item now also carries that zone as `zone`, so the page
-- writes every reminder time on the office's clock and names the zone once, above the list. The value is the same function
-- the office uses to fire the reminder, so the time shown is the time it fires.
--
-- Patched in place (the 1121 pattern): one line of app.my_tasks is replaced, found exactly once; a marker makes a second run a
-- no-op.

do $m$
declare
  v text;
  hits int;
  old_line constant text := E'''remind_at'', k.remind_at,';
  new_line constant text := E'''remind_at'', k.remind_at, ''zone'', app.office_timezone(p_office), -- 1157 (F57)';
begin
  v := pg_get_functiondef('app.my_tasks(uuid,text,integer,text,text,boolean)'::regprocedure);
  if position('1157 (F57)' in v) > 0 then
    return;
  end if;
  hits := (length(v) - length(replace(v, old_line, ''))) / length(old_line);
  if hits <> 1 then
    raise exception 'app.my_tasks: the remind_at line was found % times, expected once', hits;
  end if;
  execute replace(v, old_line, new_line);
end
$m$;
