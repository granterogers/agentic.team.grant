-- 1156 — a decision waiting in Settings → Requests carries its answers (QA handoff of 7 December 2026, F69)
--
-- Settings → Requests lists every approval the team is waiting on (1116, SET-03), and said "Answer it from the project it
-- belongs to" with no buttons: a question asked in a project's Slack channel could only be answered by opening that project,
-- then its "N needs you", then the Team panel, then the item. The acceptance is that every request in Requests can be
-- answered there.
--
-- The page has the door already (`answer_blocker`, the one the project's Team panel presses). What it did not have was the
-- answers each approval accepts, or the project it belongs to. Each approval item now carries:
--
--   options       the blocker's own approval options, in order (never composed here; `blockers_has_an_option` keeps at
--                 least one), so the page draws exactly the buttons the project's panel would;
--   project       the project's slug, read through the same office, so a link to it cannot name another office's project;
--   project_name  its name, to say which project the question is about.
--
-- Patched in place (the 1121 pattern): one line of `app.pending_decisions` is replaced, found exactly once, and a marker makes
-- a second run a no-op. Nothing else about the read changes: the same filters, the same count, the same order.

do $m$
declare
  v text;
  hits int;
  old_line constant text := E'''id'', b.blocker_id, ''kind'', ''approval'',';
  new_line constant text := E'''id'', b.blocker_id, ''kind'', ''approval'', -- 1156 (F69)\n'
    || E'                ''options'', to_jsonb(coalesce(b.approval_options, ''{}''::text[])),\n'
    || E'                ''project'', (select p.slug from public.projects p\n'
    || E'                              where p.project_id = b.project_id and p.office_id = p_office),\n'
    || E'                ''project_name'', (select p.name from public.projects p\n'
    || E'                                   where p.project_id = b.project_id and p.office_id = p_office),';
begin
  v := pg_get_functiondef('app.pending_decisions(uuid)'::regprocedure);
  if position('1156 (F69)' in v) > 0 then
    return;
  end if;
  hits := (length(v) - length(replace(v, old_line, ''))) / length(old_line);
  if hits <> 1 then
    raise exception 'app.pending_decisions: the approval line was found % times, expected once', hits;
  end if;
  execute replace(v, old_line, new_line);
end
$m$;
