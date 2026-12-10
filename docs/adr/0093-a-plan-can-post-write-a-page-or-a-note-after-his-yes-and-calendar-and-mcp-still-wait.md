# ADR-0093: a plan can post, add a Notion page or add a note after his yes to the exact words; calendar writes and an MCP tools/call client still wait

- Status: accepted, 9 December 2026. The `calendar.write` deferral below is superseded by ADR-0094 (#519).
- Issue: #515 (plan steps that write), following ADR-0087's deferral
- Migrations: `1170_a_plan_can_post_in_its_projects_own_slack_channel_after_his_yes.sql`,
  `1171_a_plan_can_add_a_page_to_its_projects_own_notion_after_his_yes.sql`,
  `1172_a_plan_can_add_a_note_to_its_projects_own_notebook_after_his_yes.sql`
- Code: `src/agents/perform.ts` (`slack.post`, `notion.write`, `notebook.write`, `Consent.destination`, `Destination`,
  `writingFor`, `titledWriting`, `saidYesTo`), `src/slack/plan-post.ts`, `src/notion/plan-page.ts`,
  `src/agents/plan-note.ts` (with the executors, not in `src/notebook/`, because it claims in `job_steps` and the
  Notebook module may not reach the job engine, §7), `src/notion/sync.ts` (`registerAuthored` records `produced_by_job`)
- Tests: `tests/agents/a-post-or-a-page-is-shown-before-it-is-made.test.ts`,
  `tests/agents/every-dependent-step-consumes.test.ts`, `tests/handlers/a-plan-is-a-proposal.test.ts`; replica proof
  `plan-writes-515` (extended tier)

## Context

ADR-0087 made `gmail.draft` the first plan step that writes, and set its pattern: compose the exact content
deterministically from earlier steps, bind it into the approval's fingerprint, always ask whatever the dial says, and
check the yes again in the executor before writing. It deferred `slack.post`, `notion.write`, `calendar.write`,
`notebook.write` and an MCP `tools/call` client. Each needs a question that can show exactly what will be written and
where, and `slack.post` also needed a decision about who a channel reaches.

## Decision

1. **The same pattern for all three.** Each executor takes its words from exactly one earlier `draft.create` step
   (`writingFor`). It refuses if there is none or there are two, if the writing is empty, if it is longer than 1,500
   characters (the question could not show it whole), or if it holds the outside-material marker (words written outside
   the office are never passed on as the office's own). The consent binds the destination and the exact content. The
   question shows every word, names the place, says who can read it and how the write is undone, and its answers are
   specific ("Yes, post it" / "Yes, add the page" / "Yes, add the note"). `compile` asks with `alwaysAsk`. The executor
   checks `app.action_answer` for the same fingerprint before writing (`saidYesTo`). All three are `external`, so an
   interrupted run is parked rather than repeated. If the words change, the fingerprint changes, so the step asks again.

2. **The destination is the dashboard project's own, read from the database and never from the plan.**
   - `slack.post`: the project's one active `slack_channel_map` row (purpose `project`), in an installed workspace held
     by the claimed job's office. With none or more than one, the step says so and asks nothing. The schema already
     refuses a channel of one office's project in another office's workspace (0884). The token is the office's install
     token when its team matches the channel's; otherwise it is the operator office's deployment credential for that
     same team (ADR-0065). A token for another workspace is never used.
   - `notion.write`: the project's Notion home for documents (`project_attachments`, role `home`, kind `document`, one
     per project by 0067's index), with the Notion connector switched on.
   - `notebook.write`: the project's NotebookLM home, otherwise its single notebook. With several and no home, it asks
     nothing and says why.
   Every read joins the project to `app.job_office(job)`. Credentials are read with `withJobScope`, so they are read on
   the claimed job's authority.

3. **Each step makes one kind of change, and it is always additive.**
   - `slack.post` posts one message. It goes through `DeliveryService.deliver` and `app.claim_delivery`, never a direct
     call to the Slack API, so the delivery policy (harness containment, origin, a destination another office holds) runs
     first. The dedupe key is made from the job, the step and the fingerprint, so a second run finds `already_sent`. Words
     containing `<@…>`, `<!…>`, `<#…>`, `@here`, `@channel` or `@everyone` are refused, so a post can never notify people
     beyond the channel he saw.
   - `notion.write` creates one new page. It never edits, moves or archives a page. The page is registered as the
     office's own work (`produced_by = 'notion.write plan step'`, `produced_by_job`). A second run finds that row by job,
     title and content fingerprint, and writes nothing.
   - `notebook.write` creates one new note (`create_note`). It never adds a source or generates anything. The write is
     claimed in `job_steps` under the step and the content before NotebookLM is called. If NotebookLM did not confirm the
     write, the claim is left open, so the next run is parked (`needs_reconciliation`) instead of writing again (§7).
   The question names the undo for each one: delete the message, move the page to Notion's trash, or delete the note.
   The office itself never deletes.

4. **A Slack channel counts as reaching its members, and that is why the step always asks.** The office cannot list who
   is in a channel: there may be guests, or a Slack Connect partner. So `Destination.readers` is `members` for a channel,
   a Notion database and a notebook, and `owner` only for his Drafts. A step whose audience is `outside` is still refused
   at validation (`DELIVERS_TO_PEOPLE` already contains `slack.post` and `notion.write`). Inside the office, the step
   never acts on the dial alone.

5. **The destination is data (`Consent.destination`).** The `system`, `kind`, `ref`, `workspace`, `name`, `heldBy` and
   `readers` fields let a reader decide whom a write reaches without parsing the question. The audience derivation
   (#514) can read them. This ADR does not implement that derivation. For a calendar event, the attendees would be
   added here.

6. **1170 to 1172 make the registry say this.** They change each row's description, which the planner reads up to the
   first sentence: that sentence says what the step needs and names no dotted tool. They also add one plan-step verb and
   set `delivered_by` to name the executor. Levels, `enabled` and `scoped` are unchanged. Each migration checks its own
   result at the end.

## Still deferred, and why

- **`calendar.write`.** A plan step has no structured inputs. An event needs a title, a start, an end and attendees,
  and the only source for them would be a model's prose. The office has no date parser it trusts to turn "next Tuesday
  after lunch" into a time, and showing Grant a parsed event he then approves does not make a mis-parse safe: he
  approves what he reads, and a wrong year or time zone is easy to miss. It also needs a Google token, and Google is
  disconnected in production. It stays refused at compile (NOT YET BUILT). What it needs is structured step inputs, or
  a `draft.create` mode that writes an event as data and is validated deterministically. The attendee check (any
  address outside the office means it always asks) fits into `Destination` once that exists.
- **An MCP `tools/call` client.** This is unchanged from ADR-0087, and it is its own feature. It needs an `offered_as`
  mapping from an offered tool to a `tool_permissions` row, a per-tool allow-list, a per-server credential, the tool's
  input schema bound into the approval fingerprint (so a server that changes its schema is asked about again), and
  output fenced as `mcp`. None of that exists yet. Building only part of it would let a model call somebody else's code
  with arguments it wrote. It stays refused at compile.

## Consequences

- A plan can now do `draft.create → slack.post` ("tell the project channel the venue moved"), `draft.create →
  notion.write` and `draft.create → notebook.write`. Grant sees every word and the place, and nothing happens until he
  says yes to exactly that.
- A step that rewrites its words after his yes asks again. A step that runs twice writes once.
- The plan executor for Slack and the channel adapter both write to `public.deliveries`. Delivery policy, suppression
  and the outbox therefore see plan posts too.
- Numbering: this ADR was written while #514 was being built on another branch. If that branch also takes 0093, keep
  both, as the README's doubled numbers are kept.
