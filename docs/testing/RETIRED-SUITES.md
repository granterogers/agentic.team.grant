# Retired verification suites

A suite that nothing runs is not a suite: it goes red and nobody knows (#368, #377). When one has been red for months,
is in no gate, and tests a surface that is no longer the product or is superseded by a gated proof, it is retired here
rather than left to mislead. Retiring is not weakening a control: none of these was a control anything relied on.

To restore one: `git show 2ccfe9fad:<path> > <path>` and add its `package.json` script back.

## 4 December 2026 (0.156.0)

| Script | Was | Why retired |
|---|---|---|
| `scripts/verify/chat.ts` | `verify:chat` | Drove `/classic` (unlinked since ADR-0051). 31/57 on main since 29 September, phone leg timing out intermittently (#377). |
| `scripts/verify/modules.ts` | `verify:modules` | Drove `/classic`. 14/16 since 24 September (#368). |
| `scripts/verify/offline.ts` | `verify:offline` | Drove `/classic`. 22/23 since 24 September (#368). |
| `scripts/verify/inverse.ts` | `verify:inverse` | Drove `/classic`. 24/26 since 24 September (#368). |
| `scripts/verify/chat-local.ts` | `verify:chat-dock` | Its own mock office no longer draws the board. Superseded by the gated `chat-dock-browser` proof (`scripts/isolated/chat-dock-browser.ts`, extended tier, 33 assertions against the replica). |

Kept: `scripts/verify/load-reliability.ts` is a diagnostic tool (it reports what happened per cold load), not a pass/fail
suite.
