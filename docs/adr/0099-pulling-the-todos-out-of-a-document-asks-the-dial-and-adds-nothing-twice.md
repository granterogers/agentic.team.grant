# ADR-0099: Pulling the to-dos out of a document asks the dial, and adds nothing twice

- Status: Accepted
- Date: 10 December 2026
- Migration: 1184
- Related: ADR-0090 (who holds `task.extract`), ADR-0082 (one approval function)

## Context

`task.extract` (job kind `office.extract_tasks`, `src/handlers/extract-tasks.ts`) reads a document on a dashboard project
and writes the things in it that need doing as to-dos. `docs/testing/capability-levels.md` rated it L2: granted to 0
agents, and never used for real. ADR-0090 (migration 1163) had already granted it to every permanent specialist, so the
grant was not what was missing.

A replica run from a real Telegram turn (`scripts/isolated/task-extract.ts`) found that a sentence did reach the handler.
It also found these faults in what the handler did once it got there:

1. **It never asked the dial.** A project set to "Watch only" still got to-dos written into it. Every other handler that
   writes (`artifact.ts`, `web-research.ts`) asks `mayAct`, and so `app.authorize_effect`, first.
2. **Asking twice wrote every to-do twice.** `app.task_add` dedupes per job and title only. A comment said it refused a
   duplicate title, but it does not.
3. **The reply was not what was stored.** It said "Two of these I could not add" whatever the count. `facts.tasks` held
   the model's proposals, not the stored rows, and the reply showed no dates.
4. **The office's own "Extract tasks" action on a document was not recognised.** Its sentence ("Read X and pull out the
   things that need doing, as tasks on this project") matched no shape, and the document id it carries was ignored.
5. **"This document" was searched for as a title called "document".** A trailing "and add them to the project" was read
   as part of the title.
6. **A loose title match read the wrong documents.** "Status note" also read "Supplier call notes". "Rival minutes"
   read this office's "Kickoff minutes", sharing only the word "minutes".
7. **`npm run levels` could not count a real use.** The `delivered_by` text lacked the words "job kind", which
   `scripts/levels.ts` reads.

## Decision

- **The handler asks the dial before it reads anything** (`mayAct`, tool `task.extract`, audience `office`). It does so
  before it reads a document, calls the model or writes. Anything but `proceed` records the refusal (`app.cannot`,
  `needs_permission`) and says, in a sentence, that nothing was added and why. A plan step was already governed in
  `perform.ts`; this covers the sentence and the asset action, which were not. **Do not remove it** on the grounds that
  `task.extract` is internal work: at "Watch only", internal work does not write.
- **A to-do already on the project is not added again.** It counts as already there when the project holds an open or
  done to-do with the same title (trimmed, case-insensitive) from a different job. The reply names it as already there.
  Rows of this same job are excluded, so a retried job still reports what it added.
- **What is said is built from the stored rows.** The reply comes from what `app.task_add` returned (ids, titles,
  dates), with dates written in words (`dayInWords`). The record-claims check (`src/agents/record-claims.ts`) holds on
  every branch. `facts.tasks` holds the stored rows, and `acted` is their count.
- **Which document is read.** The order is:
  1. the asset action's `document_id`, read within this office and this project only;
  2. "this document" / "it", meaning the newest document on the project;
  3. a named title, where a title that contains the name wins.

  Otherwise every distinctive word of the name (any word outside a generic list: notes, minutes, doc, file, brief, ...)
  must appear in the title. Only a name made entirely of generic words falls back to the closest title (`pickSources`).
  A name that matches nothing reads nothing and says so.
- **Migration 1184** rewrites `tool_permissions.delivered_by` for `task.extract` so that `levels` can count real uses,
  adds "not added again" to its description, and re-applies ADR-0090's grant idempotently. **ADR-0090's grant is kept as
  it is:** permanent specialists in active person offices hold `task.extract`, and nothing is widened.

## How it is proven

- `tests/handlers/extract-tasks-writes.test.ts` (fake database and fake model): three items give three `task_add` calls
  carrying the job, the project and the dates. None gives none. Repeats are skipped. Refuse and ask read nothing, call
  no model and write nothing. The reply branches pass the record-claims check, which has a live control.
- `tests/agents/extract.test.ts`: the asset sentence, "this document", the "and add them" trim, and the false positives.
- `scripts/isolated/task-extract.ts` (gate proof `task-extract`, 27 assertions), driven from a real Telegram turn on a
  replica. It checks: 3 items give exactly 3 to-dos with their dates; none gives none and says so; running twice adds
  nothing; undo removes the batch; another office's document cannot be read, by name or by a forged id; "Watch only"
  writes nothing.
- `scripts/live/extract-tasks-test-office.ts` does one real extraction on the TEST office through the deployed worker,
  then removes it.

## Consequences

The same title on the same project is now one to-do, even when two documents both list it. That is the intended
reading: the list is the project's, not the document's. A person who wants it twice adds it by hand.
