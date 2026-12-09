-- 1172 — a plan can add a note to its project's own NotebookLM notebook, after his yes to the exact note (#515, ADR-0093)
--
-- `notebook.write` had no plan executor, so a plan that used it was refused. The executor now exists and follows
-- gmail.draft's pattern: it shows Grant the exact title, every word and which notebook, says how the note is undone
-- (deleted in NotebookLM; the office never deletes), waits for his yes to exactly that whatever the dial says, and
-- checks that yes again itself before it writes. It only ever adds one NEW note (`create_note`), to the dashboard
-- project's own notebook (`project_attachments`, connector 'notebooklm', the home first), in the job's office; a plan
-- step never adds a source, generates an artifact, edits or deletes anything there. The write is claimed in `job_steps`
-- under the step and the exact content before NotebookLM is called, so a second run writes nothing and a run that may
-- or may not have reached NotebookLM is parked for a person, never repeated (§7).
--
-- The row's description was still 0018's seven words. Its first sentence (what the planner reads) now says what a plan
-- step does and needs; the rest says what the jobs do. The three verbs 0277 wrote stay; one says what a plan step does.
-- `delivered_by` keeps 0298's job kinds and names the plan step.
--
-- Nothing else changes: not the level, not `enabled`, not `scoped`, no staff grant, no other row.

begin;

do $g$
begin
  if not exists (select 1 from public.tool_permissions where tool = 'notebook.write') then
    raise exception '1172: there is no notebook.write row; nothing was changed';
  end if;
end
$g$;

update public.tool_permissions
   set description =
         'Add a new note, written by an earlier draft step, to the NotebookLM notebook the dashboard project is attached '
         'to, once Grant has approved it. So it needs a project with a notebook attached and one earlier draft.create '
         'step that wrote the note. He is shown the exact note and asked before anything is written, whatever the '
         'autonomy setting says; a plan step never adds a source, generates anything, edits or deletes. The notebook '
         'jobs also add links and documents as sources and ask for generated artifacts. No deletion; the worst a '
         'mistake can be is a note to delete in NotebookLM. Where a note goes: the notebook the project is attached '
         'to. Never ask Grant which notebook. If none is attached, say so and carry on with the rest.',
       verbs = array[
         'add a link or a note as a source',
         'push a document the office holds into a notebook',
         'ask for a generated artifact and collect it when it is ready',
         'as a step of a plan, add one new note Grant has read and approved to the project''s own notebook, once'
       ],
       delivered_by =
         'src/agents/perform.ts, the notebook.write plan step, through src/agents/plan-note.ts only after his yes to '
         'the exact note; job kinds notebook.add_source and notebook.generate'
 where tool = 'notebook.write';

-- Drive it: the row says what it should, and nothing else moved.
do $drive$
declare
  r record;
begin
  select tool, level, delivered_by, description, verbs, split_part(description, '.', 1) as first
    into r
    from public.tool_permissions where tool = 'notebook.write';
  if position('src/agents/perform.ts' in r.delivered_by) = 0
     or position('notebook.add_source' in r.delivered_by) = 0 then
    raise exception '1172: notebook.write does not name what performs it: %', r.delivered_by;
  end if;
  if r.level <> 2 then
    raise exception '1172: notebook.write is at level %, and this migration moves no level', r.level;
  end if;
  if length(r.first) > 150 or length(r.first) < 60 then
    raise exception '1172: the first sentence of notebook.write is % characters: %', length(r.first), r.first;
  end if;
  if position('draft step' in r.first) = 0 or position('attached' in r.first) = 0 then
    raise exception '1172: the first sentence of notebook.write does not say what it needs: %', r.first;
  end if;
  if position('notebook.' in r.first) > 0 then
    raise exception '1172: the first sentence of notebook.write names a tool: %', r.first;
  end if;
  if cardinality(r.verbs) <> 4 then
    raise exception '1172: notebook.write has % verbs, not 4', cardinality(r.verbs);
  end if;
end
$drive$;

commit;
