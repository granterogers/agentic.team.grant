# ADR-0098: what archiving a project means to each list, and how an upload ends

- Status: accepted, 10 December 2026 (capability coverage: the Projects and Documents gaps)
- Migration: `1183_an_archived_project_is_put_away_everywhere_and_its_return_is_recorded.sql`
- Proofs: `scripts/isolated/heavy-project-archive.ts`, `scripts/isolated/bulk-operations.ts`,
  `scripts/isolated/file-edges.ts` (extended tier); `tests/gateway/document-upload-edges.test.ts`,
  `tests/files/policy.test.ts`

## Context

The coverage matrix said two things were not proven: what happens to a project holding many documents when it is
archived, and what happens to an empty, malformed, very large or oddly named file. Proving them meant writing down what
archiving is supposed to mean for every list that reads a project, because no single document said so. ADR-0022 says
archive is how a project ends and that nothing is lost; 1131 says an archived project's questions are not waiting on the
person; 0280 says its to-dos are not the team's work. Nothing said what My Tasks, Activity or search should do.

## Decision

Archiving a project changes the project row and nothing else (no document, link or to-do row is touched, whatever the
project holds, so it costs the same for one document or two hundred and fifty). What each reader then does:

| Reader | An archived project |
|---|---|
| Project list (`hq_projects`) | left out; offered among the archived (`recoverable_projects`) |
| Docs screen (`hq_project_documents`) | every document still listed and openable |
| Search (`studio_search`, `project_search`) | still finds what it holds: the corpus is kept (ADR-0013) |
| Activity | records "Archived the project", and since 1183 "Brought back the project" |
| Waiting on you (`needs_me`, 1131) | its questions left out |
| Team's list (`hq_portfolio_tasks`, 0280) | its to-dos left out |
| My Tasks (`my_tasks`, `my_tasks_counts`) | his own to-dos on it left out: from the list since 1158 (F67), and from the counts since 1183, by the same `app.project_live` question, so a count never names a to-do the list does not show |
| Adding a to-do (`hq_task_add`) | refused with a sentence |

Every "left out" is a filter that only excludes, and unarchiving brings it all straight back. A to-do or question with
no project is always kept. Automations the archive switched off stay off after unarchiving, and the answer names them.

An upload ends in exactly one of two states: the object is stored AND its row is written, or neither. The gateway writes
the object first and the row second, so when the row fails or is refused it now removes the object, and says whether it
could. The name a person gives a file is a title, not a path: it is kept as written, minus the characters that cannot be
stored or that disguise a name (control characters, direction overrides), cut at 200 whole characters, and never used to
build the stored path beyond a scrubbed extension.

## Why My Tasks follows the other lists

1131's reasoning applies word for word: archiving is the person saying a project is not current, and a to-do on it that
keeps counting against him in Today and Overdue is noise in the one list that is meant to be his. Keeping it there while
the team's list, the waiting list and the project list all put it away was an inconsistency nobody chose. 1158 (F67)
made that call for the list and four other readers; the counts were not among them, so after 1158 an archived project's
to-dos were gone from My Tasks while Today, Overdue and All still counted them. 1183 gives the counts the same question.

1183 patches each of its three functions in place (read live with `pg_get_functiondef`, one exact text found the
expected number of times, spliced, re-created), never from a copy, so the patches 1157 and 1158 made to the same readers
are kept.

## What would reverse this

- Making archive cascade a state change into documents or to-dos ("archive the documents too"). It would make archive
  cost grow with the project and make unarchive lossy. Archive touches the project row only.
- Removing the archived-project filter from `my_tasks` or `my_tasks_counts` because a to-do "disappeared", or giving one
  of them a rule the other lacks. Unarchive the project instead.
- Replacing any of these functions whole from an older copy: it silently drops every in-place patch made since.
- Building the stored path from the file name again, or slicing the title by UTF-16 units: a long name could then be cut
  through the middle of an emoji, and a NUL in a name reached the row only after the bytes were already in storage.
