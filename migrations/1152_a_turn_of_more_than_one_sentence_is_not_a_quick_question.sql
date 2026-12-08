-- 1152 — a turn of more than one sentence is not a quick question (QA handoff of 7 December 2026, F50)
--
-- "This is a QA test project. What's left before move day?" was answered "21 active projects: …", every project name in
-- the office, by app.voice_answer's project-list branch: the turn holds "project" and "what", is under its 12-word limit,
-- and is not a request. The quick answers are for one short question ("what projects have I got?"), and a turn that says
-- something and then asks something is a conversation, which the team answers with the project in front of it.
--
-- One line added after the empty-gist check, by reading the live definition and replacing a line that must appear exactly
-- once (the 1121/1148 pattern). Typed turns inside a project already go to the team (1148); this covers spoken turns and
-- office-level typed turns. Idempotent: a definition that already holds the 1152 marker is left alone.

do $m$
declare
  v text;
  hits int;
  old_line constant text := E'  if g = \'\' then\n    return null;\n  end if;';
  new_line constant text := E'  if g = \'\' then\n    return null;\n  end if;\n'
    || E'  -- 1152: more than one sentence is a conversation, not a quick question; the team answers it (F50).\n'
    || E'  if array_length(regexp_split_to_array(btrim(said), \'[.!?]+\\s+\'), 1) > 1 then\n    return null;\n  end if;';
begin
  v := pg_get_functiondef('app.voice_answer(uuid,uuid)'::regprocedure);
  if position('1152: more than one sentence' in v) > 0 then
    return;
  end if;
  hits := (length(v) - length(replace(v, old_line, ''))) / length(old_line);
  if hits <> 1 then
    raise exception 'app.voice_answer: the empty-gist check was found % times, expected once', hits;
  end if;
  execute replace(v, old_line, new_line);
end
$m$;
