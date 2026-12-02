# ADR-0079: The calendar duty stays off until the owner switches it on, and the word for a project's files is "documents"

**Status:** Accepted (2 December 2026, on the owner's instruction to settle the open decisions without him: "fix 1 to 7 without me")

**Date:** 2 December 2026

## Context

Two questions from the cowork rounds of 1 and 2 December waited on the owner (handover of 3 December, §9 and §10 item 1):

1. **The calendar duty.** Governance listed a standing exception "allowed since 17 September" for the calendar duty, while the
   duty's switch read Off. 0.117.x already made the page say that the exception has no effect while the switch is off, so the
   two no longer both read as true. What was left was which setting is meant.
2. **"Documents" or "stored records".** The project brief counted 46 stored rows while the page showed 25 documents. Migration
   1123 made the brief count what the page shows. The chat still says "documents".

## Decision

1. **The switch is the source of truth, and it stays Off.** The duty writes to the owner's real Google Calendar on its own. Writing
   to a person's calendar is outward-facing; the standing rule is that nothing outward happens without his say, and turning it on
   is one switch in Settings › Duties. The old exception stays recorded (it is history, and harmless while the switch is off);
   nobody deletes it on his behalf.
2. **The word is "documents".** It is the page's word (Docs & Files), the brief now counts exactly what the page shows, and
   "stored records" is the database's word, which the owner never sees anywhere else. No wording changes.

## Consequences

- No code or data changes. Both decisions describe what production already does.
- The calendar duty creates no events until the owner switches it on. When he does, the existing exception applies.

## What would reverse it

The owner switching the calendar duty on, or asking for different wording. Either supersedes this record with a new ADR.
