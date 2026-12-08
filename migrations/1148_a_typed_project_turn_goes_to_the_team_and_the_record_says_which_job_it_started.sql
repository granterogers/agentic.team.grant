-- 1148 — a typed turn in a project goes to the team, and the conversation record says which job each said row started
-- (Team HQ QA handoff, 7 December 2026: F43, F50, F38, F32, F36, F37)
--
-- Two changes, each made by reading the live definition, replacing lines that must each appear exactly once, and running
-- the result back (the 1121 pattern). A definition that does not hold a line exactly once is refused.
--
-- 1. app.voice_answer answered typed Team HQ turns inside a project from canned office-wide state. "What is everyone doing
--    right now?" in a project with work running got "Nothing is in hand at the moment. The queue is empty." (F43); a
--    question about blockers got the office's internal requested_action text (F50); and the answer ignored the open
--    project (F38). A turn typed in a real project (not the office's 'unnamed' catch-all) now goes to the team, which
--    reads the project. Spoken turns and office-level typed turns keep the quick answers. The queue branch also stops
--    matching "right now" on its own, which caught "what should I do right now".
--
-- 2. app.conversation_history's said rows now carry 'job' (the job the command started, or null). The page uses it to
--    match the answer it already shows to the office's copy, so one exchange is drawn once (F32, F36, F37).

do $m$
declare
  v text;
  hits int;
  r record;
begin
  -- 1. voice_answer
  v := pg_get_functiondef('app.voice_answer(uuid,uuid)'::regprocedure);
  if position('a typed turn in a project goes to the team' in v) = 0 then
    for r in
      select * from (values
        ($o$  said := coalesce(c.transcript, c.instruction, '');$o$,
         $n$  said := coalesce(c.transcript, c.instruction, '');
  -- 1148: a typed turn in a project goes to the team, which reads the project (F43, F50, F38).
  if c.origin_channel = 'teamhq' and c.project_id is not null
     and exists (select 1 from public.projects pj
                  where pj.project_id = c.project_id and pj.office_id = c.office_id and pj.slug <> 'unnamed') then
    return null;
  end if;$n$),
        ($o$  if g ~ '\m(everyone|anyone|right now|in flight|in hand|working on|going on)\M'$o$,
         $n$  if g ~ '\m(everyone|anyone|in flight|in hand|working on|going on)\M'$n$)
      ) as t(old_line, new_line)
    loop
      hits := (length(v) - length(replace(v, r.old_line, ''))) / length(r.old_line);
      if hits <> 1 then
        raise exception 'app.voice_answer: a line was found % times, expected once: %', hits, left(r.old_line, 60);
      end if;
      v := replace(v, r.old_line, r.new_line);
    end loop;
    execute v;
  end if;

  -- 2. conversation_history
  v := pg_get_functiondef('app.conversation_history(uuid,uuid,integer,timestamp with time zone)'::regprocedure);
  if position($q$'job',          c.job_id$q$ in v) = 0 then
    hits := (length(v) - length(replace(v, $o$        'surface',      c.origin_channel,$o$, '')))
            / length($o$        'surface',      c.origin_channel,$o$);
    if hits <> 1 then
      raise exception 'app.conversation_history: the surface line was found % times, expected once', hits;
    end if;
    v := replace(v, $o$        'surface',      c.origin_channel,$o$,
                    $n$        'surface',      c.origin_channel,
        'job',          c.job_id,$n$);
    execute v;
  end if;
end
$m$;
