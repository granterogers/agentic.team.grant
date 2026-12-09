# ADR-0092: Hermes is parked until there is a host to run it (#461)

- Status: accepted, 9 December 2026, under mission `BACKLOG-CLOSE-2026-12-09`
- Work kept at: branch `feature/hermes-agent-integration` and tag `archive/feature/hermes-agent-integration` (`39c45fdf`),
  documents in `docs/hermes/` on that branch (start with `ARCHITECTURE-HANDOFF.md` and `RELEASE-READINESS.md` §13)

## Context

Grant asked on 11 October 2026 for Nous Research's Hermes Agent as a manually selectable alternative engine: zero
added cost, with the office's tasks, approvals and delivery staying authoritative. The branch completed the architecture
and milestones up to M8. It was proven on replicas and a scripted host, and nothing was deployed.

Today the branch is 19 commits ahead of and 841 behind `main`, across 151 files and about 21,000 lines. Its nine
migrations (1070 to 1078) collide with numbers `main` has since applied to production, and its ADR-0072 collides with
`main`'s ADR-0072. It touches six edge functions and adds an `engine` function.

## Decision

**Do not merge it now.** Merging would take most of a day of renumbering and reconciliation, and the result could not be
switched on. Hermes runs on a separate host, and none exists. Code that cannot run is a cost on every later change
without any benefit.

The questions the branch left for Grant, answered under this mission's authority:

- **G1, where the host runs:** on a machine Grant already owns. It is the only verified £0 option that needs no new
  account. Until he names one, nothing moves.
- **G2, project content to free model providers:** no, not until a host exists and the model (V5) is chosen, because the
  provider is part of that choice.
- **G3, daily run ceiling:** 20 per office, the branch's default.

## What has to happen before it is picked up again, in order

1. Grant provides an always-on host he owns (G1).
2. Grant creates an OpenRouter key with a zero spending limit in the OpenRouter console and stores it through the vault
   (V6). This is never pasted into chat.
3. M0's validation spike proves a free model with at least 64K context and dependable tool calling (V5), and that Hermes's
   MCP client works with the office's MCP server (V4).
4. Rebase onto `main`: renumber migrations from the next free number, renumber its ADR, then follow the merge order in
   `docs/hermes/BRANCH-RECONCILIATION.md`.

## Reopen if

Grant names a host. That alone is the trigger, and steps 2 to 4 follow from it.
