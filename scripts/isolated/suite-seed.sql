-- A replica clone that looks like a person's real office, for verification suites run with SUITE_REPLICA (#403).
--
-- Several suites borrow "real, named, active" projects inside a rollback (not a fixture slug, not the reserved unnamed
-- project). The bare replica has one such project, so those suites skipped every scenario and reported a vacuous pass.
-- This gives the operator's office three, each with the enabled attachment an active project must have (ADR-0014).
-- Applied to a CLONE only, never to `post` or the gate's candidate. Safe to apply twice.

do $$
declare
  v_office uuid := app.operator_office();
  v_row    record;
begin
  if to_regclass('public.isolated_replica_marker') is null then
    raise exception 'suite-seed: not a marked replica; refusing';
  end if;
  for v_row in
    select * from (values
      ('wellness-studio-launch', 'Wellness studio launch', 'Opening the new studio in the spring'),
      ('quarterly-board-pack', 'Quarterly board pack', 'The board papers for the quarter'),
      ('client-onboarding-review', 'Client onboarding review', 'Making the first week better for new clients')
    ) as t(slug, name, purpose)
  loop
    if not exists (select 1 from public.projects p where p.office_id = v_office and p.slug = v_row.slug) then
      with p as (
        insert into public.projects (slug, name, status, purpose, office_id)
        values (v_row.slug, v_row.name, 'active', v_row.purpose, v_office)
        returning project_id
      )
      insert into public.project_attachments (project_id, connector, external_ref, display_name, role)
      select project_id, 'upload', v_row.slug || '-uploads', v_row.name || ' uploads', 'source' from p;
    end if;
  end loop;
end
$$;
