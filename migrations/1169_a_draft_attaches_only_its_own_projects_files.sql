-- 1169 — a draft attaches only its own dashboard project's files (#516, ADR-0087 addendum)
--
-- createDraft was text/plain only, so a reply that needed a file could not be drafted. It can now carry files, and the
-- question this migration answers is WHICH files it may carry: only the stored files of the dashboard project the job is
-- working on, in the job's own office. Never another project's document, never another office's, never a URL.
--
-- 1. app.draft_attachable_files(p_job, p_project): the files a gmail.draft step may attach. The office is the CLAIMED
--    job's (app.job_office raises 42501 for a job that does not exist), the project must be the job's own and in that
--    office (a sibling project of the same office is not asked about), and a
--    document qualifies only when it is that project's, holds bytes in storage (a storage path and a size), is in play
--    (app.document_in_play: not archived, not the content of a disconnected source), is not superseded by a newer
--    version, and has not gone missing at its source. The worker matches the request's words against these names; the
--    database alone decides what is eligible.
-- 2. gmail.draft's registry row says so, in the words the planner reads. The first sentence (all the planner is shown)
--    is unchanged; a sentence is added at the end, and a verb.
--
-- gmail.send is not touched: it stays level 3 and off (§11), and this migration refuses to run beside a switched-on send.
--
-- Proof: scripts/isolated/draft-attachments-516.ts (extended tier): another project's and another office's documents are
-- refused, red with the project filter removed and green with this body.

begin;

do $g$
begin
  if exists (select 1 from public.tool_permissions where tool = 'gmail.send' and enabled) then
    raise exception '1169: gmail.send is enabled. Gmail is draft-only by policy (§11); nothing was changed';
  end if;
  if not exists (select 1 from public.tool_permissions where tool = 'gmail.draft') then
    raise exception '1169: there is no gmail.draft row to describe; nothing was changed';
  end if;
end
$g$;

create or replace function app.draft_attachable_files(p_job uuid, p_project uuid)
returns table(document_id uuid, project_id uuid, title text, mime_type text, byte_size bigint, storage_path text)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_office uuid := app.job_office(p_job);
begin
  -- The job's OWN project, and that project in the job's office: a job may not ask for a sibling project's files.
  if p_project is null
     or not exists (select 1
                      from public.jobs j
                      join public.projects p on p.project_id = j.project_id
                     where j.job_id = p_job
                       and j.project_id = p_project
                       and p.office_id = v_office) then
    return;
  end if;
  return query
    select d.document_id, d.project_id, coalesce(nullif(btrim(d.title), ''), 'attachment'),
           coalesce(nullif(btrim(d.mime_type), ''), 'application/octet-stream'), d.byte_size, d.storage_path
      from public.documents d
     where d.office_id = v_office
       and d.project_id = p_project
       and coalesce(btrim(d.storage_path), '') <> ''
       and coalesce(d.byte_size, 0) > 0
       and d.superseded_by is null
       and d.missing_since is null
       and app.document_in_play(d.state, d.origin, d.project_id, d.connector, d.external_parent_ref)
     order by d.created_at desc
     limit 200;
end
$function$;

revoke all on function app.draft_attachable_files(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function app.draft_attachable_files(uuid, uuid) to ai_team_app;

comment on function app.draft_attachable_files(uuid, uuid) is
  'The stored files a gmail.draft step may attach: the job''s own office, that office''s project, in play, with bytes in storage (1169, #516).';

update public.tool_permissions
   set description = description ||
         ' It can attach files this dashboard project holds, named in the request as the project''s Documents name '
         'them, at most five and 18 MB together; he is shown each file''s name and size before he says yes, and a '
         'file from anywhere else is never attached.',
       verbs = verbs || array[
         'attach files this dashboard project holds, named in the request, shown to Grant by name and size first'
       ]
 where tool = 'gmail.draft'
   and position('It can attach files' in description) = 0;

-- Drive it, because a migration that applies cleanly is not a function that works.
do $drive$
declare
  v_first text;
  v_n     int;
begin
  begin
    perform * from app.draft_attachable_files(gen_random_uuid(), gen_random_uuid());
    raise exception '1169: a job that does not exist was answered';
  exception when sqlstate '42501' then
    null;
  end;
  select split_part(description, '.', 1) into v_first from public.tool_permissions where tool = 'gmail.draft';
  if length(v_first) > 150 or length(v_first) < 60 then
    raise exception '1169: the first sentence of gmail.draft is % characters: %', length(v_first), v_first;
  end if;
  select count(*) into v_n from public.tool_permissions
   where tool = 'gmail.draft' and position('It can attach files' in description) > 0;
  if v_n <> 1 then
    raise exception '1169: gmail.draft does not say it can attach files';
  end if;
  if exists (select 1 from public.tool_permissions where tool = 'gmail.send' and (enabled or level <> 3)) then
    raise exception '1169: gmail.send is not level 3 and off';
  end if;
end
$drive$;

commit;
