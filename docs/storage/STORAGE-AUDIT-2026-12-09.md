# Storage audit, 9 December 2026 (#468)

Read-only, against production, under `ALLOW_PRODUCTION_CHECKS=1`, from `app.free_tier_headroom()`, `public.capacity_samples` (one row a
scope a day since 10 October) and `storage.objects`. The free-tier limits are taken as decimal: 500 MB database, 1,000 MB storage.

## Where it stands

| Scope | Now | Limit | Used |
|---|---|---|---|
| Database | 307 MiB (321.6 MB) | 500 MB | 61.3 % |
| Storage | 756 MiB (792.6 MB, 5,500 objects) | 1,000 MB | 79 % |

### Database: largest tables (with indexes)

| Table | Size | Note |
|---|---|---|
| `job_state_transitions` | 84 MB (43 MB of it indexes) | Append-only by design: triggers reject delete, update and truncate. About 3,000 rows a day. Not pruned (see below). |
| `jobs` | 34 MB | Was 103 MB on 10 October; the fixture purges brought it down. |
| `storage.objects` | 22 MB | The storage catalogue itself. |
| `document_chunks` | 21 MB | |
| `events` | 20 MB | The archive sweep (`docs/release/ARCHIVE-SIZE-DESIGN-2026-10-14.md`) bounds it. |
| `outputs` | 16 MB | |
| `job_traces` | 12 MB | |
| `job_steps` | 9.8 MB | |
| `inbound_commands` | 8.7 MB | |
| `documents` | 8.6 MB | 198 documents. None over 5.5 MiB; the largest is 940,582 bytes (#471). |

### Storage: by bucket

| Bucket | Size | Objects |
|---|---|---|
| `backups` | 730 MB | 5,223 |
| `build` | 14 MB | |
| `avatars` | 9.6 MB | |
| `files` | 2.0 MB | |

## Growth

Database, from `capacity_samples`: 361 MiB on 10 October, 237 MiB on 1 November (after the purges), 291 MiB on 1 December, and 306 MiB on
9 December. That is about 2 MiB a day lately. At that rate, the 500 MB line is about 85 days away.

Storage swings with the backup prune: 540 MiB on 10 October, 1,117 MiB on 10 November (no prune ran while the nightly backup was stuck), 656
MiB on 20 November (after the attended prune of 18 November), then 769 to 832 MiB in December.

The backups are the cause, and the reason is arithmetic. The policy kept 7 daily plus 8 weekly runs, so at most 15 runs. Each run is now about
54 MB (39 MB on 25 October, 46 MB on 18 November, 54 MB on 8 December): about 0.33 MB a day per run. Fifteen runs of that is about 5 MB a
day, so storage would have reached 1,000 MB around mid-January 2027. In each run, `job_state_transitions` is about 22 MB of the 54 MB (six
parts of about 3.7 MB). `document_chunks` (5.4 MB), `documents` (4.0 MB), `jobs` (6.3 MB) and `outputs` (2.6 MB) are most of the rest.

## What was done

**Weekly backups kept: 8 → 4** (`DEFAULT_POLICY.keepWeeks` in `src/backup/retention.ts`; amendment recorded in
`docs/ops/backup-retention-policy.md`). The kept set is at most 11 runs, about 600 MB. That gives roughly 100 days of headroom at the current
growth. The nightly prune (`backup.auto_prune` is on) takes the four oldest weekly runs on its first pass after the worker carrying it is
deployed. Approved in advance by Grant, 9 December 2026.

## What was considered and not done

* **Pruning `job_state_transitions`.** It is the fastest-growing table and the largest part of every backup. It is also append-only on
  purpose (`job_transitions_reject_delete`, `_update`, `_truncate`): the audit trail of every job. Deleting from it means switching a control
  off, which the standing rules forbid in order to make a number smaller. If it must shrink, that is an owner decision with its own ADR. The
  likely shape is a monthly archive of terminal jobs' transitions to the off-project copy, then a delete under an attended flag.
* **Moving files to Cloudflare R2 or Backblaze B2.** The files themselves are 2 MB. R2's free tier needs a payment method on file. The
  recommendation in `PROVIDER-COMPARISON-2026-10-14.md` is changed to: stay on Supabase Storage, with Google Drive as the off-project copy
  (#510).
* **Supabase Pro.** About $25 a month. Not needed: both scopes have months of room.

## When to look again

* `app.capacity_watch` pages when a scope crosses its warning level. Storage is at level 1 today and should drop to level 0 once the prune
  runs.
* After the Drive copy of #510 is live, the long tail of backups lives off-project. Supabase could then keep fewer daily runs if storage
  climbs again.
* If the database passes about 400 MB, look at `job_state_transitions` indexes first (43 MB of indexes on an 84 MB table).

## How to measure this again

```bash
ALLOW_PRODUCTION_CHECKS=1 npm run -s q -- "select e.key, left(e.value::text, 58) v from jsonb_each(app.free_tier_headroom()) e"
```

```bash
ALLOW_PRODUCTION_CHECKS=1 npm run -s q -- "select scope, sampled_on, (bytes/1048576)::int mb from public.capacity_samples where scope in ('database','storage') order by scope, sampled_on"
```
