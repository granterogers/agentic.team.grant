# Known problems

**Last verified: 2026-12-02** (the status table below). Everything here was checked, not assumed. Where
something is unknown, it says unknown rather than guessing.

Ordered by what would hurt most. `npm run inventory` regenerates the credential
half of this live, and is the thing to trust when this file and it disagree.

## Where every older "still open" item stands (checked 2 December 2026, night)

The Cowork and QA sections below are kept as written, as history. Several of their "still open" lists were overtaken by later
work. This table is the current state; each line names the evidence.

| Item (sections from 24 November to 2 December) | State | Evidence |
|---|---|---|
| A to-do's heading keeps its old name after a rename | Closed (symptom) | 0.117.24 writes the heading on save; checked signed in on 2 December: right at once, after 5 s and after a reload. The old code path that kept the stale name was never found. |
| Phone top bar wraps onto three rows | Closed | 0.117.26 makes it two rows; checked signed in at 390 and 768 px on 2 December. |
| Top bar overlap at 1440 px; Card Table and bottom-bar labels clipped on a phone | Closed | 0.117.25, checked live at 1440 and 390 px. |
| Chat says "46 documents" where the module shows about 24 | Closed | Migration 1123, applied 2 December: the brief counts what the page shows. |
| Calendar duty "allowed" while its switch is Off | Decided | ADR-0079: the duty stays Off; the switch is the source of truth (0.117.23 shows it). |
| Activity names Claire's work "a former team member" | Closed | 0.117.23 says "The team" while the roster loads; 1126 and 1127 (applied 2 December) fix the actor names. |
| "Nobody is on it" while the Team page lists eight people | Closed | 0.117.21 corrects it in code (`claimsNobodyOnTeam`, `src/handlers/instruction.ts`); live with worker v1135. |
| Team names are not clickable | Closed | 0.117.24: a name opens that person's editor. |
| Sources show "last read never" | Closed | 0.117.22 shows "not read yet". |
| Replies stack under the wrong question | Closed | 0.123.0 (P3): a late answer names the question it answers. |
| Triple submit; the same words under two message ids | Closed | Browser guard (0.123.0) and migration 1130 / ADR-0080 (0.136.0). |
| A message sent and reloaded within a second is lost | Closed | Checked live on 3 December, signed in on the Sample Office against the deployed page (`scripts/p4/send-then-reload.ts`, 8/8): the reload began 3 ms after Send and cut the request off in the page (`net::ERR_ABORTED`), yet the office recorded the message exactly once, and the reloaded page and a fresh browser both showed it. 0.117.18's `keepalive` (`web/studio/chat.js`) is what finishes it. |
| A unit test failed once (2 December, about 20:43 UTC, name not captured) | Probably closed | `tests/agent/ledger.test.ts` "six separate processes" was found failing 1 run in 5 on 3 December (a lock released between a failed create and a `stat`); fixed in 0.143.0, 0 in 20 since. That it was the same test is likely, not proven. |
| Replies are slow | Partly closed | Pickup fixed in 0.128.0 (0.6 s, was up to 170 s). What remains is the model call (3.3 calls a reply, median 1.55 s each); a faster host or model is priced in "Model answer time" below and is the owner's decision. The remaining database reads cost about 0.2 s. |
| The office answers overdue or blocked questions wrongly | Closed | 0.117.0 corrects them in code; confirmed live in 0.117.5. |

## Decided and cleared, 2 December 2026 (on the owner's instruction to settle these without him)

- **Calendar duty:** stays Off; the switch is the source of truth (ADR-0079).
- **"Documents":** the word stays (ADR-0079).
- **QA leftovers in the owner's office are resolved** through the page's own actions, signed in as the owner
  (`scripts/p4/clear-qa-leftovers.ts`):
  - The Slack channel request and "write the brief for Grant" are declined; nothing was started.
  - The two to-dos are cancelled.
  - The suggestion "Forget that I prefer short answers." is declined.
  - The lesson "Remember that I prefer short answers." is retracted.
  - The project QA throwaway 7 is archived, with its evidence and its saved "QA layout"; it can be restored from Archived.
  - Gmail drafts the round may have made were not opened or touched.

## QA round of 2 December 2026: released in 0.123.0, and what is still open

**Released (main e94910d8, worker v1135, page dpl_6GUsXXn52v5vYQEyTLCvCaPK8zrE, migrations 1124 and 1125):** the P1 trust items, P2
(notebook creation, web search), P3 (nothing to write from, which question an answer answers), and the P4 interface items 1 to 6, 9, 10, 12
and 15. Triple submit is stopped in the browser: the same words to the same project within 3 s, while the first is still going out, are
one message (`web/studio/chat.js`). Since 0.136.0 the office applies the same rule itself (ADR-0080, migration 1130).

**Closed later on 2 December (0.128.0 to 0.134.0, page dpl_FShYEssUHYxjbkYHwi28LKFXryYA, migrations 1127 to 1129):**
- Items 7, 8, 11, 16 and 17 were checked signed in, as the Sample Person against the deployed gateway, and none reproduces:
  - 768 px: the top bar is two rows (90 px), and the Arrange "+" is clear.
  - 390 px: the project name reads "2027 Finan…" (it read "Q…"), and My Tasks is one line.
  - With an output open and the chat open, "Add to project" and "Back to the team" are clear at 1440, 1024 and 768 px.
  - Project settings shows "Reading the office…" for 0.5 to 0.8 s; its two reads answer in 0.4 to 0.7 s.
  - A renamed to-do's heading is right at once, after 5 s and after a reload. The probe renamed it back.
- Found during those checks and fixed: an open output's "Read:" line printed `unknown:<id> name`. It now prints the names.
- Search by date (item 13): migrations 1128 and 1129.
- Activity (item 14): fixed in 0.126.0 with 1126. 1127 stops a person's change being drawn with the first crew member's face.
- Speed (P5): see the next section.
- The always-red proofs are green: basecamp-home 46/46 and the three activity proofs. Two of the home checks now describe
  the 20 October arrangeable grid and the 13 October drawn tiles. The project home's "N needs you" chip is back, drawn only
  when something is waiting.

**Closed in 0.136.0 (2 December, migration 1130):**
- With an output or module open, the top bar is reachable: the view starts below the bar on screens wider than 860 px
  (`web/studio/bc/expand.js`, `compose.css`). On a phone the view is still a full-screen sheet with its own close.
- On a phone, a to-do's assignee and date go on a line under the title, so a long title has the row's width
  (`ux-quick.css` rule 97). Desktop is unchanged.
- `verify:basecamp-docs` is 27/27. None of the three was a product defect:
  - the row wording became "Opens a preview" with the in-app viewer, and the check now holds each row's words to what
    pressing it did;
  - list rows deliberately keep a type card or glyph (one treatment per surface), and the check now knows the type card;
  - the studio's service worker answered the picture request, so the test's blocked route never applied. The suite now
    blocks service workers.
  Each changed check was shown to fail when its behaviour was broken on purpose.
- The same words sent again while the first is still going out are one command (ADR-0080). After the office has
  acknowledged the first, the same words are a new command, as H1 requires.

**Still open:** nothing from this round.

## The compromised GitHub token (2 December 2026)

`github.read_token`, pasted into a chat on 9 September and marked COMPROMISED in the vault, was **still live** on
2 December. GitHub answered `GET /user` with 200 for it. GitHub also reported that it **expires on 2 December 2026 at
23:33 UTC**, and so does `github.dispatch_token`. The check printed no token, fragment or length.

**Deleted, 2 December 2026 (night).** The owner said he does not need GitHub access and gave permission to delete both
tokens. `github.read_token` and `github.dispatch_token` were deleted from `vault.secrets`, matched by id and name; no
`github*` secret remains. No token value was read or printed. What it means for the office:
- `GitHubClient.fromVault` (`src/github/api.ts`) finds no credential and says so, so reading a private repository is
  unavailable.
- `repository_dispatch` (`src/ci/dispatch.ts`) is unavailable. GitHub Actions are off by the owner's instruction anyway.
- The GitHub-side tokens expired at 23:33 UTC on 2 December, so nothing remains to revoke at GitHub.

If GitHub access is ever wanted again, the owner does three things:
1. Create a new fine-grained token at https://github.com/settings/personal-access-tokens. Give it read-only Contents on
   the repositories he chooses, and an expiry.
2. Store it in the Supabase Vault as `github.read_token` at
   https://supabase.com/dashboard/project/baujwlzcziasnfhhkchg/integrations/vault/secrets. Never paste it into a chat.
3. If `repository_dispatch` is still wanted, do the same for `github.dispatch_token`: Contents read and write on this
   repository only.

`npm run verify:github-token` reports live or dead for each token without printing one. The production guard classifies it
as a production-heavy suite; the 2 December check made the same call read-only, from a shell, with
`ALLOW_PRODUCTION_CHECKS=1`.

## Model answer time: the real cause, and the fix (2 December 2026, 0.128.0, voice v776, hq-api v1087)

**The earlier measurement was the probe's, not the product's.** The probe kicked the worker from a US sandbox, so the worker ran in
us-east-1, 90 ms from the database in eu-central-1, and every statement cost about 100 ms. On the owner's real jobs (kicked by
the database's own heartbeat, in eu-central-1) the handler's database time is 1 to 2 s, a median of about 10 ms a statement.

**What actually cost the owner time was pickup:** 2 to 170 s (about 15 typical) between his Team HQ message and the worker starting
it, because the chat's door (voice /turn) queued the job and started nothing; the once-a-minute heartbeat picked it up.

**Fixed:** the turn kicks the worker after queuing the job, and every kick pins the worker to the database's region
(WORKER_REGION). Measured on the Sample Office: chat path picked up in 0.6 s, run 6.6 s; hq-api path database time 4,985 ms to
1,117 ms. Slack and Telegram carry the pin in code but were not redeployed (not since October; their deploy scripts reset secrets
and Telegram's webhook); it goes live with their next deploy.

**Priced, 2 December 2026 (night): what a faster reply would cost.** Measured from `public.inference_usage` over 14 days:
openai/gpt-oss-120b served 935 of 971 good calls; median 1.55 s and 90th percentile 3.7 s a call; 3.3 calls, 5,851 tokens in
and 846 out per reply; about 20 replies a day. It is **not free**: it cost $0.18 over those 14 days, about $0.0004 a reply.
162 calls failed in those 14 days (71 malformed, 48 provider errors, 38 empty, 5 transport), but 158 of them fell on 22 to 24
November, a burst of testing on free models; from 25 November to 2 December 4 of about 370 calls failed (about 1%). Retries are
not where the time goes.

**The remaining single reads are not worth batching now.** The 22 one-at-a-time reads were costed at about 100 ms each from a
probe running in us-east-1. Since the region pin (0.128.0) the worker runs beside the database and a statement takes about 10 ms,
so those reads cost about 0.2 s of a reply. Restructuring the 7,900-line handler for that is not worth its risk; the
"Not done" list in the next section is kept as the map if it is ever wanted.
The office's ceiling in `public.providers` (openrouter: $0.20 per million in, $1.00 out, $0.01 a call) shuts out the two
fastest hosts of the SAME model. Prices are OpenRouter's public list that night; monthly figures assume 600 replies.

| Option | Per reply | A month | Change needed |
|---|---|---|---|
| Today: gpt-oss-120b on the cheapest hosts | $0.0004 | about $0.25 | none |
| Same model, ask OpenRouter for the fastest host within today's ceiling (SambaNova $0.14/$0.95 qualifies) | up to $0.0016 | up to $1 | router sends `provider.sort: 'throughput'` |
| Same model on Cerebras or Groq | $0.0025 to $0.0027 | about $1.50 to $1.65 | raise the prompt ceiling to $0.35 |
| Another model: claude-haiku-5.5 ($0.10/$0.50) or gemini-2.5-flash-lite ($0.10/$0.40) | about $0.001 | about $0.60 | change the model order; needs a quality check, since prompts are tuned for gpt-oss |

The hosts' speeds are not in the public list and were not measured beforehand: measuring means calling with the office's key.

**Applied (0.141.0, the owner's choice): the second row.** `forcedProviderOptions` (`src/providers/guards.ts`) sends
`sort: 'throughput'` whenever a ceiling bounds the hosts, so OpenRouter picks the fastest host the ceiling admits. The ceiling
and the $0.01-a-call cap are unchanged, and a zero budget stays pinned to its one host. The other rows are not applied.
Live on worker v1143. First reading, three probe replies on the Sample Office: median model call 954 ms against 1,550 ms
over the previous 14 days, $0.0012 a reply (short probe replies; a real reply writes more). Three replies is a small sample;
`public.inference_usage` will show the steady figure after a few days of real use.

**What remains:** the run is mostly one model call of about 4 s (up to 11.5 s) on openai/gpt-oss-120b (cheap rather than free; see above). A faster
reply means a faster model, which is a cost and quality decision. A burst of messages is still worked one after another in one
worker, deliberately: two jobs from the same conversation at once would each answer without seeing the other.

## Model answer time: batching in progress (2 December 2026, 0.117.27 on the branch and worker v1129)

**Done, live on worker v1129:**
- **Batching primitive.** Several read-only statements go in one request (`executeMany` in `src/db/executor.ts` and `supabase/functions/worker/pg.ts`); results match one-at-a-time reads (checked on the replica).
- **Memo for the handler's reads** (`memoDb`): the mail-coverage and settled-decision reads are sent together; a failed batch keeps nothing.
- **Project work reads** (`readProjectWork`): the two lookups in one request, the briefs in one, the contexts in one that may fail alone.
- **Connections kept for ten minutes** (`idle_timeout: 600`): the staff listing had been taking 1.3 s because a second connection was re-opened each reply; now about 0.1 s.
- **Measured on a probe reply after all of the above:** 36 statements, about 5.0 s of database time (the earlier 38 and 5.6 s); the reply itself ran 13.1 to 13.4 s (earlier 14 to 17 s).

**Also live on worker v1131:** the capability and guidance reads are sent together (`capabilitySql`, `guidanceSql` are shared with their
readers). Probe reply afterwards: 35 statements, the reply 14.4 s; the database total is noisy from run to run (5.0 to 5.3 s).

**Also live on worker v1133:** the payload and the forwarded flag are sent together at the start of a job. Probe reply: 34 statements,
about 5.0 s of database time, the reply 14.7 s. Batching so far has removed four round trips per reply, which is about 0.4 s, and the
reply time has not moved much. The rest of the time is spread over the roughly 30 single reads, the router's own writes (decision and usage
rows, which use the router's connection and are not in the handler's count), and the handler's work between them. A large cut needs most of
the call sites restructured at once, which is a project in itself, not another batch.

**Not done:** about 22 reads are still one round trip each (roughly 100 ms each). Remaining groups, each needing its SQL builder split from its parser: the capability index and guidance reads (in `src/agents/capability.ts`, `src/agents/guidance.ts`), the conversation reads (in `src/handlers/instruction.ts`), the knowledge reads in `src/knowledge/retrieval.ts` (which search each target project in turn, so they need their own pass), and the router's live-job and routing writes. The model calls are 0.6 to 2.1 s each and are not what remains.

## Model answer time: the cause, measured (2 December 2026, 0.117.27)

**Root cause.** A reply's time is mostly the instruction handler's database work, not the model. Measured on the Sample Office by the
handler's own statement timing (worker v1115, `note` on each job's trace): **38 statements, 5.6 seconds in total** for one reply. The
three model calls took 0.6 to 2.1 seconds each. The direct connection is one client (`src/db/pg-executor.ts`), so the statements run one
after another, and each costs a round trip of about 110 to 150 ms. The slowest six were 1.3 s (a staff listing, which is a few rows; its
time includes waiting behind the statements started with it), 0.28 s, 0.20 s, 0.16 s, 0.13 s and 0.13 s.

**Fixed in 0.117.27:** the handler now uses the database handle the worker passes for the job, so the handler's statements are timed on
its trace (`src/jobs/worker.ts`, `timedDb`; `src/handlers/instruction.ts`, `handle(job, db)`). Literal values are removed from the record.
Tests pass (3,615) and the critical tier is 75 of 75.

**Still open, and the way to close it:** the 38 statements can be cut by batching reads that the handler makes one at a time (the staff
roster, the project brief, the capability index, the recalled conversation, the mail for the project). Each batch is one statement, so the
count and the round trips fall together. This changes many call sites in a 7,900-line handler and needs its own verification round; it is
the next piece of work, not something to rush into the reply path.

## Open items, 2 December 2026: what 0.117.26 does, and what is still open

**0.117.26 (branch only; the page change and the migration need a deploy):**
- **Phone top bar is two rows, not three.** The project name shrinks, so the theme and sign-out controls stay on the first row
  and Chat with Team and the microphone take the second. The off-page chips appear on a third row only when something is off the page.
  Measured in Chromium at 390px with the owner's data: no overflow once the page has loaded (`web/studio/bc/ux-quick.css`).
- **Document count.** Migration `1123_the_project_brief_counts_the_documents_the_page_shows.sql` makes the brief count the documents the
  page shows (25 for Legacy, not the 46 stored rows). The page's own count is `counts.items` of `app.hq_project_documents` and the
  two now agree. It is pending: applying it to production needs the owner's approval. Tested on a rebuilt replica (75 of 75 proofs).
- **Stale heading after a rename.** The save writes the heading directly (0.117.24). The original path that kept the old name is still
  not found; the round checks the result.

**Open, and what closes each:**
- **The model's answer time.** Measured on the owner's data, three model calls per instruction took 0.7 to 2 seconds each (about 3 to 4
  seconds in total). The job took 13 to 17 seconds, so about 2 to 3 seconds were spent between each call and about 3 seconds after the last.
  Those gaps are inside the answer pipeline. Finding them needs timings inside the instruction handler, which means a worker deploy.
  Two things are for the owner to approve: deploying that worker, and applying migration 1123.
- **Phone top bar at 390px** still needs the round to confirm the two-row layout on a real phone.

## Cowork round of 2 December 2026: what 0.117.25 changes, and what is still open

**0.117.25 (merged to main and deployed with the page):**
- At 1440px the "Not on this page" chips sit below the top bar, clear of the project's name. Checked on the live site with the owner's
  signed-in session (`web/studio/bc/ux-quick.css`).
- On a phone the Card Table title and the bottom bar's labels are no longer cut off (`web/studio/bc/ux-quick.css`). Checked live at 390px.
- The screenshot helper can use a preinstalled Chromium through `CHROMIUM_EXECUTABLE` (`scripts/sample/browser.ts`).

**Still open:**
- Phone top bar wraps onto three rows (the theme and sign-out controls drop onto a second row, and "Chat with Team" onto a third). Seen live at 390px.
  The fix needs a decision on where those controls go on a phone.
- Stale heading after a to-do rename: the save now writes the heading directly (0.117.24), but the path that kept the old name is not found.
- Document count: the chat's "46 documents" counts stored records; the module merges copies. The sentence is pinned by tests.
- Replies are slow. Measured on the worker (v1109): the model's answer took 10 to 14 seconds of a 13 to 17 second run. The model is the cost.

## Cowork round of 1 December 2026: what 0.117.24 changes, and what is still open

**0.117.24 (branch only, NOT deployed):**
- A to-do's new name is on the record's heading at once after a save (`web/studio/bc/wire.js`). The cause (the heading waiting for the page to redraw) is
  treated, not traced: the code path that keeps the old heading is still not identified.
- A person's name on the Team page opens their editor, as the Edit button does (`web/studio/bc/shell.js`, styled in `ux-quick.css`).

**Measurement correction for the slow-reply fix:** the 970 ms reading for the model ranking came through the Management API (the
`db-query` route). The worker uses the direct database route (its timing list says `route direct`), where that read should be much faster.
So the 0.117.23 cache is right in principle, but its size on the worker is unmeasured. Only a worker deploy with the step timings
(0.117.13) will show the real cost of each step.

**Still open:**
- Stale heading: the cause in the old path is not yet identified (the new heading write is a fix for the symptom).
- Top bar at 1440px and phone title clipping: need the live build.
- Document count wording: left, because a test pins the sentence.
- The rest of the slow-reply path: needs a worker deploy to measure.

## Cowork round of 1 December 2026: what 0.117.23 changes, and what is still open

**The slow replies: a cause found and a first fix (0.117.23, branch only, NOT deployed).** The job's trace (`job_traces`) showed a 71.5-second
instruction in which the model took 11 seconds. Each model call re-read the ranked model list through `app.model_order`, which takes about one
second on the live database, and each read also wrote a decision trace. The ranked list is now kept for 15 seconds per job, per router
(`src/providers/router.ts`, `loadAllowList`). The trace write stays. Still to measure after a worker deploy: the remaining gaps in the trace.

**Also in 0.117.23:**
- A calendar exception says when its switch is off, so "allowed" and "Off" cannot both read as true (`web/studio/app.js`). This is the decision
  taken on the calendar duty: the switch is the source of truth.
- Activity says "The team" rather than "A former team member" while the roster has not loaded (`web/studio/bc/activity-model.js`). The roster
  itself holds all eight people, and Claire's slug matches; once it has loaded, an unknown specialist is still named as a former member.
- The duties-budget proof checked "held for 30 minutes or more", which is false in the last half hour of a UTC day; it now checks the exact
  start of tomorrow (`scripts/isolated/e2e-duties-budget.ts`). The defer behaviour was correct. This was the one red proof.

**Still open:**
- Stale heading after a to-do rename: not located in the code yet (the refresh does re-read the tasks).
- Document count: the chat says "46 documents" from raw stored records; the module merges copies (by design). Left as is; the sentence is pinned by tests.
- Top bar at 1440px and phone title clipping: need the live build.
- Team names are not clickable and there is no person page: a feature request.
- The rest of the slow-reply path (the trace gaps after the ranking fix) needs a worker deploy to measure.

## Cowork round of 1 December 2026: what 0.117.22 changes, and what is still open

**0.117.22 (branch only, NOT deployed):**
- A source that has never synced shows "not read yet", not "last read never" (`web/studio/bc/shell.js`, `lastRead`). The server sends the word "never".
- Slow replies, measured from the owner's usage record (five days, 86 calls on the owner's office): the model's median is 1.8 seconds on about 750
  prompt tokens. So the model is not what makes a reply take 25 to 118 seconds. A job's own run time was 10 to 60 seconds, and most of it is
  work outside the model. Next step: time each step inside a job (the same method as the drain marks), then fix the largest.

**Still open, after this pass:**
- Calendar duty mismatch and the document-count wording: need your decision (see the 1 December section below).
- Stale heading after a to-do rename: needs a live browser run (the local prototype has no backend to save the change).
- Activity labels Claire's work "a former team member": the feed's actor records were not found in `activity_events`; the feed reads another source.
- Team names not clickable, no person page: a feature request.
- Top bar at 1440px and phone title clipping: need the live build to check.

## Cowork round of 1 December 2026: what 0.117.21 changes, and what is still open

**0.117.21 (branch only, NOT deployed):**
- "Nobody is on it" is checked against the project's Team page: the reply is replaced with the team that page lists
  (`src/agents/project-work.ts`, `claimsNobodyOnTeam`, `teamReadingLine`; applied in `src/handlers/instruction.ts`). Tests in `tests/agents/team-claim.test.ts`.
- `/settings/services` opens Services (0.117.20 follow-up).

**Investigated, with the finding:**
- Document count (46 in chat, about 24 on the module): by design. `dedupe` in `web/studio/bc/docsources.js` merges copies of the same
  document; the chat counts every stored record. Open decision: say "24 documents (46 copies)" in the chat, or count copies on the module.
- Polling: the page's own timers run about once a minute. The Slack and Telegram link watchers poll every 3 seconds, but only after a connect
  button is pressed, so they are not the source of normal traffic. The tester's count of about 1,700 requests needs their network log.
- Clipboard writes: no code in the studio writes to the clipboard. Likely the browser selecting text on a double press.

**Still open:**
- Stale heading after a to-do rename: not reproduced in a browser yet.
- Calendar duty mismatch: needs a decision on which setting is intended.
- Slow Legacy replies: cause not found.
- Activity "A former team member" for Claire's work: the roster match needs tracing.
- Top bar overlap at 1440px and phone title clipping: not reproduced locally.
- Team names are not clickable and there is no person page: a feature request.
- Sources show "last read never": needs the source-read writer traced.
- Google and Slack sign-in: see the links in the chat.

## Cowork round of 1 December 2026: what 0.117.20 changes, and what is still open

**Fixed in 0.117.20 (branch only, NOT deployed):**
- `**bold**` renders as bold in replies, with everything else still escaped (`web/studio/prose.js`, tests in `tests/bc/prose-bold.test.ts`).
- Opening a chat goes to the newest message, not the oldest (`web/studio/bc/wire.js`, `followChat`).

**Checked and left as they are:**
- "A former team member" in Activity: deliberate (CNT-02), so a specialist missing from the roster is named as such. The bug is that Claire's
  specialist work does not match the roster; not yet found. Tests pin the wording.
- The top bar wrapping to three rows, and the Card Table title clipping, did not reproduce at 390px in the local copy (two rows; the title read in full).
- The Settings title clipping: the route /settings/team redirects to home here, so the title could not be checked this way.

**Still open, needing a decision or a live look:**
- Calendar duty: the Governance exceptions list says the calendar duty is allowed since 17 September, while the calendar switch is Off. Which
  one is meant? The record (`docs/ops/deployment-state.json`) says the calendar event sync duty is off.
- "Nobody is on it" when the Team page lists eight people, and a document count that disagrees with the module. Needs a deterministic
  check against the team and the document rows, like the existing corrections in `src/agents/project-work.ts`.
- Replies on Legacy are slow (25 to 118 seconds). Not found.

## Cowork round of 30 November 2026: what 0.117.18 changes, and what is still open

**Changed in 0.117.18 (committed to the branch; NOT yet deployed):**
- A message sent and then reloaded within a second is no longer lost: the request is sent with `keepalive`, so the browser finishes it after the page goes (`web/studio/chat.js`). Proved in a live browser on 3 December (see the status table).
- The thread is in time order: this device's own acknowledgements no longer sit below later answers (`web/studio/chat.js`, `thread()`).
- A new list stays on screen when it has no to-dos yet (`web/studio/bc/todos.js`, `lists()`).
- The Layouts popover is measured where it is drawn, so at 1440px it sits inside the window. Checked in Chromium at 1440px: 1173 to 1437px.
- The "+ Note" button works: a press on it no longer pans the canvas, and its label stays on one line (`web/studio/bc/stage.js`, `ux-quick.css`).
- "Send … on WhatsApp" or by SMS is refused plainly, with nothing sent (`src/agents/sensitive.ts`, with tests in `tests/agents/sensitive-requests.test.ts`).

**Still open (not fixed):**
- Markdown: `**bold**` shows as raw asterisks in some replies. Needs a browser reproduction to find the renderer.
- Replies that stack below the answers they belong to: the ordering change above should cover the acknowledgements; not yet confirmed live.
- Top bar overlaps at 1440px on the live build ("+ People" over the project switcher). Not reproduced in the local copy, which has a different top bar.
- Phone: the project top bar wraps to three rows, the Card Table title is clipped, and the Settings title is clipped under the close button.
- Reply times on Legacy were 25 to 118 seconds in the round, much slower than the Sample Office probes. Cause not found.
- Replies can say "Nobody is on it" when the Team page lists people, and the document count can disagree with the module.
- Governance: the calendar-task duty is shown as switched on while its toggle says Off.
- Slack and Google need the owner's sign-in again.

## Open, found 24 November 2026 (version 0.115.0)

**The team answers some questions about overdue and blocked work wrongly.** On the Sample Office, "What is overdue on this
project?" was answered "There are no overdue items recorded", and "Which tasks are blocked…?" was answered "There are no
blocked tasks recorded". The records hold overdue and blocked tasks, and the project-work read returns them when called
directly. The likely cause is that the reply is shaped by the earlier messages in the same thread (test questions from
earlier runs), not by the records it was given. This is an accuracy defect, not a data loss. Until it is fixed, check any
answer about overdue or blocked work against the project page before acting on it.

Fixed the same day, live: a question about blocked tasks was answered with the list of pending approvals (migration 1121).

**0.117.0 (same day):** a reply that says nothing is overdue or blocked, or that there is no record of the project, is now checked
against the project's own read and corrected in code. Not yet confirmed in a live conversation. Still open: replies are slow and
can land under the wrong question; messages can vanish on reload; the Settings pages Memory and Requests stay on "Asking the team…" on
a cold visit (fixed in 0.117.1); Tidy overlap was not reproduced on the Sample Office.

**0.117.3 state.** Checked on the Sample Office: the replies come out in the order asked, and a question sent before a reload stays
in the thread (an earlier 'vanishing' result was a test that closed the dock). The refusal the team writes (for example the password refusal) did not show
in the dock: the dock hid every sender but the person and the Chief of Staff. Fixed in 0.117.4 and checked live, before and after a reload.
Slow replies (one to several minutes) are model latency and remain open.

**Closed in the 25 November work (not yet deployed to the worker):** a finding produced without any evidence (no document read, no
specialist deliverable) went out with no disclosure, because a request that asks for nothing to change counted as completed. The
critical proof `tg-chief-addressing` control T9 was red on this and on the commit before 0.117.0. It is now green (43 of 43), and the
full critical tier is 75 of 75. The fix is in `src/handlers/instruction.ts` and needs a worker deploy to reach the live office.

**Confirmed live (0.117.5):** the overdue and blocked corrections were checked against the Sample Office, so the entry above is no
longer waiting for a live check.

**Latency, measured 29 November 2026 (worker v1097):** three probe messages to the Sample Office, with `scripts/p4/latency-probe.ts`.
Pickup after the message was created took 4.7 to 5.2 seconds, and the run took 12.4 to 13.6 seconds, so about 19 seconds from send to
finish. Read-only jobs over 14 days show the same: instruction jobs were picked up within a second on 26 to 28 November, and no
interactive instruction was measured between 25 November 18:28 and this probe. The 46-second baseline in `supabase/functions/hq-api/index.ts`
is therefore stale for pickup. What remains is the fixed pickup, and model time. The pickup was traced on 29 November with the worker's timing list (0.117.10, v1099):
the route was direct, the pause check took 99 ms, and building the pass 801 ms, but the first pass took a further 2.7 seconds on an
empty queue. **Correction (0.117.11):** the housekeeping sweeps were NOT the 2.7 seconds. They run once a minute per warm instance now, and a
timing read with them skipped took 3,375 ms to the first pass, against 3,503 ms with them run. That is about 130 ms. The 2.7 seconds
are spent in steps that always run before the first claim, `deliverPending` and `askUnasked` (`src/jobs/worker.ts`) and the pass's own
claim, which are not yet timed separately. Pickup in three probes after 0.117.11 was 3.4 to 3.5 seconds, against 4.7 to 5.2 before; the
gain is within what the sweeps can account for, so treat it as small until more runs say otherwise. The next step is to time those
steps inside the pass, which needs one more worker deploy.

**Found on 29 November by reading the pass's own log (`scripts/p4/worker-timing.ts` prints it):** the drain takes 2.3 seconds on an empty
queue, from "drain starts" to "drain done". 0.117.13 adds a timing mark before each step of the drain (stalled jobs, exhausted jobs, owed
words, paused jobs, MCP codes and channels, deliveries, unasked questions, redelivery). Those marks reach the pass log once the worker is
deployed; until then the step is not yet measured.

**Measured on v1103 (29 November):** the stalled-job sweep takes about 1 second, the MCP codes and channels block about 0.4 seconds, the
redelivery sweep 0.2 seconds, and each of the other steps about 0.1 second (one database round trip each). **The 0.117.11 sweep skip never
worked:** `pass.ts` accepted the `recover` option and did not pass it to the drain, so every kick ran all the sweeps. 0.117.14 forwards it.
The first kick after the v1103 deploy returned HTTP 546, and the next answered normally; that was not reproduced.

**Measured on v1105 (29 November), with the skip working:** a kick inside the minute reached its first pass in 1.4 seconds, down from
3.4 to 3.5. Three probe messages were picked up in 1.5, 1.6 and 5.1 seconds. The 5.1-second one is the minute's sweep, which still runs
on the request path. Moving the sweeps to after the drain would remove it, but it changes the order in which dead workers' jobs are
recovered, so it is a decision for the owner rather than a silent change. Replies still take about 11 to 17 seconds to finish. Long answers (the
five-paragraph prompt from the brief) were then probed twice, the same day: pickup 3.5 and 5.1 seconds, run 13.7 and 13.8 seconds. So a
long answer does not take minutes on the Sample Office. The "several minutes" reports are not reproduced there; they may come from the
busier Legacy office or from concurrent work, and need a timed run in that office to settle.

**Co-work test 12, live (29 November):** the ungrounded half passes. A review in an empty Sample Office project (`allotment-yyxdv`)
opened with "I have not done this yet, and nothing has been changed", and asked for the contract. The grounded half is inconclusive: the
Sample Office project with documents (`wellness-studio-launch`) holds no venue contract, so the reply had no finding to ground. Run it
on Legacy Coaching Course, which holds the documents, with `scripts/p4/findings-probe.ts legacy-coaching-course` once you approve a write to
that office.

Defects already found and fixed are in
[`defects-fixed.md`](defects-fixed.md), kept because the shapes recur — and
distilled into the seven habits at the end of
[`new-environment.md`](new-environment.md). Nothing there is outstanding.

---


## NotebookLM slide decks — the headline was wrong

This section said *"slide decks fail, every time"* for two sessions. Running
`npm run notebook:slides` — a read, costing nothing — took ninety seconds and
showed both halves of that claim to be false:

- **The account is offered slide decks.** `get_customization_choices` lists
  `slide_deck` with two presets. Nobody had ever called it, which is the
  embarrassing part: the question "does this tier support them at all" was
  free to answer and load-bearing for everything else.
- **The notebook contains a COMPLETED slide deck** — "The Blueprint of Trust" —
  and zero failed artifacts of any kind.

So what is true is narrower and more useful: **our two attempts failed, and
slide decks work on this account.** Google no longer holds either of the
artifacts we recorded as `failed` and `abandoned`, so they were cleaned up on
their side.

What is still unknown: why those two failed. Not enough to act on, and no
longer a reason to treat the feature as unavailable.

`artifacts.retry_failed` is now wired into `act.py` as the `retry` action — it
had been in the library all along with no caller, so a failed artifact was a
dead end whose only recovery was generating a fresh one, paying the allowance
twice and losing the instructions. It is a generation as far as the meter and
0083's approval gate are concerned, both of which sit upstream of it.

**The lesson worth keeping**: a claim in this file said "every time" on a sample
of four, and stopped anyone looking for ninety seconds' worth of evidence that
contradicted it.

## Web extractions still carry furniture

`stripBoilerplate` removes bare-URL lines, their labels and named chrome on
ingest, which took the Wikipedia article in the corpus from 69,000 characters to
27,000 and made the same search return the article's real paragraphs instead of
its navigation menu.

It is not solved. What remains still contains theme toggles, "Toggle the table
of contents", language lists and the footer. The rules only delete lines they
can name, and refuse entirely if too little would survive — both deliberate,
because §10's citations are built on the stored text being what the source said.
A real readability extractor is the fix; nobody has needed it enough yet.

## Google's notebook allowance cannot be read

Compute-based since 2 September, refreshing every five hours against a weekly
cap, and exposed only in Google's own interface. The adapter library has
`AccountLimits` — notebooks, sources, tier — and nothing about compute.

So `notebook_spend` is OUR count of OUR spending, every surface says so, and the
ceiling is learned from refusals rather than known. Do not let a figure derived
from it be presented as Google's.


## 🔴 Serious — act on these

### 1. The vault export is a manual habit, not a schedule

`npm run vault:export` now exists: it reads all twenty-two secrets, writes a
Bitwarden-format JSON, encrypts it with AES-256 and a random passphrase, and
sends the file and the passphrase as **two separate Telegram messages**. Nothing
is printed and nothing is written outside a temp directory that is removed even
on failure. First run was 2026-09-06.

That closes the acute problem — a restore no longer means re-entering
twenty-two secrets from memory — and leaves a smaller one: it runs when someone
remembers. The nightly backup still excludes `vault` and still should, so until
this is on the same schedule as the dump, a secret added on Tuesday is not in
any export until someone runs the command.

**What has to happen:** put it on the same schedule as the database backup, and
import the file Grant already has.

**Update, 2026-09-09.** The database backup itself now HAS a schedule again —
`nightly-backup`, a duty, into a private Supabase bucket, with the restore
rehearsed (`npm run backup:rehearse`, 8/8). The vault export is still the
manual half: its handler would need `openssl` replaced with Web Crypto to run
in the worker, and enabling it means a copy of every credential arriving on
Telegram weekly without anyone asking first. Built when Grant says so, not
before.

---

## Fixed 2026-09-09, Phase 1 — the front end, measured

The audit of the 21-section specification found three front-end defects that
were numbers rather than opinions, and one reason they had survived: **777 unit
tests and no browser test**. Nothing here had ever opened the page.

**The page overflowed sideways on a phone.** Connections tab, iPhone 14: 533px
of content inside a 390px viewport. The cause was a grid blowout — a grid item's
default `min-width: auto` means one un-wrappable string widens the track, which
widens every card, which widens the page. The string was a note about a parked
service. Fixed at every level that could still blow out: `minmax(0, 1fr)` on the
`main` track, `min-width: 0` on `.card` and on `.conn .st`, `overflow-wrap:
anywhere` inside cards, and `minmax(min(96px, 100%), 1fr)` on the tile grid.

**Text below the legible floor.** 10.5px and 11.5px on every tab at every
viewport — seven rules, all now at 12px or above.

**Controls below the touch floor.** Rename 69×26, Detach 62×26, Switch on/off
55×36, Connect Google 126×30, the pronoun picker 89×35, and the menu opener at
42px. All now 44px on any narrow screen or coarse pointer.

Two things worth recording about how that last fix went, because both were found
by the check rather than by looking:

- The first version keyed on width alone (`max-width: 759px`). `verify:ui` then
  failed the **iPad**, which is 810px, has no mouse, and was still being handed
  26px buttons. The rule is now width **or** a coarse pointer.
- The first two versions enumerated selectors and missed four controls each
  time. It now names controls by what they are, and sets the floor with
  `!important` — the one place in the stylesheet that uses it — because six
  narrower rules written before anyone measured the page on a phone would
  otherwise win the specificity argument, and a floor that loses an argument is
  not a floor.

**And the harness, which is the durable half.** `npm run verify:ui` drives
iPhone 14, iPad and desktop across all eleven tabs (36 checks) asserting no
overflow, no text under 12px, no target under 44px on touch, and no uncaught
JavaScript. `npm run verify:talk` drives Talk to Team with real taps and real
key presses (24 checks): text entry, the keyboard send key, an empty submission,
a delegated answer, the office returning an error, the network dropping,
recovery after each, a refused microphone, a mint that fails, and the deployed
functions being ACTIVE and refusing an unauthenticated caller. Both are in
`verify:db`, so the suite now fails on a layout regression.

Grant: *"Do not consider this resolved simply because the component renders."*
Talk to Team was, in fact, fine on mobile — it lays out and works at 390px. What
was broken was that nobody could have known.

## Fixed 2026-09-09, second pass

Grant reported two symptoms — "a lot of repetition from one of the bots" and
"I need messages answered within a minute". They were six defects.

- **A message typed in Slack never became work.** `slack-events` stored the
  canonical command and never called `enqueue_inbound`. Thirty instructions
  over three days, filed and never answered. Telegram has made that call since
  0072 and voice since 0102. `app.enqueue_orphans` is now the floor under all
  three.

- **Slack never kicked the worker either**, so even once enqueued it waited
  for the next tick.

- **Grant was queuing behind the housekeeping.** Duties take priority 100 and
  his instructions were given 150 — and lower is sooner. Every calendar
  refresh outranked a message he was waiting on (0149).

- **The worker was phoning its own database long-distance.** Every query went
  over the Management API at ~1.5s each, so an empty pass cost 17–22 seconds.
  The edge worker runs on Supabase's own network and now connects directly;
  an empty pass is under a second. ADR-0007 still holds — it is about the
  sandbox, which still cannot do this.

  Measured, end to end through the deployed webhooks: Telegram 25.6s → 11.6s,
  Slack 72.1s → 15.8s. `npm run verify:latency`.

- **Marcus would not stop talking.** 0101 rewrote the duty dispatcher and
  changed `announce` from false to true on the way past. Handlers now say
  whether their own outcome is worth announcing; "nothing new" is silent.

- **And he was messaging the wrong place.** Every result went out on the pager
  bot, so work by any staff member arrived in Grant's private chat. The bot is
  now chosen from whoever did the work, which is what makes 0136's routing
  real.

---

## Fixed overnight, 2026-09-09

Kept here for one read, then they move to `defects-fixed.md`. All four were
found by running something end to end rather than by reading code.

- **No output had ever been attributed to anybody.** 736 of 736 outputs with a
  null `staff_id`, and 253 of 269 deliveries with no author, while §9 makes
  staff identities and §22 A requires "correct staff identity". A name was
  resolved for display and never persisted, so the author of a finding
  survived exactly as long as the Slack message did. It also silently broke
  the voice path: the query answering *"what was Research going on about?"*
  inner-joins outputs to staff.

- **The event ledger had never recorded a single action by the working
  system.** 75 events, every one written by a verification suite, none with a
  related job. §6 makes the ledger the spine; the table worked perfectly and
  nothing had ever used it.

- **§22 A's own sentence was classified as a request for work.** 0105's
  imperative phrase list contains "research", and so does the Research
  Director's title, so asking what Research had been doing was delegated back
  to the office instead of answered. Fixed in 0139 with three conditions at
  once, and 0105's own examples asserted unmoved.

- **`verify:chaos` was the one suite that drove jobs through the state machine
  by hand and the one suite that did not hold the queue still.** The
  crash-after-commit case failed at random because a heartbeat worker
  recovered the job in the gap between the fixture reaching `notifying` and
  the fixture writing its output.

---

## 🟠 Live but degraded

### 2. Two accounts can be suspended by a company that is not us

Supabase and Vercel both sign in with Google. That account was disabled on
2026-09-04 and reinstated on 2026-09-05 after an appeal — nothing went down,
because a disabled account breaks the login button and not the service, and API
tokens are independent of how you signed up.

Re-homing is therefore no longer urgent. It is still worth doing, because the
exposure is real and will be real again: an account another company can suspend
should not be the recovery path for two others. Backblaze, checked on
2026-09-06, uses the Google address as a username with **its own password** and
no SSO — so the backup, the thing that would actually hurt, was never at risk.

Procedure in [`account-continuity.md`](account-continuity.md), now a rehearsed
operation rather than an emergency plan.

### 3. `GROQ_API_KEY` returns 401 — retired 2 December 2026

Found by `npm run inventory`; nobody knew. The router does not use Groq. On 2 December the owner said to do what could be
done: the key was in no store the office holds (not the vault, not an agent session), so `npm run inventory` no longer
probes it. **Owner:** if `GROQ_API_KEY` is in your own environment file (for example a `.env` on your computer), delete
that line. Nothing else needs it.

---

## 🟡 Built but unproven

### 4. No human has ever pressed a button

Both channels' interaction paths are verified with synthetic presses through the
deployed endpoints, and the callback processor acts on them correctly. Grant has
now received real messages on both surfaces, but no real person has tapped 👍,
Undo or Mute. One tap turns the whole path from "checked" into "observed".

### 5. Team HQ has been opened but not judged

It loads for Grant, which retires the deployment question. Whether it *reads*
well on a phone — viewport, touch targets, whether the sparklines say anything
at a glance — is a subjective acceptance, and §13's Gate 1 precedent is explicit
that those are not marked passed before the human performs them.

### 6. Voice notes have never been synthesised

Everything up to the API call is built and checked (14 live checks: ledger,
budget reservation with its concurrency guarantee, six reasons to stay silent).
The Google Cloud TTS credential is **parked at Grant's request**. Without one,
every note degrades to text and says `no_credential` — the acceptance criterion
working, not a gap.

### 7. NotebookLM is back on, and the reason it was off has not changed

Restored on 2026-09-06 at Grant's instruction, with the credential verified the
same day: three notebooks, `available_unofficial`, a real sync run. Recorded in
migration 0061.

The risk is not that it stops working — it works. It is that NotebookLM has no
public API, so the client impersonates a browser session, which is the behaviour
the 2026-09-04 ban named. The appeal reversed a penalty, not a rule. What has
changed is the blast radius: everything the notebook feeds is cached in
`public.documents`, retrieval needs no external service, and nothing else
depends on the account. If it goes again it costs a route, not a corpus.

### 8. The corpus is one document

The knowledge layer is built and used — `npm run ask` retrieves before it asks,
and records what it retrieved as the output's sources. But the whole corpus is a
single cached Wikipedia article, so the retrieval is exercised rather than
useful. Notion authenticates and has nothing shared with it; three clicks in
Notion (⋯ → Connections → *Agentic Team Grant*), then `npm run notion:sync`.

---

## 🟢 Accepted limitations

- **Team HQ is read-only.** Actions need a confirmation model per §21 first, and
  a dashboard where you can do something irreversible by accident is worse than
  one where you cannot do anything.
- **One HQ token, no per-device revocation.** Rotating locks out every device.
  Fine for one user; not for two.
- **Telegram cannot reconcile an interrupted send.** A bot cannot read its own
  sent messages back, so an indeterminate send parks forever rather than risk
  sending twice. Slack can be asked; Telegram cannot. Not fixable.
- **Slack identity is cosmetic.** `chat:write.customize` gives name and avatar,
  not a mentionable user. Per-staff Slack apps were considered and deferred.
- **Two Telegram bots missing** — Quality and Comms. A staff member without one
  falls back to the pager, and there is a check that proves it. BotFather steps
  in [`telegram-bot-roster.md`](telegram-bot-roster.md).
- **A bot's profile photo cannot be set through the API.** It is BotFather only.
  Cosmetic; the office already shows these faces in Slack.
- **NotebookLM has no unattended client, permanently.** Not an outage and not a
  gap — [ADR-0013](adr/0013-the-project-is-the-source-of-truth.md) decided it.
  It has no public API, so any automation must impersonate a browser session,
  which is what got the account banned. A source can still be pasted in by hand
  and becomes a document like any other.

---

## What is NOT a problem, though it was on 2026-09-05

Kept briefly, because a resolved item that vanishes silently gets re-raised.

| Was | Now |
|---|---|
| The Google account is disabled and four vendors sign in with it | reinstated 2026-09-05, verified rather than assumed (migration 0049) |
| Backblaze may be locked out when its login window closes | it never had a Google login — own password, no SSO |
| The system has no knowledge layer and its replacement is undecided | [ADR-0013](adr/0013-the-project-is-the-source-of-truth.md) decided it and it is built: `public.documents`, a connector registry, Postgres full-text search, Notion connected |
| `GEMINI_API_KEY` is dead | works again with the account. Unused by anything — the router is OpenRouter-only |
| Ownership of the OpenRouter, OpenAI and Groq accounts is unknown | parked by Grant on 2026-09-06 |
| Six Telegram bots missing | five arrived, registered, configured and answering |
