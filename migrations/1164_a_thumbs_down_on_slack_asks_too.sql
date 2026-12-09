begin;

-- A thumbs down on Slack asks what should have happened instead (#353).
--
-- A press on Telegram's thumbs down replies "What should I have done instead?" and takes the answer as an instruction.
-- On Slack the same press was recorded and nothing else happened, because askForTheCorrection returned early unless the
-- press came from Telegram, and 0580 made the Slack card say so: "A thumbs up or down here is recorded but not yet acted
-- on."
--
-- The worker now asks on Slack too, threaded under the message he marked (src/channels/callbacks.ts, askOnSlack). The
-- card that said nothing happens would now be false in the other direction, so it is brought into line with the
-- Telegram card, which has said the true thing since 0581: a thumbs down asks and a thumbs up is recorded only.
--
-- Spliced from the LIVE app.hq_studio_settings(uuid), like 1086: the sentence must be there exactly once, and a database
-- that already says the new thing is left as it is.

do $$
declare
  v text := pg_get_functiondef('app.hq_studio_settings(uuid)'::regprocedure);
  v_old constant text :=
    'A thumbs up or down here is recorded but not yet acted on. To correct an answer, reply in the channel and it is '
    || 'taken as an instruction.';
  v_new constant text :=
    'A thumbs down on any reply asks, in its thread, what you would have preferred and takes your answer as an '
    || 'instruction. A thumbs up is recorded only.';
  n int;
begin
  if position(v_new in v) > 0 and position(v_old in v) = 0 then
    return;
  end if;
  n := (length(v) - length(replace(v, v_old, ''))) / length(v_old);
  if n <> 1 then
    raise exception '1164: expected the Slack card sentence once in the live hq_studio_settings, found %', n;
  end if;
  execute replace(v, v_old, v_new) || ';';
end
$$;

-- Drive it: the definition the database now holds says the new thing and not the old.
do $$
declare
  v text := pg_get_functiondef('app.hq_studio_settings(uuid)'::regprocedure);
begin
  if position('recorded but not yet acted on' in v) > 0 then
    raise exception '1164: the Slack card still says a thumbs down does nothing';
  end if;
  if position('asks, in its thread, what you would have preferred' in v) = 0 then
    raise exception '1164: the Slack card does not say what a thumbs down does';
  end if;
end
$$;

commit;
