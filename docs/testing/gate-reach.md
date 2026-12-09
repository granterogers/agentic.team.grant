# What the release gates reach (#414), 4 October 2026

> **Re-read from source on 4 December 2026.** The October marker list below is out of date. What each of the 76 old-gate
> entries names today, read from its source (a reading, not a measurement):
>
> - **No old-gate suite writes into Grant's office.**
> - **Nine drive the gateway with the office key** (`hq.api_token`): `verify:stop`, `verify:connectors`,
>   `verify:organising`, `verify:recovery`, `verify:mytasks`, `verify:history`, `verify:security`, `verify:tasks-ui`,
>   `verify:upload`. The gateway acts in the TEST office for that key (`supabase/functions/hq-api/index.ts`: "the
>   machine key's is the test office"). `verify:connectors` and `verify:history` are already in `gate:safe`.
> - **Five only read the operator office:** `verify:proposes` (governance), `verify:backups` and `verify:drains` (office
>   health), `check:standing`, `check:believes`.
> - `verify:run2-live` asks `app.authorize_effect`, which decides and writes nothing. `check:machine-key` audits the key
>   itself.
> - `verify:run4-live` and `verify:run5-live` post as Grant's Telegram user, but only into a DECLARED test chat, which
>   `public.sender_admitted` (0683) gives to the test office whoever sends it. Production agrees: harness Telegram jobs
>   in a person office stop on 4 October; every one since (387 by 22 October) is in the test office.
> - `verify:mytasks` runs a job in-process (`runJob`), which can call a model, so it stays out of the model-free
>   `gate:safe`.
>
> **Done, 7 December 2026, with Grant's go-ahead:** the six model-free office-key suites were run against production
> under fingerprints. Five (`stop`, `organising`, `recovery`, `security`, `upload`) are now `npm run gate:safe --
> --part=officekey` and are classed `sample` in `docs/testing/suite-classes.json`, like `verify:history` and
> `verify:connectors`, which also write only in the test office. The part's first run: 9/9, GRANT [], SAMPLE [], every
> other office [] except the test office's own projects.
>
> - The run found a real product bug. The gateway's signed-link rule listed the office's projects, the API caps a list at
>   1000 rows, and the test office has 1892, so uploads to newer projects got no link (`verify:upload` 12/17). The rule
>   now asks about the one project (0.175.0, deployed). `verify:upload` is 17/17.
> - `verify:recovery` passed every product check, then its teardown deleted from the append-only `public.events`, which
>   rolled the whole teardown back and left its project active in the test office. The teardown (and the same line in
>   `organising` and `mytasks`) now keeps the history and accepts the project archived. The leftover was archived.
> - `verify:tasks-ui` is **retired, not reclassified**: it drives the older studio at `/classic`, which no address serves
>   since 20 November 2026, so it cannot pass. Team HQ's To-dos are covered by `verify:basecamp-todos` and
>   `verify:basecamp-todos-live`.

Two gates exist, and they answer different questions.

| | `npm run gate:safe` | `npm run gate` |
|---|---|---|
| Question | Is the build sound, and did running the checks leave every real office untouched? | Does the whole office still behave end to end? |
| Touches Grant's office | **No.** Asserted: Grant and every other office are fingerprinted before and after and the gate fails if either moved | **Yes, for some suites** (below) |
| Spends model calls | **No** | Yes, for some suites (below) |
| Runs when | Any time, serialised, in the foreground; one health reading first, and it stops rather than add load to a slow platform | Deliberately, with `HQ_PRODUCTION_INTENT=1`, when the platform is healthy |
| Length | about 11 minutes, in two parts (`--part=static`, `--part=production`) | much longer |

**Update, later on 4 October:** three parts now. `--part=identity` adds `verify:delivery-office`, `verify:channel-link`,
`sample:channel-link`, `verify:history` and `verify:connectors`; `verify:talk` joined the static part. The fingerprint check
excepts the TEST office only (the quarantine office, where `verify:history` writes its fixtures). Last result: static 18/18,
production 10/10 (GRANT [], FOREIGN [], SAMPLE []), identity 8 of 8 suites passing.
(Later on 4 October: the static part gained `check:suite-offices`, the #403 ratchet over scripts that still insert into a carrier
table with no office; it reads source only and was run on its own, the full static part has not been re-run since.)

## What `gate:safe` runs (all passed on 4 October)

**Static and local** (about 3 minutes): lint, typecheck, the unit and regression tests (4,276), `check:migrations`,
`check:secrets`, `check:templates`, `check:branding`, `check:suite-classes`, `check:ownership`, `check:office-edges`,
`check:carrier-writers`, `check:anon-exposure`, `check:machine-key`, `check:callers`, `check:consumed`, `verify:wired`, and
`verify:basecamp-project-turn` (the page states its project, against a fake office, 37 checks).

**Production, as the Sample or on the test office** (about 8 minutes): `verify:hq` (49 checks of the gateway, converted
from Grant's office to the TEST office, with the tool it presses put back exactly as it was found), `verify:incidents`,
`verify:named-project`, `sample:dock`, `sample:notice-link`, `sample:labels`, and the before/after fingerprint of all 25 offices.
Last result: **10/10, GRANT [], FOREIGN [], SAMPLE []**.

## What it does NOT cover

* Anything that needs a model. A reply's wording, delegation, routing quality, the coherence gates on live answers.
* Voice. **Voice note: MANUAL REAL-MIC ACCEPTANCE REQUIRED. Talk to Team: MANUAL REAL-AUDIO ACCEPTANCE REQUIRED.**
  `verify:talk` was retargeted at Team HQ on 4 October (it used to drive `/classic/`) and is in `gate:safe`'s local part: 36
  checks over a desktop and an iPhone-sized touch leg - the control (44px, hit-tested), the states, the loaded project carried
  in the session request, every microphone track stopped on hang-up, each failure's wording and recovery, no control on the
  portfolio or for a project outside the office. **Its media and connection are SIMULATED**: it proves the control and the
  session boundary and nothing about audio, and it was proved able to fail (project not carried; tracks not stopped).
  `sample:voice` covers the deployed session boundary as the Sample. The two manual acceptances stand.
* The delivery side: nothing here sends to Telegram, Slack, email or a phone.

## What the old gate reaches

Counted from each suite's source for markers (an operator or Grant reference, a vault or operator token, a model-spending path,
a write to a `public` table). **A marker count is not a measurement**: it finds the reach a suite names in its own text, not
what it does through a function it calls. Read it as where to look first. `npm run gate` is 76 checks today (the issue said 37).

**CONVERTED on 4 October (class `sample`, no model call; each run bracketed by fingerprints of all 25 offices):**
`verify:history` (58/58) now builds its subjects in the TEST office and runs every rolled-back block in the SAMPLE office
(it used Grant's: a transient project, job and lock on every run), with a Slack workspace and sender written inside the
block; its one "from Grant" assertion became "from the person whose office it is". `verify:connectors` (55/55) already
wrote to the test office; its remaining reads of Grant's roster (`staff_may_use` over the operator office) now ask the
test office, where the tool was offered. Both left GRANT and SAMPLE fingerprints unchanged (the test office's project
count moved, which is the quarantine office doing its job). The marker count had called `verify:history` a model
spender; reading the file finds no dequeue, no job run and no provider call, so it makes none (the cause of the
miscount was not established).

**CONVERTED on 4 October, run 2 (class `sample`, in `gate:safe --part=ops`; Grant and every other office fingerprinted
before and after, unchanged):** `verify:run3-live` (26/26; its refusal probes now aim at the SAMPLE as the victim, so a
regression in a refusal would change the Sample and not Grant), `verify:drains` (8/8), `verify:dryrun` (25/25),
`verify:proposes` (26/26, test office). Two of them were RED and nobody knew: `verify:drains` injected jobs with no
`office_id` (NOT NULL since the office model), so its three controls could not run, and `verify:backups` did the same in its
pager section and also assumed a real restore rehearsal was recent (it was 13 days old on 4 October, which is correctly
overdue and has raised a real chore). Both repaired: injected rows carry an office (the Sample's, rolled back; the system
office for deployment-level backup jobs), and the healthy threshold is moved far past any real age rather than assumed.
`verify:backups` (now green, 28 checks) stays `production-heavy` on purpose: backups and their pager are deployment-level and
its drives write chores for each operator office, always inside a statement that ends in a rollback and asserted not to
have changed anything; it is not in `gate:safe`.
**A real finding from it:** the last restore rehearsal that passed was 21 September, so the backup chore "Prove the
backup can still be restored" is open on Grant's list and correct. `npm run backup:rehearse` restores the newest archive
into a scratch schema (heavy; not run here).

**Still names an operator or Grant office reach (convert next, in this order):** `check:leaks` (6; read-only, it reads
Grant's deliveries to prove nothing escaped, which is its job), `verify:run3-live` (3), `verify:proposes`,
`verify:backups`, `verify:dryrun`, `verify:drains`, `check:standing`, `check:believes`, `verify:run2-live` (1 each;
`check:standing` and `check:believes` are read-only).

**Spends model calls by marker:** `verify:history`, `verify:mytasks`, `verify:resumes`, `verify:unified`,
`verify:artifact-slack`, `verify:collaborates`, `verify:escapes`, `verify:another-go`, `verify:capability-claims`,
`verify:lastword`, `verify:judge` and the live-answer checks. Each is one or more paid turns; none should be run in a loop.

**Writes fixtures into a real office by marker (twelve or more write sites):** `verify:mytasks` (39), `verify:history` (35),
`verify:final-audit-live` (32), `verify:knowledge`, `verify:mail`, `verify:identity`, `verify:run4-live`, `verify:run5-live`,
`verify:tasks`. The convention of this repository (#45) is that a suite testing something that filters fixtures uses a real
subject and tears it down; those suites do, and each is one crashed run from debris, which is the case `check:leaks --sweep`
exists for.

**Read-only by marker (safe to run against production as they stand):** `check:door-origins`, `check:voice-sessions`,
`verify:schema`, `verify:wrappers`, `verify:transitions`, `verify:knows`, `verify:reach`, `check:icons`, `check:pressable`,
`check:tokens`, `check:backend-ref`, `check:one-brain`, `check:reachable`, `check:undo`, `check:answerable`,
`check:system-secrets`, `check:office-raw-sql`, `check:office-conversion`, `check:gateway-wrappers`, plus those already in
`gate:safe`.

## The honest status

* `gate:safe` is green and is safe to run. It is the gate to run for ordinary work.
* The old gate is **not** converted. Converting it means giving each suite its own office (the Sample, or an isolated
  fixture) and a teardown that asserts it left nothing, and it must keep each suite's own controls. That is a project, not a
  patch, and it was not attempted wholesale here: `verify:hq` was converted (the one place it pressed on Grant's real
  specialist's tool), and the rest is listed above in the order it should be done.
* Until then the release status of the old gate is **PARTIAL**, and `gate:safe` plus the manual acceptance in
  `docs/ux/closure-2026-10-03.md` is what stands in for it.

## Settled, 9 December 2026 (#414, ADR-0089)

* **The release gate is `gate:safe` plus `verify:critical`.** `gate:safe` fingerprints Grant and every other office
  before and after and fails if one moved; `verify:critical` holds the replica proofs for tenant isolation, approvals,
  jobs, delivery, tasks and provenance. A release is green when both are.
* **`npm run gate` is an end-to-end run, not a release gate.** It spends model calls and presses on live offices, so it
  runs only when the owner authorises that run, with the production flags set for it. Its PARTIAL status above no longer
  blocks anything.
* Since this file was written: every live Team HQ suite runs on the TEST office (#375 item 8), the office-key suites
  joined `gate:safe` (#468), `verify:talk` drives Team HQ with simulated audio, and #403 brought the suites' inserts with
  no office from 272 to 0 (`check:suite-offices`, baseline 0).
