# Architecture Decision Records

One record per material decision, especially where this project departs from the
original specification. Each states the decision, why, what was rejected, and
what would reverse it.

Required by the Feasibility Audit Addendum §56.4. A decision reversed later gets
a **new** ADR superseding the old one — records are never edited away.

| ADR | Decision | Status |
|---|---|---|
| [0001](0001-no-always-on-vm.md) | No always-on VM | Accepted |
| [0002](0002-vercel-hobby-permissible.md) | Vercel Hobby is permissible; schedule externally | Accepted |
| [0003](0003-notebook-is-knowledge-not-inference.md) | Notebook is the knowledge layer, not the inference engine | Accepted |
| [0004](0004-one-shared-slack-app.md) | One shared Slack app for V1 | Accepted |
| [0005](0005-inference-cost-posture.md) | Inference cost posture: configurable, Grant chooses | Proposed |
| [0006](0006-foreground-only-voice.md) | Foreground-only voice; no native iOS app | Accepted |
| [0007](0007-ddl-over-management-api.md) | Migrations over the Supabase Management API; backups in GitHub Actions | Accepted |
| [0008](0008-fourteen-job-states.md) | The job state machine has fourteen states, not nine | Accepted |
| [0009](0009-free-allowlist-from-probes.md) | The free-model allow-list is built from probes, not pricing | Accepted |
| [0010](0010-webhooks-on-supabase-edge-functions.md) | Webhooks run on Supabase Edge Functions, not Vercel | Accepted |
| [0011](0011-supabase-cannot-serve-html.md) | Supabase cannot serve a web page; pages go to Vercel | Accepted |
| [0012](0012-github-actions-for-the-sync-schedule.md) | GitHub Actions cron for the ten-minute sync | accepted |
| [0012](0012-notebook-account-disabled.md) | Google disabled the NotebookLM account; what replaces it | Superseded by 0013 |
| [0013](0013-the-project-is-the-source-of-truth.md) | The project is the source of truth; knowledge tools are connectors | Accepted |

| [0014](0014-the-team-attaches-to-projects.md) | The team attaches to projects; it does not own them | Proposed |
| [0015](0015-a-lesson-may-change-behaviour-never-reach.md) | A lesson may change how an agent works; never what it can reach | Accepted |
| [0016](0016-routing-reads-the-roster.md) | Routing reads the roster, and the roster is data Grant edits | Accepted |
| [0017](0017-a-skill-names-tools-never-addresses.md) | A skill may name a tool; it may never name an address | Accepted |
| [0070](0070-layout-saves-are-compare-and-swap-and-a-custom-background-is-stored-in-the-office.md) | Layout saves are compare-and-swap on a revision; a custom background is stored in the office per office key (implemented on the replica, not applied) | Accepted for implementation |
| [0071](0071-one-palette-and-a-geometry-that-follows-the-window-until-the-person-arranges-it.md) | One palette (the studio's colour names are aliases of Team HQ's), and board geometry follows the window until the person arranges it (`placed`) | Accepted (branch, not merged) |
| [0072](0072-the-background-material-is-one-layer-fixed-to-the-window.md) | The background material is one layer fixed to the window; the board lets it show through (amends ADR-0069 decision 3) | Accepted (branch, not merged) |
| [0073](0073-one-activity-ledger-reads-the-tables-that-own-the-facts.md) | One activity ledger reads the tables that already own each fact, plus one small native table for what has no other record (feature branch, default off, not applied) | Proposed |
| [0074](0074-a-manual-change-pins-only-the-module-it-touched.md) | A manual change pins only the module it touched; the rest stay automatic around it (supersedes the whole-project pin of Option A, 21 October) | Accepted |
| [0075](0075-the-card-table-renames-and-hides-columns-it-does-not-add-them.md) | The Card Table renames and hides its four task-state columns; it does not add or remove them (a new state would be a backend change) | Accepted |
| [0083](0083-two-asks-are-not-a-contested-reading.md) | Two asks in one sentence are not a contested reading, and an asked question governs its own span (#319; 0076 to 0082 are in the folder, not yet indexed here) | Accepted |
| [0090](0090-the-dial-offers-three-settings-and-who-holds-task-extract-and-drive-ingest.md) | The dial offers three settings (`act_with_review` is kept as a value and shown as "Ask me first"); every specialist holds `task.extract`; `drive.ingest` is the office's alone (#387) | Accepted |
| [0093](0093-who-a-delivery-reaches-is-read-from-where-it-goes.md) | Who a delivery reaches is read from where it goes: the boundary is given the larger of the declared audience and the one the destination proves, and an unknown destination is outside (#514) | Accepted |
| [0093](0093-a-plan-can-post-write-a-page-or-a-note-after-his-yes-and-calendar-and-mcp-still-wait.md) | A plan can post in its project's own Slack channel, add a page to its own Notion home or a note to its own notebook, only after his yes to the exact words; `calendar.write` and an MCP tools/call client still wait (#515) | Accepted; the calendar deferral superseded by 0094 |
| [0094](0094-a-plan-can-add-one-event-to-the-offices-own-calendar-after-his-yes.md) | A plan can add one event to the office's own primary calendar from the step's structured fields, read strictly in the office's zone, only after his yes to the exact event; no invitation email, never an edit or a delete, at most once, and an outside guest reads outside (#519) | Accepted |
| [0095](0095-slacks-signing-secret-is-asked-of-the-vault-when-the-deployed-copy-is-stale.md) | The operator always has the Reconnect Slack form; slack-events asks the vault's current signing secret (HMAC in the database, never read out) when its deployed copy does not match, so a rotation from the page takes effect at once; slack.client_id is stored (1178) | Accepted |
| [0099](0099-pulling-the-todos-out-of-a-document-asks-the-dial-and-adds-nothing-twice.md) | Pulling the to-dos out of a document (task.extract) asks the dial before it reads anything, adds no to-do already on the project, says only what it stored, reads the document the asset action names or the one whose distinctive words match; 1184 makes its real uses countable and keeps ADR-0090's grant | Accepted |
| [0097](0097-the-first-visit-after-a-release-reloads-once-onto-the-new-build.md) | The first visit after a release no longer runs the previous build from the service worker's cache: sw-register.js (never cached) reloads once when the controlling worker's build differs from config.js's, guarded per build; verify:sw proves it with two builds and a control (#521) | Accepted |
| [0098](0098-what-archiving-a-project-means-to-each-list-and-how-an-upload-ends.md) | What archiving a project means to each list (My Tasks list by 1158, its counts by 1183, activity records the return, the Docs reorder skips a value that is not an id) and how an upload ends: empty, oversized, hostile names and a stored file whose row fails are each refused or cleaned up with a reason, never left half-written; functions are patched in place, never replaced from a copy | Accepted |
| [0096](0096-the-office-owner-reconnects-slack-through-slacks-consent-screen.md) | The office owner reconnects the deployment's Slack app with Add to Slack (the same callback, a dispatcher by the state's office, same workspace and app only); the signing secret has its own box; secret boxes are CSS-masked text no password manager fills, refusals say kind and length only, and a pasted token is checked with auth.test first (1179) | Accepted |
| [0100](0100-the-fan-in-judges-each-specialists-answer-and-says-a-disagreement.md) | The fan-in judges each specialist's answer in code (empty, refusal, working notes, another project, off-topic are named and left out, with failed branches), finds a disagreement (a yes and a no, or two figures for one thing, with the lead's first reply too) and says who said what and which to go on by evidence label; a model answer that drops a side, averages, invents or claims is replaced by the answers verbatim, and nothing is retried | Accepted |
| [0101](0101-a-plan-can-call-one-switched-on-mcp-tool-after-his-yes-to-the-exact-arguments.md) | A plan can call one tool on an MCP server its office registered, only after the owner switched that tool on (off by default, bound to its schema) and said yes to the exact arguments, checked against the schema in code first; the credential is the office's own in the vault, the call is claimed once, the result is capped, fenced data, and a server not proved the office's own reads outside (#519, 1186, 1187) | Accepted |
| [0102](0102-the-platforms-health-is-read-against-its-free-tier-limits-in-settings.md) | Settings > Usage and health gains Platform health, the operator's only: the database, Storage per bucket, backups and the last prune (a refusal is orange with its sentence), connections, cache, cron and the heartbeat measured without a token, and Supabase's services, disk, requests and advisors and Vercel's usage read with vaulted tokens and cached; every limit and threshold in one system_config row, orange at 70% and red at 85% (1188) | Accepted |
| [0103](0103-a-task-provider-keeps-lists-and-each-office-connects-its-own-microsoft-to-do.md) | A task provider keeps lists: every To Do list (or Vikunja project) is brought into My Tasks, and every live dashboard project gets a list of its own there (adopted by name, slug-suffixed on a clash, renamed with the project, left alone when archived, never deleted); Supabase holds which list a task is in; each office consents to Microsoft for itself with PKCE, its refresh token its own vault secret, the app's client id and secret entered once by the operator (1190, 1191) | Accepted |
| [0104](0104-depth-is-a-css-finish-on-team-hq-opt-in-with-a-self-hosted-display-face.md) | Team HQ stays on hand-written HTML and CSS: depth (layered elevation tokens, lit materials, glass only on what floats, CSS 3D tilt on the home tiles, a scroll-driven top bar) is an opt-in finish (`data-finish="depth"`, Settings → Appearance → Finish or `?finish=depth`, per device) with a self-hosted variable display face (Bricolage Grotesque, OFL), measured at 60 fps under 4x CPU throttling; WebGL only ever as an ambient background | Accepted (prototype) |
| [0105](0105-the-test-office-has-full-abilities-behind-one-switch.md) | The TEST office has full abilities while one owner-only switch (system_config `test.office_full_abilities`, inserted on, not self-adjustable) is on: its synthetic or harness work passes the worker's containment, the web-search doors, deliveries and credentials as any office's does, with its own connections and never another office's destination; the harness member decides in its non-fixture projects and those turns show in the chat; every other office is unchanged and the office is checked in SQL and again in code; off restores containment exactly (1192) | Accepted |
| [0106](0106-research-goes-to-the-web-cites-only-what-it-read-and-a-notebook-plan-runs-on-the-dial.md) | Live test of 11 December 2026: outside-world research goes to the web and convenes nobody; a citation the turn never read is taken out with one honest sentence (simulation hard failure `invented_source`); a request naming the web is never a repeat, and a web request is weighed only against web searches that kept sources; "audio-free" is not audio; a web search's kept pages are project material for "write that up"; a notebook plan makes its notebook first and runs without a go-ahead only at dial `act` on a person's own turn (re-checked by the executor), generation still always asking (0083) | Accepted |
| [0107](0107-web-research-searches-for-the-subject-keeps-what-is-about-it-and-answers-only-from-it.md) | Live TEST run of 11 December 2026: web search goes Tavily (key in the vault as `search.tavily_api_key`, saved by the operator in Settings, Services, Web search; 1193), DuckDuckGo, Wikipedia, and GOV.UK only for UK-government questions, and the fallback note names the provider that answered; the search is asked for the subject, not the sentence (at most 3 queries); a page is kept and cited only when it is about the subject, and dropped pages are counted; the reply opens with a short answer from the kept passages only, each sentence citing a kept page whose passage holds its figures, and a failing sentence is removed | Accepted |
| [0018](0018-an-approval-is-a-record-with-limits.md) | An approval is a record with limits; a decline is durable and specific | Accepted |
| [0019](0019-the-studio-becomes-the-product.md) | The studio becomes the product; `web/hq/index.html` is retired | Accepted |
| [0020](0020-tasks-reach-the-diary-one-way.md) | Tasks reach the diary one way, and only ever touch events we made | Accepted |
| [0021](0021-an-arrangement-belongs-to-the-person.md) | An arrangement belongs to the person, not to the browser | Accepted |
| [0022](0022-a-project-is-archived-not-deleted.md) | A project is archived, not deleted; deletion is for debris | Accepted |
| [0023](0023-absence-on-a-project-means-everyone.md) | Absence on a project means everyone; an automation is a standing instruction | Accepted |
| [0024](0024-how-the-office-converses.md) | Three answers about how the office converses | Accepted |
| [0025](0025-the-project-is-the-conversation.md) | The project is the conversation, and there is no conversations table | Accepted |
| [0026](0026-the-conversation-is-kept.md) | The conversation is kept, and the window is what is bounded | Accepted |
| [0027](0027-an-agent-may-not-say-it-looked-when-it-did-not.md) | An agent may not say it looked when it did not | Accepted |
| [0028](0028-a-list-arrives-as-a-list.md) | A message that is a list arrives as a list | Accepted |
| [0029](0029-the-office-runs-on-a-paid-model-inside-a-budget.md) | the office runs on a paid model, inside a budget the registry holds | Accepted |
| [0030](0030-a-correction-becomes-a-rule-only-on-a-press.md) | A correction becomes a standing rule only on a press | Accepted |
| [0031](0031-a-model-is-chosen-on-what-it-has-done.md) | A model is chosen on what it has actually done, and quality may only demote | Accepted |
| [0032](0032-a-pdf-cover-is-rendered-where-it-is-looked-at.md) | A PDF cover is rendered where it is looked at, and never stored | Accepted |
| [0033](0033-checks-run-in-the-authoring-session-and-that-is-the-decision.md) | Checks run in the authoring session, and that is the decision | Accepted |
| [0034](0034-the-build-diary-bucket-stays-public-and-its-pictures-expire.md) | The build diary's bucket stays public, and its pictures expire | Accepted |
| [0035](0035-the-approval-policy-is-a-matrix-a-floor-and-rows.md) | The approval policy is a matrix, a floor, and rows | Accepted |
| [0036](0036-the-decision-log-crosses-every-project.md) | The decision log crosses every project | Accepted |
| [0037](0037-mail-belongs-to-a-project-by-derivation-not-by-a-link-table.md) | Mail belongs to a project by derivation, not by a link table | Accepted |
| [0038](0038-the-office-may-hold-what-a-message-said.md) | The office may hold what a message said | Accepted |
| [0038](0038-the-office-writes-pdfs-itself-because-jobs-run-in-deno.md) | The office writes PDFs itself, because jobs run in Deno | Accepted |
| [0039](0039-a-session-that-stays-valid-not-a-browser-that-stays-open.md) | A session that stays valid, not a browser that stays open | Accepted |
| [0040](0040-an-upstream-deletion-archives-and-hides-it-never-destroys-it.md) | An upstream deletion archives and hides; it never destroys | Accepted |
| [0041](0041-a-personal-task-is-a-tasks-row-not-a-second-table.md) | A personal task is a `tasks` row, not a second table | Accepted |
| [0042](0042-the-nightly-backup-is-a-folder-not-a-file.md) | The nightly backup is a folder, not a file | Accepted |
| [0043](0043-supabase-is-the-task-list-and-a-provider-is-a-projection.md) | Supabase is the task list; a provider is a projection | Accepted |
| [0044](0044-the-model-understands-the-human-deterministic-code-controls-reality.md) | The model understands the human; deterministic code controls reality | Accepted |
| [0045](0045-a-plan-is-a-proposal-and-permission-is-asked-twice.md) | A plan is a proposal, and permission is asked twice | Accepted |
| [0046](0046-re-planning-never-expands-authorization.md) | Re-planning never expands authorization, and a finished plan is not a met goal | Accepted |
| [0047](0047-the-to-do-interface-talks-to-a-port-not-to-a-provider.md) | The To-dos interface talks to a port, never to a provider | Accepted |
| [0050](0050-an-open-dock-is-pinned-to-its-thread.md) | An open dock is pinned to the thread it was opened on | Accepted |
| [0051](0051-team-hq-is-the-product-at-every-address.md) | Team HQ is the product at every address | Accepted |
| [0056](0056-a-message-names-the-question-it-asked-and-a-child-has-an-author.md) | A message names the question it asked; a claim has a number and a child has an author | Accepted |

**Note the collision:** two ADRs were written as 0012 on the same day, by two
sessions that each read the highest number and then wrote. They are left as
they are rather than renumbered, because a renumber breaks every link already
written to them and the filenames are unambiguous. Cite them by filename.

**The same holds for every doubled number (decided 7 December 2026, #370 item 4).** Concurrent branches have produced
eight doubled numbers in all, and each is kept as it is, for the same reason: a renumber breaks links already written,
and an ADR is identified by its whole filename, not by its number. The doubles are:

- 0012: `github-actions-for-the-sync-schedule`, `notebook-account-disabled`
- 0020: `tasks-reach-the-diary-one-way`, `the-project-overview-is-a-map`
- 0038: `the-office-may-hold-what-a-message-said`, `the-office-writes-pdfs-itself-because-jobs-run-in-deno`
- 0043: `a-person-signs-in-a-machine-presents-a-key`, `supabase-is-the-task-list-and-a-provider-is-a-projection`
- 0047: `migration-numbering-across-concurrent-branches`, `the-to-do-interface-talks-to-a-port-not-to-a-provider`
- 0068: `a-restore-never-runs-against-production-and-a-backup-is-only-thinned-by-a-person`,
  `team-hq-is-an-infinite-canvas-with-a-hamburger-menu`
- 0076: `a-large-table-is-backed-up-in-parts`, `classic-address-redirects-to-team-hq`
- 0077: `a-project-can-be-deleted-for-good-by-its-owner`, `the-nightly-backup-prunes-what-it-has-verified`

A new ADR takes the next number above the highest in `docs/adr/` on `main` at the time it is merged, not at the time
the branch began.
