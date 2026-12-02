-- 1127 — a person's change reaches the page as "you", not as a name no face matches (2 December 2026)
--
-- 1105 records a change made in the studio (a project created or renamed, a to-do edited, a contact edited) with actor_kind 'user'
-- and actor 'Team HQ'. app.activity_for_the_page passed that actor through as `who`, and the page looks a face up by slug: "Team HQ"
-- matches nobody, so the row could fall back to the first crew member's face, the defect the review called H4. The proof
-- (scripts/isolated/activity-ledger-review.ts, H4) has been red since 1105.
--
-- Now a person's row reaches the page as who 'you' and who_name 'You', which is how the page already reads actor_kind 'user'
-- (web/studio/bc/activity-model.js). The rows in public.events are not rewritten. The function is otherwise 1061's, unchanged.

begin;

create or replace function app.activity_for_the_page(p_office uuid, p_limit integer default 40)
returns jsonb
language plpgsql
stable
security definer
set search_path = 'pg_catalog', 'public'
as $$
declare v_page jsonb;
begin
  perform app.require_office(p_office);
  v_page := app.activity_read(p_office, p_visibility => 'user', p_limit => least(greatest(coalesce(p_limit, 40), 1), 200));
  if (v_page ->> 'enabled')::boolean is not true then
    return jsonb_build_object('enabled', false, 'office', '[]'::jsonb, 'generated_at', app.now_utc());
  end if;
  return jsonb_build_object(
    'enabled', true,
    'office', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', e ->> 'id',
               -- the raw actor, as hq_studio_lately sends it: the page looks a face up by slug, and a display name matches nobody and
               -- falls back to the first crew member. The name a person reads is a separate key.
               -- a person is 'you' to the page (activity-model.js reads kind 'user' that way): 1105's change rows name the studio,
               -- "Team HQ", as their actor, which is a display name, matches no face and would fall back to the first crew member.
               'who', case when e ->> 'actor_kind' = 'user' then 'you' else e ->> 'actor' end,
               -- an outside worker is named as one ("Hermes (external worker)"); its marker in the summary is dropped here because the name says it
               'who_name', case when e ->> 'actor' = 'you' or e ->> 'actor_kind' = 'user' then 'You'
                                when e ->> 'actor_kind' = 'external' then initcap(replace(substr(e ->> 'actor', 10), '-', ' ')) || ' (external worker)'
                                else coalesce(app.activity_name(e ->> 'actor'), e ->> 'actor') end,
               'kind', e ->> 'actor_kind',
               'summary', x.s,
               'verb', split_part(x.s, ' ', 1),
               'what', substr(x.s, length(split_part(x.s, ' ', 1)) + 2),
               'why', null,
               'project', e ->> 'project',
               'when', to_char((e ->> 'at')::timestamptz, 'FMDD Mon HH24:MI'),
               'at', e ->> 'at',
               'reversible', coalesce(case when jsonb_typeof(e -> 'metadata' -> 'reversible') = 'boolean' then (e -> 'metadata' ->> 'reversible')::boolean end, false),
               'undo_with', e -> 'metadata' ->> 'undo_with',
               'via', e ->> 'source_interface',
               'category', e ->> 'category',
               'severity', e ->> 'severity',
               'status', e ->> 'status',
               'evidence', e -> 'evidence',
               'provenance', e ->> 'provenance') order by (e ->> 'at') desc)
        from jsonb_array_elements(v_page -> 'events') e
        cross join lateral (select regexp_replace(e ->> 'summary', '^(\[external:[^]]*\] )+', '') as s) x), '[]'::jsonb),
    'next', v_page -> 'next',
    'generated_at', app.now_utc());
end
$$;

commit;
