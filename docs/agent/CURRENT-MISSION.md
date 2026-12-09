# Current mission

**Mission `BACKLOG-CLOSE-2026-12-09` is complete (9 December 2026, 17:10 UTC).** The original 33 Issues closed at
15:00 UTC. Grant then asked *"why did yo stop?"*: the eight follow-ups opened during the run (#511 to #518) joined the
scope under the same authorisation, and all eight closed by 17:10 UTC (0.217.0 to 0.224.0). One follow-up, #519
(calendar.write and an MCP tools/call client as plan steps), was split from #515 and waits on Google being reconnected;
it is outside this mission. No autonomous mission is active now; work is directed by Grant in conversation. What waits
on Grant is in `docs/HANDOFF.md`. Its machine state is `docs/agent/EXECUTION-STATE.json`. If this page and the
JSON disagree, the JSON is what the stop gate reads, and this page is corrected to match it.

| Field | Value |
|---|---|
| Mission ID | `BACKLOG-CLOSE-2026-12-09` |
| Title | Close the whole open backlog (33 GitHub Issues) |
| Owner | Grant |
| Authorised | 9 December 2026, in conversation (words below) |
| Started | 2026-12-09T12:45:00Z |
| Deadline | 2026-12-09T22:45:00Z (ten hours) |
| Branch | `claude/sleepy-mendel-tiodo0`, pushed to `main` as each piece is ready |

## The authorisation, verbatim

> *"close the entire back log , don't ask questions or stop. I approve all pool requests all merge requests all migrate
> requests. Just do everything. You can anything that requires my input on create a recommendation and I approve that
> recommendation directly or autonomously for the next 10 hours if you can."*

Earlier the same day: *"I author all PR, all merging, all pushing, etc etc.. got it?"*

## Scope

Every Issue open on 9 December 2026 at 12:43 UTC: #41 #172 #213 #280 #285 #286 #287 #288 #292 #300 #353 #372 #380 #387
#397 #403 #406 #410 #412 #413 #414 #415 #416 #425 #427 #430 #461 #466 #467 #468 #471 #476 #510.

Each one is closed in one of three ways, and the closing comment says which:

1. **Done:** implemented, tested, verified, released and recorded.
2. **Decided:** where the Issue needs Grant's decision, a recommendation is written (in the Issue and, where it changes
   behaviour, in an ADR). Under this authorisation the recommendation counts as approved, and it is then carried out.
3. **Waiting on a physical act only Grant can do** (for example pressing "Allow in Google", or rotating a token in
   Slack's own console): everything up to that act is done. The Issue is closed with the one remaining step written as
   exact instructions, and the step is listed in `docs/HANDOFF.md` under "Waiting on Grant".

## Authorised actions

- Commit, push to `claude/sleepy-mendel-tiodo0` and to `main`; open and merge pull requests.
- Apply committed migrations (`npm run migrate:one`, one at a time) with the production write flags on that command.
- Deploy the page, hq-api, worker, voice, telegram, slack and mcp functions with the production flags on that command.
- Read production (`ALLOW_PRODUCTION_CHECKS=1`) to verify work.
- Write and run live checks on the TEST office or the QA person's office.
- Remove test debris the work itself, or earlier QA, left in production.
- Comment on and close Issues; open follow-up Issues only where a closing comment would otherwise hide real work.

## Still prohibited

- Anything platform safety forbids. Printing or committing a secret value. Asking Grant to paste a secret.
- Weakening a control to make a check pass, or bypassing the production gate or provenance.
- A new paid dependency. Where an Issue's best answer costs money, the recommendation names the cost and a free
  alternative, and the free path is what gets built.
- Re-enabling GitHub Actions schedules or push triggers.
- Deleting Grant's real projects or real data. Test debris only.
- Starting a billable background process (a routine, a scheduled trigger, a supervisor `--launch`).

## Stop conditions

The deadline passes; every requirement is done or blocked only on Grant's physical act; Grant says stop; or a crash loop
or budget limit in `docs/agent/CONTINUITY.md` is reached.

## The last mission

`P0-CONTINUITY-2026-10-14` (complete). Its record is `docs/agent/history/MISSION-P0-CONTINUITY-2026-10-14.md`.
