-- 1126 — a committed finding is bookkeeping, not activity (QA round of 2 December 2026, handover §5 item 14)
--
-- The owner's Activity showed row after row of "Recorded a finding" with nothing else to say. Read on production on
-- 2 December 2026: of the 4,771 rows in his office's action ledger (public.events) in the last fourteen days, 4,743 are
-- finding.committed, whose rationale is one of two fixed sentences written by the worker when it commits an output
-- ("Committed without review: a deterministic operation, exempt under §16." or "Committed after quality review.").
-- The output itself is already in the feed (output.created, output.reviewed); this row is the worker's receipt for it.
--
-- The action ledger's types are not listed in the taxonomy, and a type absent from it is shown to everybody
-- (app.activity_type_visrank defaults to 0, "user"). Listing finding.committed and job.committed as diagnostic moves them
-- to the view a person asks for when debugging their own office, which is where 0871 and 0920 already put them for the
-- older feeds ("and e.action_type not in ('finding.committed', 'job.committed')"). Nothing is deleted or rewritten: the
-- rows stay in public.events and in the diagnostic view.
--
-- Projected (read from public.events, which owns them), so durability is derived and no native writer may use them.

begin;

insert into public.activity_event_types
  (event_type, category, source, default_visibility, default_severity, external_writable, description, durability)
values
  ('finding.committed', 'output', 'projected', 'diagnostic', 'debug', false,
   'The worker committed an output (its receipt; the output itself is output.created). Bookkeeping, shown on request.', 'derived'),
  ('job.committed', 'job', 'projected', 'diagnostic', 'debug', false,
   'The worker committed a job''s result (its receipt). Bookkeeping, shown on request.', 'derived')
on conflict (event_type) do update
  set default_visibility = excluded.default_visibility,
      default_severity = excluded.default_severity,
      description = excluded.description;

commit;
