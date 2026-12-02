-- 1123 — the project brief counts the documents the page shows (cowork round, 1 December 2026)
--
-- The chat said a project held 46 documents while its Docs & Files module showed 25. The brief counted every stored row, including
-- superseded versions, unapproved rows and copies that are not in play. The page's own list (app.hq_project_documents) collapses
-- those, and reports the number it shows under counts.items. The brief now takes that same number, so the answer and the module agree.
-- Nothing is written. The titles and the team are unchanged.

begin;

create or replace function app.project_context_brief(
  p_office uuid,
  p_project uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_office uuid := app.require_office(p_office);
  v_slug   text;
  v_total  integer;
  v_titles jsonb;
  v_team   jsonb;
begin
  select p.slug into v_slug
    from public.projects p
   where p.project_id = p_project and p.office_id = v_office;
  if v_slug is null then
    return null;
  end if;

  -- The number the page shows for this project, so the chat and the Docs & Files module give the same figure.
  select coalesce((app.hq_project_documents(v_office, v_slug)->'counts'->>'items')::integer, 0) into v_total;

  select coalesce(jsonb_agg(t.title order by t.created_at desc), '[]'::jsonb) into v_titles
    from (
      select d.title, d.created_at
        from public.documents d
       where d.office_id = v_office and d.project_id = p_project
       order by d.created_at desc
       limit 15
    ) t;

  select coalesce(jsonb_agg(jsonb_build_object('name', s.name, 'role', s.title) order by s.name), '[]'::jsonb)
    into v_team
    from public.staff s
   where s.active and s.permanent;

  return jsonb_build_object(
    'documents', jsonb_build_object('total', v_total, 'titles', v_titles),
    'team', v_team);
end;
$$;

revoke all on function app.project_context_brief(uuid, uuid) from public, anon, authenticated;

commit;
