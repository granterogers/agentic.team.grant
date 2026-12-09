-- 1171 — a plan can add a page to its project's own Notion database, after his yes to the exact page (#515, ADR-0093)
--
-- `notion.write` had no plan executor (ADR-0087 deferred it), so a plan that used it was refused. The executor now
-- exists and follows gmail.draft's pattern: it shows Grant the exact title, every word and which database, says how the
-- page is undone (moved to Notion's trash, from which it can be restored; the office never deletes), waits for his yes
-- to exactly that whatever the dial says, and checks that yes again itself before it writes. It only ever adds a NEW
-- page, to the dashboard project's own Notion home for documents (`project_attachments`, one per project by 0067's
-- index), in the job's office; it never edits, moves or archives a page. A second run of the same step finds the page
-- that job already wrote with those words and writes nothing.
--
-- The row's first sentence (what the planner reads) says what a plan step does and needs. The rest keeps 1079's rule
-- that the office finds its own destination and never asks Grant which workspace. The six verbs 0277 wrote for the
-- import and sync jobs stay; one says what a plan step does.
--
-- Nothing else changes: not the level, not `enabled`, not `scoped` (0640), no staff grant, no other row.

begin;

do $g$
begin
  if not exists (select 1 from public.tool_permissions where tool = 'notion.write') then
    raise exception '1171: there is no notion.write row; nothing was changed';
  end if;
end
$g$;

update public.tool_permissions
   set description =
         'Add a new page, written by an earlier draft step, to the Notion database the dashboard project is attached to, '
         'once Grant has approved it. So it needs a project with a Notion database attached for its documents and one '
         'earlier draft.create step that wrote the page. He is shown the exact page and asked before anything is '
         'written, whatever the autonomy setting says; a plan step never edits, moves or archives a page. The import '
         'and sync jobs also create pages, append blocks and set properties. No deletion; the worst a mistake can be is '
         'a page to move to the trash. Where a page goes: the Notion database the project is attached to. Never ask '
         'Grant which workspace. If none is attached, say so and carry on with the rest.',
       verbs = array[
         'create pages in any shared data source',
         'append and update blocks',
         'set properties and relations',
         'upload and attach files including audio and video',
         'archive a page (reversibly)',
         'read a database schema before writing to it',
         'as a step of a plan, add one new page Grant has read and approved to the project''s own Notion database, once'
       ],
       delivered_by =
         'src/agents/perform.ts, the notion.write plan step, through src/notion/plan-page.ts only after his yes to the '
         'exact page; job kinds office.notion_import, office.notion_sync and office.notion_adopt'
 where tool = 'notion.write';

-- Drive it: the row says what it should, and nothing else moved.
do $drive$
declare
  r record;
begin
  select tool, level, scoped, delivered_by, description, split_part(description, '.', 1) as first
    into r
    from public.tool_permissions where tool = 'notion.write';
  if position('src/agents/perform.ts' in r.delivered_by) = 0
     or position('office.notion_import' in r.delivered_by) = 0 then
    raise exception '1171: notion.write does not name what performs it: %', r.delivered_by;
  end if;
  if not r.scoped then
    raise exception '1171: notion.write is no longer scoped to one destination (0640)';
  end if;
  if length(r.first) > 150 or length(r.first) < 60 then
    raise exception '1171: the first sentence of notion.write is % characters: %', length(r.first), r.first;
  end if;
  if position('draft step' in r.first) = 0 or position('attached to' in r.first) = 0 then
    raise exception '1171: the first sentence of notion.write does not say what it needs: %', r.first;
  end if;
  if position('Never ask Grant which workspace' in r.description) = 0 then
    raise exception '1171: notion.write lost the rule that the office finds its own destination (1079)';
  end if;
end
$drive$;

commit;
