# ADR-0102: the platform's health is read against its free-tier limits, in Settings

- Status: accepted, 11 December 2026
- Migration: `1188_the_platforms_health_is_read_against_its_free_tier_limits.sql`
- Code: `src/ops/platform-health.ts` (uploaded beside hq-api as `./platform-health.ts`), `supabase/functions/hq-api/index.ts`
  (section `platform_health`, action `set_platform_token`), `web/studio/platform-health.js`, `web/studio/app.js`
  (`healthTab`, the wiring in `settingsSheet`), `web/studio/settings-ui.css` (`.ph-*`)
- Tests: `tests/ops/platform-health.test.ts`; replica proof `platform-health-1188` (extended tier); browser check
  `npm run verify:platform-health` (`scripts/verify/platform-health-ui.ts`, captures `.out/health-*.png`)

## Context

Grant, 11 December 2026, asked for a "Health of the application" window that shows the health and usage of the
Supabase project and the Vercel account against the free tiers, so nothing "goes topsy-turvy". That day Storage held
856 MB of its 1 GB, 839 MB of it backups, and the nightly prune (ADR-0077) had refused two nights running because the
four-week policy named more runs than its three-a-night limit. Every fact was in the database (`app.free_tier_headroom`,
`app.backup_health`, the `prune` row in `job_steps`), and no screen put them together. Settings > Usage and health
already existed and showed the database and storage totals as rows of the Cost card, with no level and no advice.

## Decision

1. **A section, not a page.** "Platform health" is a section of Settings > Usage and health, after "Is everything
   running?". Once it has answered, the Cost card stops repeating the database and storage rows.
2. **The operator's only.** The platform is the deployment's. `app.platform_health(office)` answers only the operator's
   office (`app.operator_office()` and `app.operator_refusal`, the questions every deployment-wide setter asks); any
   other office gets `operator_required` and nothing is measured. The gateway lists the section in `OPERATOR_SECTIONS`,
   and the page shows a non-operator one sentence instead of figures and does not ask.
3. **The database half needs no token**: database size, Storage per bucket, the backups (finished, interrupted with
   their bytes, the newest one's age, the last nightly job), the last prune step's outcome, connections against
   `max_connections`, the table cache hit rate, pg_cron failures in 24 hours, the age of the last successful
   `worker-heartbeat` run, and the five largest tables.
4. **The API half needs one token per provider**: `supabase.management_token` (the Management API: project status, the
   six services' health, disk use, seven days of API counts, the security and performance advisors) and
   `vercel.api_token` (`/v2/usage` for requests and builds over 30 days; `/v1/usage` is Pro-only). Each is read
   server-side through `public.platform_api_token`, which serves exactly those two names to the operator acting as their
   own office, and goes only into a fetch header. Where one is missing or refused, the group says so in a sentence and
   offers a password box; `set_platform_token` checks the shape and stores it with `app.store_secret`. `vercel.api_token`
   is classified `infra` (`supabase.%` already was), so `check:system-secrets` accepts it.
5. **One place for the limits.** `system_config` `platform.free_tier_limits` holds every limit (Supabase 500 MB database
   and 1 GB Storage, decimal like `src/ops/capacity.ts`; Vercel Hobby 100 GB transfer, 1,000,000 edge requests,
   1,000,000 function invocations, 100 GB-hours) with its source, and every threshold. The database reads it, returns it,
   and the gateway hands it to the TypeScript shaping. A plan change is a row update, not a deploy.
6. **The levels.** Orange at 70% of a limit, red at 85% (the first two of capacity.ts's lines). A refused prune is
   orange with its own sentence. An interrupted backup is orange. Any Supabase service not healthy, or a project not
   `ACTIVE_HEALTHY` (a paused free project), is red. Cache hit orange below 99%, red below 95%. Heartbeat orange after 5
   minutes, red after 15 or with none. Cron failures orange from 1, red from 5. A security ERROR from the advisors is red,
   a security WARN orange; performance notes are counted only. A figure that cannot be judged is `unknown`, never green.
   Every metric carries one sentence saying what it means and, when orange or red, one saying what to do.
7. **A cache.** API readings (numbers and sentences, never a token; the write refuses anything credential-shaped) are
   kept in `app.platform_readings` and served for `api_cache_minutes` (10). "Measure again" asks afresh, but not within a
   minute of the last reading. A failed read falls back to the last reading, marked stale.

## Consequences

- Grant sees, today, Storage red and the prune orange with the refusal's own words, and what to do about each.
- The Vercel `/v2/usage` answer is undocumented. Its fields are found by name pattern (`bandwidth_outgoing_bytes`,
  `request_hit_count` + `request_miss_count` or `edge_requests`, `function_invocation_*_count`, `*gb_hours`,
  `build_*`), and a field that is not found is shown as not known, never as zero. The first live reading may show some
  Vercel figures as "not known" until the patterns are matched to the real answer; that is a pattern change in
  `src/ops/platform-health.ts`, not a schema change.
- The Supabase token is an account-wide personal access token (Supabase does not scope them). It lives in the vault,
  is read by one function for one caller, and is never returned to a page.

## Alternatives considered

- A separate Settings tab: rejected, Usage and health already is that tab and Grant asked not to duplicate it.
- A table in `public` for the cache: it would be a product table owned by no office; `app` is not served by PostgREST.
- Limits as TypeScript constants: they would need a deploy to change and the SQL could not read them.
