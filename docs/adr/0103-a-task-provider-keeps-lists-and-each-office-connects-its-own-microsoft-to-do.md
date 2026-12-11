# ADR-0103: a task provider keeps lists, and each office connects its own Microsoft To Do

- Status: accepted, 11 December 2026
- Builds on: 0513/0518/0519 (the Vikunja seam and the `tasks.sync` duty), 0640 (`task.board.write` standing,
  `task.board.delete` level 3), ADR-0098 (what archiving a project means to each list), 1186 (an office's own credential
  in the vault)
- Migrations: `1190_a_task_provider_keeps_lists_and_every_project_has_its_own.sql`,
  `1191_an_office_connects_its_own_microsoft_to_do.sql`
- Code: `src/tasks/provider.ts` (`ListedTaskProvider`, `RemoteList`, `keepsLists`), `src/tasks/lists.ts` (`syncLists`,
  `listFor`), `src/tasks/sync.ts`, `src/tasks/microsoft.ts` (`MicrosoftToDoProvider`, `importanceOut/In`,
  `dueOutMs/dueInMs`), `src/tasks/vikunja.ts` (Vikunja projects as lists), `src/tasks/mark.ts`,
  `src/handlers/tasks-sync.ts`, `supabase/functions/microsoft-oauth/index.ts`, `supabase/functions/hq-api/index.ts`
  (sections `microsoft_todo`, `task_lists`; actions `microsoft_app_set`, `microsoft_todo_connect`,
  `microsoft_todo_disconnect`, `tasks_sync_now`), `web/studio/app.js` (Settings card, `needTaskLists`),
  `web/studio/bc/shell.js` (`listShelf`, `linkedLists`)
- Tests: `tests/tasks/microsoft-provider.test.ts` over `tests/tasks/fake-graph.ts`; replica proof `mstodo-lists`
  (`scripts/isolated/mstodo-lists.ts`, 36 checks, extended tier); `scripts/verify/mstodo-ui.ts`
- Setup: `docs/ops/microsoft-todo-setup.md`

## Context

Grant, 11 December 2026: *"the various categories in To Do are imported, so that you can see them all at a glance in
the agentic team, and also each project in the agentic team should have its own category in the Microsoft To Do as
well. The same thing should be true for the Vikunja plugin."* His categories are a provider's lists (To Do's
`todoTaskList`, Vikunja's project). The seam knew one place per provider: everything went into one Vikunja project.

## Decision

1. **Lists are part of the seam.** A provider that keeps lists implements `listLists`, `ensureList` and `renameList`;
   `syncLists` runs before every task round and a list outage is the round's outage. Vikunja and To Do both do so; the
   engine and the database decide, the adapters only translate.
2. **Every live dashboard project has a list of its own** (`public.task_list_links`). Its name is the project's; a
   second project with the same name carries its slug: "Kitchen (kitchen-2)". A list already named after a project is
   adopted rather than duplicated, so a crash between making a list and recording it never makes a second one. A
   renamed project renames its list.
3. **An archived project's list is left exactly where it is**, and its tasks stop travelling. No list is ever deleted by
   Team HQ; a list that vanished there gets `gone_at` and its project is freed for a new list.
4. **Supabase holds which list a task belongs to.** A task with a project is in the project's list; one with neither a
   project nor an imported list is in the provider's default list; one in an imported list with no project carries
   `tasks.list_link_id`. A move made at the provider is taken only when nothing changed here since the last sync
   (canonical wins, as in 0513).
5. **Each office consents for itself.** The Microsoft app (client id and secret) is registered once by the operator from
   Settings and kept in the vault as `microsoft.client_id` / `microsoft.client_secret` (human_integration). Each office's
   refresh token is its own vault secret, `microsoft.todo.<office>.refresh_token` (office_integration), read only by
   `app.microsoft_todo_credentials(job)` for the claimed `tasks.sync` job's own office. Sign-in uses PKCE and a single-use
   state; the callback (`microsoft-oauth`) consumes the state before it exchanges the code. A rotated refresh token is
   stored before the round continues.
6. **Mapping.** To Do has three importances and the office four priority steps, so a pulled value is a band
   (`priority_within`): high 1 to 20, normal 21 to 50, low above 50. A canonical priority already inside the band is
   kept. A due date goes out as noon UTC so it lands on the same calendar day in every time zone. The body is plain
   text; "Flagged email" is not imported (Graph refuses writes to it).
7. **Graph etiquette.** 429 and 503 wait for `Retry-After` (bounded) and then report the provider down; a 401 refreshes
   once; `@odata.nextLink` is followed only on `graph.microsoft.com`.
8. **Disconnect** removes the vault secret and the list links, keeps every task here, and deletes nothing there.

## Consequences

- An office that never connects is untouched. Another office's credentials are never read (proved by sabotage).
- A work tenant may need an administrator's consent once; the setup document says how.
- Task deletes at the provider still ask, one at a time (`task.board.delete`, level 3).
- Unproven until deployed: a real Graph tenant, real consent screens and real throttling; the fake follows the
  documented behaviour.
