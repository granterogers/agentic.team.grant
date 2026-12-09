-- 1163 — the dial offers only the settings that differ, and every specialist may pull tasks out of a document
-- (#387, ADR-0090)
--
-- THE DIAL. Since 0612 (Grant's decision of 30 September 2026) `suggest` lets internal level-1 work proceed, and from
-- that day `suggest` and `act_with_review` have resolved identically at every action level:
--
--                       level 0    level 1    level 2    level 3
--     suggest           proceed    proceed    ask        ask
--     act_with_review   proceed    proceed    ask        ask
--
-- Yet app.autonomy_choices() still offered them as two promises, "Ask me first" and "Act, then show me", and the
-- second one promised something ("lands in front of you afterwards") that nothing does differently. Approved under
-- mission BACKLOG-CLOSE-2026-12-09: stop offering `act_with_review`. The dial now offers three settings, and each one
-- does something the others do not.
--
-- KEPT, on purpose: the enum value `act_with_review`, its four `autonomy_policy` rows, and hq_autonomy_set's acceptance
-- of it (0741). An office or project whose newest setting is `act_with_review` keeps working exactly as before, because
-- its rows are the same as `suggest`'s; the page shows it as "Ask me first" with a plain note saying why (ADR-0090). No
-- setting is rewritten: autonomy_settings is a history of what a person chose, and nobody chose `suggest` there.
--
-- THE HOLDERS. `task.extract` (level 1, internal, in reply) has been granted to every specialist only in person offices
-- made by app.provision_person_office (0863). The first person office was made by a migration and its specialists never
-- received it, so authorize_effect refuses any plan step that names a specialist for it ("specialist_not_granted").
-- Granted here to every permanent specialist in every active person office, with the same filter 0863 uses, idempotently
-- (`on conflict do nothing` on the staff_tools primary key).
--
-- `drive.ingest` stays office-only by design and is NOT granted: its performer is the drive.watch duty, it is not in
-- reply (0508), and it is level 2 because material arriving from somebody else's system is not an instruction (0612).
-- The refusal of a plan step that names a specialist for it is the intended answer. A person may still grant it from
-- the Team page; nothing grants it by default.

begin;

create or replace function app.autonomy_choices()
returns jsonb language sql immutable set search_path to '' as $f$
  select jsonb_build_array(
    jsonb_build_object('id', 'observe', 'name', 'Watch only',
      'note', 'The team notices, reads and thinks things through and tells you what it sees. It writes nothing - not even a draft - and starts nothing.'),
    jsonb_build_object('id', 'suggest', 'name', 'Ask me first',
      'note', 'The team notices, researches and prepares drafts and recommendations on its own. Anything that leaves our own records waits for you.'),
    jsonb_build_object('id', 'act', 'name', 'Act',
      'note', 'The team acts, including outward. Deleting, spending, rotating a credential and anything meant for somebody else still stop and ask.')
  )
$f$;

comment on function app.autonomy_choices() is
  'The dial settings a person is offered (1163, #387, ADR-0090): observe, suggest, act. act_with_review is still a valid '
  'stored value and resolves exactly as suggest, so it is no longer offered.';

insert into public.staff_tools (office_id, staff_slug, tool, granted_by, note)
select o.office_id, s.slug, 'task.extract', 'migration 1163',
       'every specialist may pull tasks out of a document (#387, ADR-0090)'
  from public.offices o
  cross join public.staff s
 where o.kind = 'person' and o.state = 'active'
   and s.active and s.permanent and not s.is_fixture
   and exists (select 1 from public.tool_permissions tp where tp.tool = 'task.extract' and tp.enabled)
on conflict do nothing;

-- Control: the dial offers three settings and the retired one is still a value that works as `suggest`; every
-- permanent specialist in every active person office holds task.extract.
do $$
declare
  ids text;
  v_missing int;
begin
  select string_agg(c ->> 'id', ',' order by ord) into ids
    from jsonb_array_elements(app.autonomy_choices()) with ordinality as t(c, ord);
  if ids is distinct from 'observe,suggest,act' then
    raise exception '1163: the dial offers %, expected observe,suggest,act', ids;
  end if;
  if not exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid
                  where t.typname = 'autonomy_level' and e.enumlabel = 'act_with_review') then
    raise exception '1163: act_with_review must stay a valid stored value';
  end if;
  if (select count(*) from public.autonomy_policy where autonomy = 'act_with_review') <> 4
     or exists (select 1
                  from public.autonomy_policy r
                  left join public.autonomy_policy s on s.autonomy = 'suggest' and s.action_level = r.action_level
                 where r.autonomy = 'act_with_review' and s.verdict is distinct from r.verdict) then
    raise exception '1163: act_with_review no longer resolves exactly as suggest, so showing it as "Ask me first" is untrue';
  end if;
  if position('''act_with_review''' in pg_get_functiondef('app.hq_autonomy_set(uuid, text, uuid, text, text)'::regprocedure)) = 0 then
    raise exception '1163: hq_autonomy_set no longer accepts act_with_review, so an office set to it could not be set back';
  end if;
  select count(*) into v_missing
    from public.offices o
    cross join public.staff s
   where o.kind = 'person' and o.state = 'active'
     and s.active and s.permanent and not s.is_fixture
     and not exists (select 1 from public.staff_tools st
                      where st.office_id = o.office_id and st.staff_slug = s.slug and st.tool = 'task.extract');
  if v_missing > 0 and exists (select 1 from public.tool_permissions where tool = 'task.extract' and enabled) then
    raise exception '1163: % specialist(s) in active person offices still lack task.extract', v_missing;
  end if;
end;
$$;

commit;
