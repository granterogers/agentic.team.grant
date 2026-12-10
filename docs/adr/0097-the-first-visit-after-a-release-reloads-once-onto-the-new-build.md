# ADR-0097: The first visit after a release reloads once onto the new build

- Status: Accepted
- Date: 10 December 2026
- Release: 0.232.0
- Issue: #521

## Context

`web/studio/sw.js` (0.26.0) serves the page's static files cache-first, from a cache named after the build that registered
it. That spares a returning visit about 100 downloads.

On the first visit after a release, though, the previous build's worker still controls the page. So `app.js` and every module
come from the previous build's cache, even though `config.js` (never cached) already names the new build. The new worker then
takes over, and only the next load is current.

On 10 December 2026, Grant opened Settings straight after 0.229.0 and saw 0.228.0's Slack form. The Add to Slack button
looked "not deployed".

## Decision

- Registration moves from an inline script to `web/studio/sw-register.js`, a classic script loaded after `config.js` and
  before the modules. `sw.js` never caches it.
- It registers `sw.js?v=<build>`, as before.
- If the controlling worker's `v=` differs from `window.HQ_VERSION`, it waits for `controllerchange` (or finds the new worker
  already in control) and reloads once.
- The reload is guarded per build in `sessionStorage`, so a worker that never takes over cannot loop. It gives up after 15
  seconds.

The offline cache keeps its benefit. Every visit after the first of a release is unchanged.

## Consequences

- The first visit after a release may flash the previous build for about a second before reloading. A page that never had a
  worker, or already runs the current build, never reloads.
- `npm run verify:sw` runs two builds in real Chromium against the real `sw.js` and `sw-register.js`, with a control that must
  reproduce the defect with the old registration.
- Do not move the registration back inline, and do not let `sw.js` cache `sw-register.js`. Either would bring the defect back
  for one release at a time.
