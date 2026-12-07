# ADR-0082: a door that decides asks who decided, and no function fills a principal in

- Status: accepted, 4 December 2026 (issue #390)
- Migrations: `1135_a_door_that_decides_accepts_the_person_who_decided.sql` (step 1),
  `1136_a_door_that_decides_asks_who_decided.sql` (step 2)
- Proof: `scripts/isolated/authority-setters-390.ts` (extended tier), plus the isolated and p3 suites updated to name
  who is acting

## Context

Run 3 (#385) put the database's own principal check on the functions through which a person answers a question,
grants reach or speaks. Sixteen other doors that decide something were still guarded only by the gateway: the
gateway required a signed-in person, but the function never asked who. Fourteen functions also filled in a missing
principal themselves with `coalesce(p_by, app.office_actor(p_office))`. That is a default principal under another
name, the anti-pattern 0608 removed for `'grant'`.

## Decision

1. **Every deciding door takes `p_by` and asks.** These are: decide output, proposal or suggestion; retract a lesson;
   undo; tool approve, decline and revoke; staff tools; autonomy; say in project; send to agent; browser session;
   Google, Slack and disconnect credentials; project staff and instruction; automations. Each refuses a missing or
   unknown principal, a sample visitor, a test principal outside test traffic, and anyone who is not the office's own
   person, through `app.office_authority_refusal` (1135). Each asks with the job or project it can prove. The two
   deployment-wide Google credential setters ask `app.deployment_authority_refusal`, which means the deployment's
   operator.
2. **No function fills a principal in.** A caller names who is acting or is refused.
3. **The gateway supplies the principal.** `hq-api` has `by: 'p_by'` on the sixteen actions, so it sends the verified
   principal and throws away anything a page sent under that name.
4. **Order of release: 1135, deploy hq-api, 1136.** 1135 makes the functions *accept* `p_by`, and the old gateway keeps
   working. The deploy sends it. 1136 makes the functions *require* it and drops the old overloads. No point in
   between is less safe than before. Applying 1136 before the deploy would refuse the sixteen actions by name, but
   it would not open anything.
5. **A test principal keeps exactly its old reach: test traffic only.** Two narrow cases keep 0614's reading:
   - a tool grant or revoke for a staff member whose slug is a harness label;
   - retracting a lesson the database marks `is_fixture`.

## Consequences

- The worker's `app.retract_lesson` call passes the principal of the job's requester (`requested_by`'s subject).
  Measured on production over the 14 days before release, every channel a person sends from (teamhq, voice,
  telegram) resolved to a known principal. Duty jobs do not resolve, and they do not teach.
- Still open under #390:
  - the scope-5 functions;
  - the `'grant'` fallbacks in `app.ci_reserve` and `project_restore`;
  - the `'grant'` fallback for `learnedBy` in `src/handlers/instruction.ts` (a job with no requester recorded). On
    any office but the operator's, that fallback is now refused rather than written under the wrong name.

## Addendum: 1137 (4 December 2026)

Three doors still asked only `app.authority_refusal` (whether the principal is known, and whether a test principal is on
test traffic). They did not ask whether that person is the person **this** office belongs to:

- `public.hq_grant_standing`;
- `public.hq_revoke_standing`;
- `app.hq_answer_blocker`, both of its checks.

This was proved on a replica: a person of another office could give and take away a standing yes, and answer a
question, in the operator's office. The gateway names the office from the session, so nobody could reach this through
it. Migration 1137 makes all three ask `app.office_authority_refusal`, like every other deciding door.
`scripts/isolated/authority-setters-390.ts` covers each of them (182 checks). It went red without 1137 (177/182) and has
its own sabotage control.

## Addendum: 1138 (4 December 2026, #507)

The policy from before offices still answered from every office. `app.autonomy_for` read the newest global dial
row of any office, and `app.may_act` read that dial and spent any office's standing yes. Nothing in the product calls
either one; about a dozen suites and four isolated proofs do. Migration 1138 keeps both signatures and makes each a
wrapper over its office-aware twin (`app.autonomy_for_in`, `app.may_act_in`, the one `app.authorize_effect` uses).
Each asks the office the call can prove: the project's office, else the job's office, else the operator office, which
is what "global" meant with one office. There is now one copy of the policy, not two.
`scripts/isolated/old-policy-office-507.ts` went red without 1138 (9/14: another office's `act` dial waved a request
through) and is green with it (14/14). It has its own sabotage control. The gate's `may-act-ignores-origin` sabotage now
edits `app.may_act_in`, and is still caught.

**Do not** give either old function its own policy logic again. A change to the policy belongs in the `_in` functions.

## Addendum: what the person's door decides, and no second question (7 December 2026, #386)

#386 asked for every consequential effect to go through `app.authorize_effect`. As of `ba636c1bc`, these go through it:
- the notebook doors (ADR-0081);
- `office.execute_plan`, through `mayStart` → `mayAct`, before any step runs;
- `tasks.sync`, through `governEffect` per effect;
- `office.notion_import`, through `governEffect`.

Four were reviewed and are deliberately NOT given an approval question. The owner accepted this on 7 December 2026
("do them all", on the audit in #386):

| Effect | Why there is no second question |
|---|---|
| `google.revoke` | Enqueued only by `app.google_revoke_begin`, which no role can call directly. Its callers are `hq_disconnect` and `hq_forget_google`, which this ADR made refuse anyone but the office's own person. The person pressing Disconnect IS the decision, and the effect destroys a credential rather than using one. |
| `office.provision_channels` / `rename_channels` | The consequence of a project the person created (#187), authorised by the one-use `slack_channel_authority` record (ADR-0059). An unprompted channel still asks at every dial setting (`slack.channel`, level 3). Containment guards it as an external Slack effect. |
| `office.vault_export` | The owner's own command, with the recipient pinned (0616 to 0618). |
| `telegram-webhook`: `answerCallbackQuery` and the voice refusal notice | Replies to the person who pressed or spoke, in their own chat. They act on nobody else. |

Asking again would ask twice: "Disconnect", then "may I disconnect?". **Do not** add an approval question to these
four. A new route that can START one of them without the person's door is the defect to look for. Containment stays the
independent witness for all of them.
