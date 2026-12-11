# ADR-0105: the TEST office has full abilities, behind one switch the owner can turn off

- Status: accepted, 11 December 2026
- Migration: `1192_the_test_office_has_full_abilities_behind_one_switch.sql`
- Code: `src/jobs/full-abilities.ts` (the code-side decision), `src/jobs/containment.ts`, `src/handlers/web-research.ts`,
  `src/agents/perform.ts` (`web.search`), `scripts/live/agent-work-test-office.ts`
- Proofs: `tests/jobs/full-abilities.test.ts`, `tests/handlers/web-research-boundary.test.ts` (unit, stub database);
  `scripts/isolated/test-office-full-abilities-1192.ts` (extended tier, the real SQL and the worker's own code)

## Context

`scripts/live/agent-work-test-office.ts` asks the TEST office (`app.test_office()`) to do real work: research on the web,
write a document, make a NotebookLM notebook. Its first run, on 11 December 2026, was contained at every outward door.
Everything a script sends through the Management API is stamped synthetic (0541), so all of its work is harness work, and
harness work is contained:

- the worker cancels a job of an outward kind (`containmentRefusal`, asking `app.job_origin`);
- `web.research` and the plan's `web.search` refuse to search (`app.harness_browsing`);
- a delivery is refused (`app.claim_delivery` → `app.delivery_refusal` → `app.deliverable_to` → `app.may_act_outside`);
- a credential is refused (`app.deployment_credential` → `app.job_may_use_deployment_integration`);
- the page's chat hides harness turns (`app.conversation_history`), and the TEST office's harness member may decide only in
  a fixture project (`app.authority_refusal`).

Grant was first offered a narrow, per-project, time-limited grant of web search and NotebookLM. He turned it down: *"no I
dont like this. give the test office full abilities"*.

## Decision

1. **One switch, on.** `public.system_config` key `test.office_full_abilities` (JSON `true`, `self_adjustable` false: the
   office can never change it). 1192 inserts it on, because that is his decision. Setting it to `false` (or removing it,
   or any value that is not JSON `true`) restores today's containment exactly. The key is `test.` and not `test_office.`
   because the first part of a config key cannot hold an underscore (`system_config_key_format`).
2. **One question.** `app.test_office_full_abilities(office)` is true only for `app.test_office()`, the one active office
   of kind `test`, while the switch is on. Every other office answers false whatever the switch says: Grant's, the
   Sample, every person's office, the system office. `app.job_has_full_abilities(job)` asks it of the job's OWN office
   (never a parameter), and leaves out a fixture job and a job in a fixture project, so the suites' rows stay contained.
3. **Every outward door asks it, in SQL and in code.**
   - SQL: `app.may_act_outside` (deliveries) and `app.job_may_use_deployment_integration` (credentials).
   - Code: the worker's containment (only for an origin of `harness` or `unknown`; an origin that cannot be established is
     still refused) and both web-search doors (after `app.harness_browsing` and before the search engine). The code reads
     `app.job_has_full_abilities`, `app.test_office()` and the job's own office in one statement and requires the job's
     office to BE the TEST office (`fullAbilitiesLet`). So a true for another office's job (a bad patch, a forged row) is
     still a refusal in the worker; the proof shows this with the SQL office check removed.
   - `app.job_origin`, `app.harness_job` and `app.harness_browsing` are not changed. They say what the work IS (it is still
     harness work), and the many views that keep harness rows out of real lists still read them.
4. **Its own connections, never another office's.** The credentials the TEST office's work receives are the ones the TEST
   office already reaches: its own Google token (`app.google_vault_name` of its own office) and the deployment's
   integrations, which `app.office_sees_the_deployment` has always shown to the `system` and `test` offices (NotebookLM,
   Notion). `app.destination_held_by_another_office` asked only of a person's or the Sample's office; it now also asks of
   work that reaches outside only because of the switch, so the TEST office's harness work can never address Grant's
   Telegram chat or Slack channel.
5. **Visible in its chat.** The TEST office's harness member may decide in any non-fixture TEST-office project or job
   (`app.authority_refusal`), and those turns, both sides, show in that project's chat (`app.conversation_history`, for
   TEST-office jobs with full abilities only). Grant's office's synthetic turns stay hidden from his chat.
6. **The live script** makes its project ACTIVE (with an upload attachment in the same statement, as
   `app.hq_create_project` does, because an active project must be attached to something, ADR-0014), so it is on the home
   board and `/p/<slug>` opens it. It prints at the start whether the switch is on. Its clean-up still purges everything
   the run made; a NotebookLM notebook cannot be deleted by the product (`NotebookActions` has no such action), so it is
   named with its address for a person to delete.

## Consequences and what to watch

- **The deployment's NotebookLM and Notion are the deployment's accounts.** "The TEST office's own connections" for those
  two means the deployment's, as it has for the TEST office's internal duties since `office_sees_the_deployment`. A
  notebook the TEST office makes is made in that account.
- **`app.harness_escapes()` will list a TEST-office send.** The escape monitor counts any harness job's sent delivery to a
  destination that is not a registered test destination. A permitted TEST-office send is listed there as `new` until it
  is recorded in `known_escapes` or the monitor is taught the switch. Not changed here: the monitor is a control, and
  whether a permitted send is an escape is the owner's call.
- **Production suites that use the TEST office.** A suite whose rows are not fixtures (a harness label on a non-fixture
  project) now reaches outside from the TEST office while the switch is on. Fixture projects and fixture jobs do not.
- **Web sources lists.** `app.hq_project_sources_web` and the browsing views still hide harness browsing (they read
  `app.harness_browsing`), so a page the TEST office's harness work read is not listed among the project's web sources.
  Only the chat was asked for.
- **Off is exact.** With the switch off, every patched function answers as before 1192: each patch is `existing rule OR
  full abilities`, and full abilities is false.

## Not decided here

The per-project, time-limited grant (`app.live_test_reach`) that was proposed first. Grant rejected it in favour of this.
