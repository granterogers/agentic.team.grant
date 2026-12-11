/**
 * TIER (c): EXTENDED forensic and audit proofs. `npm run verify:extended` (or `verify:proofs` for tiers b and c together).
 *
 * Everything that is worth keeping and passes, but is not what stops a person being harmed if it goes red for a day:
 * feature walkthroughs, characterisations, the seven policy decisions, the Sample's showcase, migration-specific proofs
 * and drivers that need a browser or a heavy setup. Run on demand and before a release; the runner holds them to the same
 * rule as tier (b) (own clone, exit code, assertion floor, zero-assertion flag).
 *
 * To add a proof: ONE line, `p('<name>', <floor>, '<what it guards>')`.
 */
import { p, via } from './p.ts'
import type { Proof } from './types.ts'

export const EXTENDED: readonly Proof[] = [
  // ---- the Chief of Staff registry and its writers (moved here from the critical tier, which is capped at 70) -----------
  p(
    'registry-never-asks',
    4,
    'the registry tells the office never to ask Grant for a Gmail query, a message choice or a Notion workspace',
  ),
  p(
    'work-carries-its-project',
    2,
    'the conversation work the duplicate guard weighs says which project each piece is for, so another project is never a repeat',
  ),
  p(
    'specialist-reassign',
    6,
    'a failed specialist hand-off is reassigned to the Chief of Staff once; the Chief of Staff own failure is not',
  ),
  p(
    'specialist-unavailable',
    4,
    'a hand-off to a specialist who left the active roster before any attempt is answered by the Chief of Staff, convenes nobody and is never put on Grant (REG-018)',
  ),
  p(
    'task-owner-writes',
    3,
    'a plan task is stored with its specialist or the Chief of Staff as owner, never unowned or refused silently',
  ),
  p(
    'status-answers-from-state',
    5,
    'a status question is answered from the conversation work as recorded: queued work is still underway, and failed work is no longer shown as underway',
  ),
  p(
    'status-while-blocked',
    2,
    'a status question about a piece paused on an open question says it is waiting on Grant, and stops saying so once he has answered',
  ),
  p(
    'failed-piece-is-said',
    2,
    'a failed piece nobody took on is counted for its own turn and said in the status prompt; the Chief of Staff taking it on removes exactly that one from the count, and the prompt agrees with the reader',
  ),
  p(
    'notebook-token-upload',
    6,
    'an uploaded NotebookLM master token is checked (empty, not JSON, a storage_state and a wrong prefix are refused with nothing stored) and a real one is stored, answered by account only (issue #502)',
  ),
  p(
    'machine-key-rotation',
    16,
    'a machine key rotation keeps the old key working at hq-api, signin and voice-token only inside its window, refuses it after, finishes and rolls back, puts the functions back on a failed vault write, and prints no key (issue #512)',
  ),
  p(
    'duplicate-while-stalled',
    2,
    'a repeat of work whose first attempt has stalled (lease lapsed) starts nothing; a repeat the matcher calls different work starts a new piece (the control)',
  ),
  p(
    'correspondence-summary',
    8,
    'the §19A correspondence summary carries all seventeen fields per contact, shows what the records hold, says "not in the records yet" for the rest, and never fills a price',
  ),
  p(
    'accommodation-comparison',
    7,
    'the §19B accommodation comparison carries all seventeen fields per supplier; a supplier who has not answered is "awaiting reply", never unavailable',
  ),
  p(
    'followup-duty',
    6,
    'the daily follow-up duty puts one task per quiet thread on the list, owned by the Chief of Staff, once per thread, announces nothing, and leaves recent and stranger threads alone',
  ),
  p(
    'follow-up-task-shape',
    4,
    'a follow-up task is stored with its owner, source job and project, its detail carries the contact and action, and no due date is invented',
  ),
  p(
    'mail-awaiting',
    4,
    'a quiet thread is awaiting a reply in the right direction and is named for the counterpart, never Grant; recent and non-contact threads are not listed',
  ),
  p(
    'mail-paging',
    4,
    'the Gmail reader follows every page of a listing, stores a message that appears on two pages once, and reads one page when there is no next token (the control)',
  ),
  p(
    'duplicate-after-completion',
    2,
    'a repeat of work that already completed is answered with its result and starts nothing; a repeat the matcher calls different work starts a new piece (the control)',
  ),
  p(
    'live-1211-research-door',
    20,
    'live test of 11 December 2026: outside-world research goes to the web and convenes nobody, an unread citation is taken out, "search the web for that" is never a repeat, and "write that up" after a search writes from its kept pages (each with its control)',
    { timeoutS: 300 },
  ),
  p(
    'live-1211-notebook-plan',
    14,
    "live test of 11 December 2026: a notebook plan names and makes the notebook first, is started without a go-ahead only at dial act on a person's own turn (the executor re-checks; a forged by_dial is refused), still asks before generating, and stops when the notebook cannot be made",
    { timeoutS: 300 },
  ),
  p(
    'duplicate-while-running',
    3,
    'a repeat of work already running starts no second piece of work, identical or paraphrased; a paraphrase the matcher calls different work does start one (the control)',
  ),
  p(
    'approval-concurrent-presses',
    2,
    'two button presses that reach the office at the same moment: exactly one answers the question and the other is refused as already answered, in every round',
  ),
  p(
    'approval-consumed-once',
    4,
    'an approval is answered once: a repeated or conflicting press does not change the answer, and an option never offered is refused and leaves the question open',
  ),
  p(
    'r386-generate-boundary',
    10,
    'a notebook generation is decided by app.authorize_effect (#386): always asked about exactly this, a No remembered for a turn that is not his, one yes one generation, observe refuses',
  ),
  p(
    'r386-notebook-writes',
    8,
    'adding a link or pushing a document into the notebook goes through governEffect (#386): his own request writes once, a turn that is not his asks and writes nothing, his yes writes once, his No is remembered',
  ),
  // ---- the unified activity ledger -------------------------------------------------------------------------------------
  p(
    'activity-worker',
    8,
    "the worker's recovery sweep records one system.recovered event per reclaimed job, once, only when the ledger is on, and never fails the sweep when the ledger cannot be written",
  ),
  p(
    'activity-ledger',
    62,
    'the one activity history is read from the tables that own each fact, never invents or copies one, shows nothing of a suite, cannot cross an office, redacts what it stores, takes an idempotent and concurrent write, refuses an update or a forged external report, and fails closed',
  ),
  p(
    'activity-gateway',
    14,
    'the same ledger through the real hq-api gateway: each person reads only their own, a malformed id, instant, word or count is refused by name, a cursor never skips or repeats an event, and switched off it answers nothing',
  ),
  p(
    'activity-ledger-review',
    35,
    "each defect the independent review demonstrated stays fixed: no yes or no is invented for an answer the data cannot classify, a person-marked delivery is not provider-confirmed, a stopped job is the person's, a job filter includes every descendant, a fixture project's job-less rows are hidden, a selective filter on a busy office is complete, the page gets slugs, a chain says when it is not complete, the external door cleans and bounds what a worker sends, and no HTTP role can reach a writer",
  ),
  p(
    'activity-ledger-equivalence',
    8,
    'a filter on the activity read model (severity, category, type, agent, project, job, correlation, alone and combined) returns exactly what filtering the whole history afterwards returns, by id and in order, never partial; shown red by a pushdown predicate made too narrow',
  ),
  p(
    'activity-indexes',
    11,
    'the read model access paths are built one at a time with CREATE INDEX CONCURRENTLY while the worker keeps writing: no write refused or stalled, a plain build of the same index shown to stall (the control), a second run changes nothing, an invalid leftover is dropped and rebuilt, and the health reading names what is missing',
  ),
  p(
    'activity-native-writers',
    14,
    'tool-call events are written through the real TypeScript writer and carry the capability, step and outcome but never an input, output or error message; holding an over-budget agent back records budget.threshold_reached once a day (and nothing while the switch is off, the held-back behaviour unchanged); a rate-limit pause is an integration.rate_limited event projected from job_pauses; a broken ledger cannot fail a step',
  ),
  p(
    'activity-ledger-durability',
    11,
    'audit durability by class: a critical type is refused by the best-effort writer and a failed strict record fails the change in its own transaction; with the ledger table (and then its failure counter) deliberately broken the best-effort writer returns null, never raises and writes nothing about itself; the failure counter is bounded',
  ),
  p(
    'activity-redaction',
    60,
    'the SQL strict redactor the ledger stores through and its TypeScript twin agree byte for byte on every credential family, evasion and neighbour, in linear time, and the limits are pinned',
  ),
  p(
    'activity-office-scope',
    16,
    'the ledger fails closed: only an explicit master plus a valid office list or the explicit all-offices setting turns an office on; absent, null, empty, malformed, unknown-version and mixed settings turn it on for nobody; every writer and reader obeys one decision; the operator statements cannot broaden under a race or an interruption; and switching off deletes nothing',
  ),
  p(
    'activity-external-attack',
    47,
    'the external-worker door under concurrent writers holds its 300 per worker and 1000 per office, cannot be varied past by name or key, cannot claim a review, confirmation or approval, and the ledger tables are closed to browser roles and to edits',
  ),
  p(
    'activity-storage',
    9,
    'what the ledger costs in storage on the final schema: the three migrations add under 2 MB, the eleven read indexes cost a bounded number of bytes per row of the tables they index, a typical native event is under 1 KB with its indexes and the largest payload the table accepts under 6 KB, every kind is stored once and a replay adds nothing',
  ),
  p(
    'activity-archive-rehearsal',
    10,
    'old diagnostic events can be exported with a checksum, removed from the live table (on a disposable replica only) and restored byte for byte, the Activity read answers over what is left and again over the restored window, and no consequential event is ever in the slice',
  ),
  p(
    'activity-scaling',
    14,
    "a small office's Activity read does not grow with other offices' volume (one to eight copies of a busy history in unrelated offices, same events in the same order, none foreign), a read that cannot finish in its time budget is refused with PT504 between passes and never answered short, and a caller-armed statement timeout cancels a running read cleanly",
  ),

  // ---- answers, acknowledgements, questions --------------------------------------------------------------------------
  p(
    'acknowledgement',
    25,
    'a short "yes please" or "no thanks" answers the one open question it plainly means',
  ),
  p(
    'acknowledgement-sequence',
    28,
    "a run of acknowledgements answers questions in order and never the wrong chat's",
  ),
  p('ask-unasked-loop', 15, 'the office does not ask the same question again once it was answered'),
  p('open-question', 38, 'what is waiting on a person is findable, bounded and attributed'),
  p('refusal-reversal', 32, 'a refusal can be reversed by the owner and by nobody else'),
  p('blocker-failure', 5, 'a failed blocker answer is said, not swallowed'),
  p('step-question', 5, 'a step of a plan that needs a yes asks, and the yes resumes the plan'),
  p('outward-options', 9, 'an outward offer only promises what its press can perform'),
  p('drive-options', 3, 'the Drive question offers only options that can be honoured'),
  p('channel-options', 3, 'the channel question offers only channels that exist'),
  p('authority-characterization', 14, 'the authority matrix as it stands today (characterisation)'),
  p(
    'task-extract',
    27,
    'pulling the to-dos out of a document from a real Telegram turn: exactly the action items, on the right project, with their dates, carrying the job; none from a document with nothing to do; nothing twice; undone by app.undo_tasks_from_job; never another office\'s document, by name or id; the "Extract tasks" action reads exactly its document; "Watch only" adds nothing and the same request at "Ask me first" proceeds (ADR-0099)',
  ),
  p(
    'authority-setters-390',
    130,
    "every door that decides (tool reach, autonomy, saying, outputs, proposals, suggestions, lessons, undo, credentials, disconnects, project staff and briefs, automations, browser sessions) is told who decided and refuses no one, a stranger, another office's person and a test principal on real data; no principal has a default; a check with the office test removed is shown accepting another office's person (sabotage control) (#390)",
  ),
  p(
    'old-policy-office-507',
    14,
    "the old policy (app.may_act, app.autonomy_for) answers in the office the call can prove: another office's dial and standing yes are never read, and it answers exactly what app.may_act_in does; the old any-office dial is shown leaking (sabotage control) (#507)",
  ),
  p(
    'mixed-turns',
    14,
    'a message carrying several intents is each handled, and the rule inside it is stored whole',
  ),
  p(
    'paused-incoherent',
    6,
    'a job paused on an incoherent answer is resumed with the refusal in view',
  ),

  // ---- jobs, delegation, delivery ------------------------------------------------------------------------------------
  p(
    'job-delegation',
    8,
    'a child job inherits project, requester and correlation; fan-in waits for every sibling',
  ),
  p('fan-in-waits', 5, 'a synthesis waits for the specialists it convened'),
  p(
    'specialist-answers',
    18,
    'poor specialist output (timeout, fabricated claim, refusal) is named, never delivered, and bounded; a disagreement is surfaced with who said what, never settled silently (ADR-0100)',
  ),
  p(
    'capacity-warning',
    27,
    'the free-tier headroom warning agrees between SQL and TypeScript on every case',
  ),
  p('ci-voice-ledger', 7, 'the voice call ledger and the CI spend ledger record what ran'),
  via(
    'script',
    'backup-restore-typed',
    57,
    "a backup taken by the repository's own code restores with real types, constraints and composite keys (with controls that must go red)",
    { timeoutS: 540 },
  ),

  // ---- containment, witnesses and origins (the neighbours of tier b) -------------------------------------------------
  p('legit-origins', 19, "every real production door's origin shape is still accepted as real"),
  p(
    'witness-independence',
    9,
    'the leak witnesses do not ask the same predicate as the guard they check',
  ),
  p('witness-test-origins', 8, 'a declared test origin is visible to the witnesses'),
  p('destination-retirement', 10, 'a retired test destination is never deleted, only retired'),
  p('history-shapes', 6, 'conversation history reads every stored shape of a turn'),
  p(
    'telegram-voice-test-origin',
    5,
    'a declared voice test origin spends no runner dispatch and sends nothing',
  ),
  p('empty-command-id', 10, 'an empty command id is no command, in every reader'),
  p(
    'cancelled-owes-a-word-365',
    16,
    'a turn cancelled with nobody asking and no reason given owes the person one sentence, once; a stop he asked for, a reasoned teardown, a child step and a test turn stay silent; the old failed-only sweep is shown missing it (sabotage control) (#365)',
  ),
  p(
    'created-once-508',
    10,
    'a new project’s Activity says once that you created it, a studio rename is credited to you, a project older than its creation event still says it once, a specialist keeps their name; 0920’s reader is shown saying it twice (sabotage control) (#508)',
  ),
  p(
    'office-clock-1176',
    16,
    "the office clock follows its device by default: the zone the page sends becomes the office's (and, for the operator's office only, the deployment's), an unknown zone or free text is refused and changes nothing, an office holding its own zone is not moved, a missing office is refused and only the service role calls the door; red without 1176",
  ),
  p(
    'office-filters-513',
    12,
    "what one office reads is its own: a project's connector health is its office's (another office's dead credential never shows), public.needs_me holds only the operator office's questions and the app role cannot read it, studio_waiting reads the project's office, and the dispatcher fires one office when asked (the scheduler's form still fires all); red on the pre-1166 definitions (#513)",
  ),
  p(
    'draft-attachments-516',
    16,
    "a Gmail draft attaches only its own dashboard project's stored files: another project's (same office, by name or by id) and another office's are never listed, a job of another office gets nothing, archived, superseded, missing and unstored documents are not attachable, a job that does not exist is refused, and the worker's own selection attaches only the project's file; the function without its project filter is shown listing the sibling's file (sabotage control); red without 1169 (#516)",
  ),
  p(
    'plan-writes-515',
    14,
    "a plan's Slack post, Notion page and NotebookLM note are written only after his yes to that exact content in that exact place, only in the dashboard project's own channel, Notion home or notebook in the job's office (another office's never), once through public.deliveries, the documents ledger or a job_steps claim (an unconfirmed note write parks, never repeats), and changed words re-ask; red on a clone without 1170, 1171 and 1172 (#515)",
  ),
  p(
    'plan-calendar-519',
    18,
    "a plan's calendar event is added only after his yes to that exact event (title, start, end, zone, every guest), at the dial that lets work act and in spite of the diary duty's standing yes; only to the office's own primary calendar, with sendUpdates=none, once (claimed in job_steps, found again by its private tag; an unconfirmed write is never sent twice); a changed event re-asks; an outside guest reads outside and still asks, and his yes to that exact event lets it proceed; an invalid event asks and writes nothing; another office's job is never served this office's Google; red on a clone without 1177 (#519)",
  ),
  p(
    'plan-mcp-519',
    22,
    "a plan's MCP tool call (two real Streamable HTTP servers on loopback, JSON and an event stream) is made only after the office's owner switched that tool on (a stranger, another office and a destructive tool are refused) and he said yes to the exact server, tool and arguments; arguments that break the tool's schema ask nothing; one call with exactly those arguments and the office's own vaulted credential, claimed once in job_steps (an unanswered call parks and is never sent twice); changed arguments re-ask; a no is remembered; the result is cut to its bound and fenced as data, and an instruction inside it is not followed; the office's own server reads office and an outside one outside (#514); another office's plan, brief, job and credential never see it; switched off, a changed schema or a disconnected server is not offered; red without 1186 and 1187 (#519)",
  ),
  p(
    'slack-vault-signing-1178',
    15,
    "a Slack signing secret rotated from the Reconnect Slack form is accepted at once: with the endpoint's deployed copy stale, a request signed with the vault's current secret is accepted through public.slack_signature_ok and one signed with the old copy still is; neither, all zeros, an hour-old timestamp, a malformed timestamp and an unknown version are refused; a tampered body and an empty vault sign nothing; only the service role may ask; slack.client_id is held and never overwritten on re-apply; red without 1178",
  ),
  p(
    'channel-acting-credential-1180',
    6,
    "Settings > Messaging judges a channel by the credential its messages ride on: Slack reads ok on a live bot token beside a dead configuration token, and says so; the health list (app.hq_connections) still shows the dead configuration token; a dead bot token is never hidden by a healthy maintaining one; a service with only a dead maintaining credential still reads degraded; Telegram's row is unchanged; red without 1180",
  ),
  p(
    'recovered-channel-1182',
    7,
    "Settings > Messaging reads a channel as struggling only while nothing has got past its failure: Slack with one invalid_auth followed by sent deliveries is not degraded and does not say 'refusing', and still reports the day's failure (1, invalid_auth); a failure after the last sent delivery reads degraded, 'refusing messages'; a Slack delivery does not get past Telegram's failure; only failures read degraded; red without 1182",
  ),
  p(
    'test-office-full-abilities-1192',
    44,
    "the TEST office has full abilities while the owner's switch (system_config test.office_full_abilities, inserted on, not self-adjustable) is on: its synthetic work passes the worker's containment (NotebookLM, Slack, Drive, calendar), the web-search doors, the NotebookLM and Google credentials and a delivery to a chat no office holds, never Grant's chat; a fixture TEST project, Grant's office and another person's office stay contained at every door; the harness member decides in a non-fixture TEST project (never Grant's) and the turn shows in its chat; off, missing or not JSON true restores containment; the SQL predicate without its office check leaks in SQL (detector) and the worker's own office check still refuses; red without 1192 (ADR-0105)",
  ),
  p(
    'platform-health-1188',
    27,
    'Settings > Usage and health > Platform health reads the platform against platform.free_tier_limits: Storage 60% green, 75% orange, 86% red, per bucket, and a changed limit changes the level; the SQL lines agree with levelFor; an interrupted backup run is orange with its bytes and a run being written is not counted; a refused prune is orange with its own sentence and nights running; cron failures orange from 1, red from 5; the heartbeat red with none, orange at 10 minutes; another office is refused operator_required with no figure; only service_role reaches the doors; the token setter refuses wrong shapes and other offices, stores a right one and drops the cache; the token door serves only the operator as their own office; the cache refuses a credential; a platform_level that never says red is caught (control); red without 1188 (ADR-0102)',
  ),
  p(
    'slack-reconnect-1179',
    28,
    "the office owner reconnects the deployment's Slack app through Slack's consent screen: through the REAL slack-oauth callback a state minted for the operator's office stores the new bot token in the vault, re-enables the credentials row and teaches the workspace its bot user, with the token in no redirect; a replay, a forged state, an expired state, another workspace and another app change nothing; begin refuses a person's office, someone who is not the office's person and a missing Client ID; a person's state still installs their own workspace (0891 unchanged); the signing secret alone is stored cleaned and refused empty, as a token, the wrong length and non-hex, each with its reason, and only by the office's person; only the service role may call the doors; red without 1179",
  ),
  p(
    'removed-todo-375',
    10,
    'a to-do removed through the real writer is not in the project’s list, a finished one still is as done and an open one still is, putting it back lists it again and the row is never deleted; 1097’s reader is shown listing it again (sabotage control) (#375 item 6)',
  ),
  p(
    'hq-series-window',
    4,
    'the daily series reads only its window and gives 0752’s exact answer on rows seeded on both sides of every edge, in a non-UTC zone; the seeded counts are in it; a window a day late is shown giving a different answer (control) (1142)',
  ),
  p(
    'offsite-drive-510',
    9,
    'the weekly off-project copy is registered, the consent asks for drive.file beside drive.readonly and nothing else new, a passphrase of 24+ characters is in the vault and re-applying the migration keeps it; with it removed a new one is made (control) (#510, 1143); a healthy sign-in made before drive.file reports exactly it missing, the same sign-in with every permission reports nothing (control), a dead one claims no gap (1144)',
  ),
  p(
    'project-by-slug-1145',
    6,
    "a project is found by slug, spaced slug and id, not by another office's; nothing raises; the page's document order saved by slug is kept; another office's is refused (control) (1145)",
  ),
  p('enumeration-agreement', 7, 'two readers of one list agree on what is in it'),

  // ---- the seven policy decisions ------------------------------------------------------------------------------------
  p('policy-vikunja', 20, 'policy decision: Vikunja'),
  p(
    'policy-slack-channels',
    24,
    "policy decision: Slack channels; another office's project is told Slack is not connected there, quietly (#406)",
  ),
  p('policy-notion', 12, 'policy decision: Notion'),
  p('policy-slack-rotation', 15, 'policy decision: Slack token rotation'),
  p('policy-learning', 18, 'policy decision: what the office may learn and from whom'),
  p('policy-retrieval', 12, 'policy decision: cross-project retrieval'),
  p('policy-proactive', 21, 'policy decision: proactive autonomy'),

  // ---- documents, knowledge, retrieval -------------------------------------------------------------------------------
  p('retrieval-scope', 3, 'retrieval reads only the scope of the turn'),
  p('detach-retrieval', 19, 'a disconnected source leaves active retrieval'),
  p('document-preview', 39, 'a document previews as what it is'),
  p('chunks', 33, 'long documents are chunked and found by their passages'),
  p('drive-index', 29, 'the Drive index covers what is attached'),
  p('import-fetch', 30, 'importing a document fetches only what was asked for'),
  p('import-source-gate', 27, 'an import is gated by its source'),
  p(
    'project-documents',
    88,
    "a project's documents are logical items with versions and an explicit import",
  ),
  p('project-ownership', 5, 'a project belongs to one office'),
  p('project-calendar', 60, 'project calendar events'),
  p('project-calendar-conflict', 17, 'calendar conflicts are found and said'),
  p('style-keep', 19, "a person's style is kept across versions"),
  p('web-research', 23, 'web research is bounded and attributed (rolled back)'),
  p(
    'web-research-quality-1211',
    36,
    "web research keeps only what is about the question and answers only from it (11 December TEST run): the search is asked for the subject, never the whole sentence, at most 3 times; of the live run's four GOV.UK pages three are never opened and the fourth is read, noted 'not about ..., so not kept' and counted, while the battery pages are kept; the model is shown kept pages only and a sentence with a figure its page lacks, an uncited one and one citing an unread page are removed and counted; nothing relevant keeps and cites nothing and says so; the ledger records provider and query, and app.hq_web_search reports the last provider with no query or key; app.hq_set_search_key refuses empty, wrong shape, another service's key and another office, stores a right one cleaned, which the worker reads and the status never shows; the chain then starts at Tavily and asks GOV.UK only for UK-government questions; the key is infra; controls catch a kept GOV.UK page, a mismatched figure and a leaked key; red without 1193 (ADR-0107)",
  ),
  p('google-connections', 28, 'a Google connection is one per office with a durable state'),
  p(
    'google-connection-backfill',
    48,
    'the Google connection backfill states only what the evidence shows',
  ),
  // Capability coverage, Projects and Documents gaps (1183, ADR-0098).
  p(
    'heavy-project-archive',
    18,
    'a project holding 250 documents, 50 links and 220 to-dos archives and unarchives in bounded time with every row intact; its Docs stay readable and searchable, it leaves the project list, waiting-on-you, the team list and My Tasks, Activity records both ways, another office is untouched',
  ),
  p(
    'bulk-operations',
    12,
    'the bulk operations the office offers, at size: 200 to-dos marked done and given one write per row with foreign rows refused in place, 200 files dropped as 200 documents, 250 documents reordered in one call (non-ids skipped), a heavy project purged in one call',
  ),
  p(
    'file-edges',
    13,
    'a dropped file at its edges: empty refused with no row, half a row impossible, hostile names stored and shown exactly, malformed files filed but not indexed, 8 MiB filed, text indexing bounded, nothing crosses offices',
  ),

  // ---- channels and the Sample ---------------------------------------------------------------------------------------
  p('slack-oauth', 17, 'Slack install: the callback binds a workspace to one office'),
  p('slack-send', 20, 'Slack send: answers come back to the installing person'),
  p('slack-sender', 18, 'Slack sender identity'),
  p('telegram-link', 14, 'Telegram link: connect and disconnect for a non-operator'),
  p('vault-export-door', 4, 'the vault export door refuses everyone but the operator'),
  p('vikunja-health', 19, 'Vikunja health is reported honestly'),
  p(
    'mstodo-lists',
    36,
    'Microsoft To Do (ADR-0103): app registration, PKCE connect through the real callback, every list imported, one list per live project (adopted, made, renamed, archived left alone), no duplicates on re-run, office isolation, Vikunja parity, disconnect',
  ),
  p('sample-dates', 8, "the Sample's dates stay believable"),
  p('sample-gateway', 26, 'the Sample is read-only through the gateway'),
  p('sample-office', 37, 'the Sample office is built and refuses writes'),
  p('sample-showcase-readers', 28, 'what a Sample visitor reads is the showcase and nothing else'),

  // ---- characterisations and drivers that print findings, not assertions ---------------------------------------------
  p(
    'e2e-instructions',
    0,
    'how thirteen natural-language instructions are classified and routed (a printed characterisation, no assertions)',
    { informational: true },
  ),

  // ---- a real browser (slow; needs Chromium and the proxy CA, see CLAUDE.md `npm run trust:proxy-ca`) -----------------
  p(
    'combined-browser',
    70,
    "Team HQ in a real browser as a person and as a Sample visitor: draws, no overflow at the phone width (390 and the narrowest, 320, where the project's name is at least 70px: #453), a guest's writes refused",
    { args: ['--only=320,390'], timeoutS: 500 },
  ),
  p(
    'chat-dock-browser',
    30,
    'Team Chat dock, real page and real voice door: one typed message is one command for the right person and project, a lost response is retried under the same message name and filed once, and a second visit lands in the same conversation',
    { timeoutS: 420 },
  ),
  p(
    'series-ui-browser',
    46,
    'Team HQ My Tasks, real page and real gateway: ticking a recurring reminder completes that time only, Stop repeating is its own single press (QA F57) that cancels exactly that series and offers Undo (also from the Repeating reminders section when it is not due: #450), stopping again is a no-op, another office cannot stop it, and the proof reads the database (a refused stop turns it red)',
    { timeoutS: 420 },
  ),
  p(
    'task-record-done',
    20,
    'Team HQ task record, real page and real gateway, desktop and phone: Mark done turns into Reopen without a reload and back again, the list tick agrees, a double press writes once, and a refused write leaves the record as it was and says so (#436; `--sabotage-redraw` turns it red)',
    { timeoutS: 420 },
  ),

  // ---- migration-specific and structural proofs ----------------------------------------------------------------------
  via(
    'plants',
    'p2-backfill-plants',
    18,
    'the ownership backfill ABORTS on data it cannot prove (six plants and a control)',
    { timeoutS: 300 },
  ),
  via(
    'fk',
    'ownership-composite-fk',
    31,
    'the composite ownership keys hold under a role that bypasses row security (needs the schema BEFORE 0654)',
    { timeoutS: 300 },
  ),
  via('sql', 'ux-activity-via', 1, 'migration 0920: Activity says which door', {
    file: 'ux-be/01-activity-via',
    okRe: 'PASS 01',
  }),
  via('sql', 'ux-project-search', 1, "project search finds only the office's own", {
    file: 'ux-be/02-project-search',
    okRe: 'PASS|all checks passed',
  }),
  via(
    'sql',
    'ux-search-by-date',
    1,
    'migration 1128: a date finds what happened in the office that day, and only its own',
    {
      file: 'ux-be/08-search-by-date',
      okRe: 'PASS 08',
    },
  ),
  via(
    'sql',
    'ux-echo-one-command',
    1,
    'migration 1130: the same words sent again while the first is going out are that one command; after it, two',
    {
      file: 'ux-be/09-echo-is-one-command',
      okRe: 'PASS 09-echo-is-one-command',
    },
  ),
  via(
    'ts',
    'ux-echo-concurrent',
    1,
    'migration 1130: three identical posts at once are one command; in three projects, three',
    {
      file: 'ux-be/09-echo-concurrent',
      okRe: 'PASS 09-echo-concurrent',
    },
  ),
  via(
    'sql',
    'ux-archived-project-question',
    1,
    'migration 1131: a question about an archived project is not waiting on him; unarchiving brings it back',
    {
      file: 'ux-be/10-archived-project-question',
      okRe: 'PASS 10-archived-project-question',
    },
  ),
  via(
    'sql',
    'ux-typed-project-turn',
    1,
    'migration 1148: a turn typed in a project goes to the team; said rows carry their job (QA F43 F50 F32)',
    {
      file: 'ux-be/11-typed-project-turn',
      okRe: 'PASS 11-typed-project-turn',
    },
  ),
  via(
    'sql',
    'ux-create-once',
    1,
    'migration 1150: one request makes one project however often it is sent; an exact duplicate name is numbered (QA F27)',
    {
      file: 'ux-be/12-create-once',
      okRe: 'PASS 12-create-once',
    },
  ),
  via(
    'sql',
    'ux-one-sentence-quick-answer',
    1,
    'migration 1152: a spoken or office-level turn of more than one sentence goes to the team, not to a canned quick answer (QA F50)',
    {
      file: 'ux-be/13-one-sentence-quick-answer',
      okRe: 'PASS 13-one-sentence-quick-answer',
    },
  ),
  via(
    'sql',
    'ux-said-earlier-today',
    1,
    'migration 1153: the day’s turns in a thread are read with their local time, never another thread’s or yesterday’s, and recall reaches a turn on some of the question’s words (QA F39)',
    {
      file: 'ux-be/14-said-earlier-today',
      okRe: 'PASS 14-said-earlier-today',
    },
  ),
  via(
    'sql',
    'ux-stop-is-a-stop',
    1,
    'migration 1154: "Stop." cancels the request still queued in that chat at once and says so, turn_status calls it stopped, and another chat, a rule about updates and a stop with nothing running are left alone (QA F55)',
    {
      file: 'ux-be/15-stop-is-a-stop',
      okRe: 'PASS 15-stop-is-a-stop',
    },
  ),
  via(
    'sql',
    'ux-an-answer-lists-its-todos',
    1,
    'migration 1155: each answer in the chat record lists the to-dos its job made, in order, with date, state and project; an answer whose job made nothing lists none, and a to-do no turn made is listed under no answer (QA W1c)',
    {
      file: 'ux-be/16-an-answer-lists-its-todos',
      okRe: 'PASS 16-an-answer-lists-its-todos',
    },
  ),
  via(
    'sql',
    'ux-a-request-carries-its-answers',
    1,
    "migration 1156: an approval waiting in Settings → Requests carries its own answers in order and names its project, the count is unchanged, and another office's approval is not listed (QA F69)",
    {
      file: 'ux-be/17-a-request-carries-its-answers',
      okRe: 'PASS 17-a-request-carries-its-answers',
    },
  ),
  via(
    'sql',
    'ux-an-archived-project-stops-asking',
    1,
    'migration 1158: archiving a project takes its to-dos off My Tasks, stops its reminders firing and takes its questions out of Requests and the needs-you list; unarchiving brings all three back unchanged, and to-dos outside it stay listed throughout (QA F67)',
    {
      file: 'ux-be/18-an-archived-project-stops-asking',
      okRe: 'PASS 18-an-archived-project-stops-asking',
    },
  ),
  via(
    'sql',
    'ux-a-reminder-says-which-clock-it-keeps',
    1,
    'migration 1157: every to-do My Tasks returns carries the zone the office fires reminders on, so a reminder time is written on the clock it fires by (QA F57)',
    {
      file: 'ux-be/19-a-reminder-says-which-clock-it-keeps',
      okRe: 'PASS 19-a-reminder-says-which-clock-it-keeps',
    },
  ),
  via(
    'sql',
    'ux-a-reconnect-chore-names-the-service-in-words',
    1,
    'migration 1159: a reconnect chore reads "Reconnect Google Calendar", not the slug and the credential name, found again by its key (QA F05)',
    {
      file: 'ux-be/20-a-reconnect-chore-names-the-service-in-words',
      okRe: 'PASS 20-a-reconnect-chore-names-the-service-in-words',
    },
  ),
  via(
    'sql',
    'ux-a-request-answered-with-a-question-waits-on-needs-me',
    1,
    'migration 1160: a direct command or assignment the office answered with a question, having done nothing, puts ONE continuing item on Needs me that closes itself on his next message or an effect; a question, a greeting, a turn that acted and a harness job raise nothing; an offered to-do is filed by a yes and never by a no (#300, #292)',
    {
      file: 'ux-be/21-a-request-answered-with-a-question-waits-on-needs-me',
      okRe: 'PASS 21-a-request-answered-with-a-question-waits-on-needs-me',
    },
  ),
  via(
    'sql',
    'ux-an-unresolved-incident-reminds-less-often',
    1,
    'migration 1165: an unresolved incident is told at once, reminded after the base (24 h), then 3 days later, then weekly, never daily for ever; the base is the setting incidents.remind_base_hours and a malformed one reads 24; a recurrence after a fix starts again at the base (#413). Fails before 1165 (control)',
    {
      file: 'ux-be/22-an-unresolved-incident-reminds-less-often',
      okRe: 'PASS 22-an-unresolved-incident-reminds-less-often',
    },
  ),
  p(
    'activity-brief-425',
    9,
    'asked what happened on a project this week, the real handler puts the office’s own Activity history in the prompt, narrowed to that project: its recent event and not another project’s, an office-wide one, an eleven-day-old one, another office’s (witnessed in that office’s own read) or a suite’s message; asked outside a project, it is office-wide; a question about something else, and the ledger switched off, carry no brief (controls) (#425 b)',
    { timeoutS: 300 },
  ),
  p(
    'qa-1207-f39-earlier',
    7,
    '"what did I tell you … today" answered "no record" over a turn in the same chat is answered from the chat’s record, once, with its time, and is not taken as a request to send; a thread with nothing earlier never invents one (QA F39)',
    { timeoutS: 300 },
  ),
  p(
    'qa-1207-e-forget-undo',
    16,
    '"I prefer ..." is offered in code; "Add the usual.", "Move it to the 14th." and "Tell them no." with nothing named are asked about and change nothing (QA group C); "Forget that." after a preference forgets it and declines its offer instead of running the stop; "Undo the last thing you did." / "Take it back." take back the to-do this chat just made, leave older and changed ones alone, and say when there is nothing to undo (QA F45 F47 F49)',
    { timeoutS: 300 },
  ),
  p(
    'qa-1207-task-list',
    31,
    'a list of to-dos in one message files one to-do per item, each with its own title and date, and the reply names every one; a day of each month is a monthly repeat (QA F13 F26 F56 R73 R75)',
    { timeoutS: 300 },
  ),
  p(
    'qa-1207-modules',
    11,
    'migration 1151: the brief the team reads holds the Schedule, contacts with email and phone, and each task’s Card Table column; a reply saying "no record of a schedule" or "no email on record" against them carries the store instead (QA F66 F33 F52)',
    { timeoutS: 300 },
  ),
  p(
    'qa-1207-f59-deadline',
    9,
    '"the deadline for X is now the 10th" moves the named to-do and says the day in words; a name that fits none or two changes nothing (QA F59 F44)',
    { timeoutS: 300 },
  ),
  via('sql', 'ux-mcp-tools', 1, 'MCP tools per office', {
    file: 'ux-be/03-mcp-tools',
    okRe: 'PASS 03',
  }),
  via(
    'sql',
    'ux-style-profiles',
    1,
    "style profiles are one per person and never another office's",
    { file: 'ux-be/04-style-profiles', okRe: 'PASS 04' },
  ),
  via(
    'sql',
    'ux-mcp-calendar',
    1,
    "the MCP calendar tools read and write only the caller's office",
    { file: 'ux-be/05-mcp-calendar', okRe: 'PASS 05' },
  ),
  via('sql', 'ux-web-sources', 1, "web sources a project reads are the project's own and bounded", {
    file: 'ux-be/05-web-sources',
    okRe: 'all checks passed',
  }),
  via(
    'sql',
    'ux-audit-1021',
    1,
    'migration 1021 audit proof (ends in a deliberate PROOF_OK exception)',
    { file: 'ux-be/07-audit-1021', okRe: 'PROOF_OK', okRc: 3 },
  ),
  p('ux-artifacts', 1, 'the report pipeline end to end with a fake model (rolled back)', {
    file: 'ux-be/05-artifacts',
    okRe: 'ALL PASSED',
  }),
  p(
    'ux-style-adopt',
    1,
    "adopting a style changes the report's colours and records what was adopted",
    { file: 'ux-be/06-style-adopt', okRe: 'ALL PASSED' },
  ),
]
