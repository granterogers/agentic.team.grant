-- 1170 — a plan can post in its project's own Slack channel, after his yes to the exact words (#515, ADR-0093)
--
-- `slack.post` was granted and nothing in `src/agents/perform.ts` performed it as a plan step, so the planner was shown
-- it as NOT YET BUILT (ADR-0087 deferred it). The executor now exists and follows gmail.draft's pattern: it shows Grant
-- the exact words and the exact channel, waits for his yes to exactly those whatever the dial says, checks that yes
-- again itself before it posts, and posts through the delivery path (`app.claim_delivery`: the delivery policy, the
-- step's own dedupe key, the recorded outcome), never by a direct API call. The channel is the dashboard project's own,
-- in a workspace the job's office holds; the planner never names one.
--
-- So the row says what performs it (0298) and what a plan step needs (0368), in the words the planner reads: it is shown
-- the FIRST SENTENCE of a description (`catalogueSheet`), so that sentence carries the shape and no dotted tool name.
-- The rule 0368 wrote for the conversation stays: a reply never says it has posted anything.
--
-- Nothing else changes: not the level (2), not `enabled`, not `in_reply`, no staff grant, no other row.

begin;

do $g$
begin
  if not exists (select 1 from public.tool_permissions where tool = 'slack.post') then
    raise exception '1170: there is no slack.post row; nothing was changed';
  end if;
end
$g$;

update public.tool_permissions
   set description =
         'Post words an earlier draft step wrote in the dashboard project''s own Slack channel, once Grant has read and '
         'approved them. So it needs a project with a channel of its own and one earlier draft.create step that wrote '
         'the message, and you never ask Grant which channel. He is shown the exact words and the channel and asked '
         'before anything is posted, whatever the autonomy setting says. In a conversation, posting happens AFTER your '
         'answer, through the channel adapter, and never while you are writing - so never say you have posted, '
         'messaged or notified anybody. Say what you will do, or hand the work over.',
       verbs = array[
         'post a message to a project channel or the office floor',
         'messages carry the sender''s own face and name',
         'as a step of a plan, post words Grant has read and approved in the dashboard project''s own channel, once',
         'never post a plan''s words anywhere else, and never mention a person or a whole channel in them'
       ],
       delivered_by =
         'src/agents/perform.ts, the slack.post plan step, through src/slack/plan-post.ts and the delivery path '
         '(app.claim_delivery: policy, dedupe, record) only after his yes to the exact words; src/slack/api.ts, '
         'through the channel adapter, for replies'
 where tool = 'slack.post';

-- Drive it: the row says what it should, and nothing else moved.
do $drive$
declare
  r record;
begin
  select tool, enabled, level, in_reply, delivered_by, description,
         split_part(description, '.', 1) as first
    into r
    from public.tool_permissions where tool = 'slack.post';
  if position('src/agents/perform.ts' in r.delivered_by) = 0
     or position('app.claim_delivery' in r.delivered_by) = 0 then
    raise exception '1170: slack.post does not name what performs it: %', r.delivered_by;
  end if;
  if r.level <> 2 then
    raise exception '1170: slack.post is level %, not 2', r.level;
  end if;
  /*
    `catalogueSheet` shows the planner what comes before the first full stop, cut at 150 characters, so a dotted tool
    name in the first sentence would cut it short. It fits, and it says what the step needs.
  */
  if length(r.first) > 150 or length(r.first) < 60 then
    raise exception '1170: the first sentence of slack.post is % characters: %', length(r.first), r.first;
  end if;
  if position('draft step' in r.first) = 0 or position('own Slack channel' in r.first) = 0 then
    raise exception '1170: the first sentence of slack.post does not say what it needs: %', r.first;
  end if;
  if position('never say you have posted' in r.description) = 0 then
    raise exception '1170: slack.post lost the rule that a reply never says it has posted';
  end if;
end
$drive$;

commit;
