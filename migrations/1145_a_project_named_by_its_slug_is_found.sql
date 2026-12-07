-- #375 item 8 (found by verify:basecamp-docorder-live on the TEST office). A project named by its slug is found again.
--
-- app.project_in_office (0669) was a SQL function whose uuid branch was guarded by a regex inside the same WHERE:
--   p.slug = btrim(p_ref) or (btrim(p_ref) ~* '<uuid>' and p.project_id = btrim(p_ref)::uuid)
-- SQL gives no evaluation order inside a WHERE. On production (PostgreSQL 17) the function is inlined and the cast of
-- the argument is evaluated as a constant, so EVERY slug raised 22P02 "invalid input syntax for type uuid" before the
-- regex could say no. Every caller that names a project by slug failed: the page's document order (hq-api
-- document_order_set), so public.document_orders has never held a row; and grant_standing, hq_autonomy_set and
-- teach_skill when given a slug. The 16.x replica plans it differently, which is why no replica proof saw it.
--
-- Now plpgsql: the slug is looked up first (as before, a slug wins over a uuid that happens to match), and the cast runs
-- only inside the branch the regex opened, at run time, where nothing can fold it. Same signature, same answers.

begin;

create or replace function app.project_in_office(p_office uuid, p_ref text)
returns uuid
language plpgsql
stable
security definer
set search_path to ''
as $f$
declare
  v_ref text := btrim(coalesce(p_ref, ''));
  v_id uuid;
begin
  if v_ref = '' then
    return null;
  end if;
  select p.project_id into v_id
    from public.projects p
   where p.office_id = p_office
     and p.slug = v_ref
   limit 1;
  if v_id is not null then
    return v_id;
  end if;
  if v_ref ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select p.project_id into v_id
      from public.projects p
     where p.office_id = p_office
       and p.project_id = v_ref::uuid;
  end if;
  return v_id;
end;
$f$;

revoke all on function app.project_in_office(uuid, text) from public, anon, authenticated, service_role;

comment on function app.project_in_office(uuid, text) is
  'The project of this office named by slug or id (slug first), or null. plpgsql so the uuid cast runs only after the shape check (1145).';

commit;
