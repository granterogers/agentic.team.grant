# Current mission

**No autonomous mission is active.** Work is directed by Grant in the current conversation, and those instructions rank
above anything in `docs/agent/` (see the precedence list in `CLAUDE.md`).

The machine state is `docs/agent/EXECUTION-STATE.json`. Its mission status is `complete`, so the stop gate allows every
session to end normally and the supervisor has nothing to resume. If this page and the JSON disagree, the JSON is what
the gate and the supervisor read, and this page must be corrected to match it.

## The last mission

| Field | Value |
|---|---|
| Mission ID | `P0-CONTINUITY-2026-10-14` |
| Title | Autonomous development continuity repair |
| Ran | 14 October 2026, on `claude/continuity-repair-2026-10-14` |
| Outcome | complete: R1 to R9 done; pull request #475 merged into `main` on 16 October 2026 |
| Record | `docs/agent/history/MISSION-P0-CONTINUITY-2026-10-14.md` |
| Closed | 3 December 2026, when its record was found still marked active long after it had ended |

What it left behind is still in use: the concise `CLAUDE.md`, the stop gate (`scripts/agent/stop-gate.mjs`), the
ledger (`scripts/agent/lib/state.mjs`), the supervisor and the runbook (`docs/agent/CONTINUITY.md`).

## Starting a new mission

Only Grant authorises one, in writing. To record it:

1. Move this page's "last mission" details into its history record if anything changed.
2. Write the new mission here: identity, branch, deadline, scope, authorised and prohibited actions, requirements, stop
   conditions. `docs/agent/history/MISSION-P0-CONTINUITY-2026-10-14.md` is a complete example of the shape.
3. Replace the `mission` object in `docs/agent/EXECUTION-STATE.json` with the new one, status `active`, and reset
   `stopGate` and `sessions`.
4. Follow `docs/agent/CONTINUITY.md` to start, watch and stop the run.
