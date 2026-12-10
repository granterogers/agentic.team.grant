# ADR-0095: Slack's signing secret is asked of the vault when the deployed copy is stale

- Status: accepted, 10 December 2026
- Migration: `1178_slack_signing_is_asked_of_the_vault_and_the_app_has_its_client_id.sql`
- Code: `supabase/functions/slack-events/index.ts` (`vaultSigned`), `src/slack/signature.ts` (`slackPreflight`),
  `scripts/deploy/slack-events.ts` (the recorded bot user id), `web/studio/app.js` (`slackSetupPanel`)
- Tests: `tests/functions/webhook-authentication.test.ts` (the 1178 cases), `tests/slack/signature.test.ts`
  (`slackPreflight`); replica proof `slack-vault-signing-1178` (extended tier)

## Context

Grant regenerated the Slack app's signing secret and reinstalled the app (which revokes the bot token). Two things then
stood between him and a working Slack:

1. **The Reconnect Slack form never appeared.** It was drawn only when `hq_setup` said Slack was not ready, and "ready"
   meant "a bot token and a signing secret are in the vault". The revoked token and the invalidated secret were still
   there, so Slack read as ready. The office has no way to learn of a revocation made at Slack until something calls
   Slack with the token.
2. **Saving the form would not have fixed inbound messages.** `slack-events` verified `X-Slack-Signature` against
   `SLACK_SIGNING_SECRET`, a copy of the vault value made by `npm run deploy:slack`. The form writes the vault. Sending
   would have worked again; every message Slack sent in would have been refused until somebody redeployed, while the
   page said "Slack is back".

## Decision

- **The operator always has the form.** It opens by itself when Slack is not ready or its sign-in reads broken
  (`token_expired`, `invalid_grant`, `invalid_auth`, `token_revoked`, `account_inactive`), and is one click away
  ("Replace Slack's bot token and signing secret") the rest of the time. Nobody else sees it, and the write
  (`set_slack_credentials`) is still operator-only at the gateway and in the database.
- **The endpoint asks the vault when its own copy does not match.** Shape and the five-minute window are checked first
  (`slackPreflight`), so nothing malformed or stale ever reaches a secret. Then the deployed copy is tried (no round
  trip). Only if that fails is `public.slack_signature_ok(timestamp, body, signature)` asked. It computes the HMAC in
  the database with pgcrypto, so the secret is never read out, and it compares digests so its timing reveals nothing.
  It repeats the shape and window checks, so it is safe to call on its own, and only `service_role` may execute it.
  Any failure to ask is a no.
- **`deploy:slack` can run before a new token is entered.** If `auth.test` cannot be answered (the token was revoked by
  a reinstall), the bot user id already recorded for the operator's workspace is used. The deploy still refuses when it
  has no bot user id at all.
- **`slack.client_id` is stored** (the app's public Client ID), so the install link and the `slack-oauth` callback can
  work. It is written only where no value is held.

## Consequences

- A rotation from the page takes effect for inbound messages at once. The next `deploy:slack` refreshes the deployed
  copy and the round trip disappears again.
- A forged request that passes the shape and window checks costs one database call before it is refused. That is
  bounded by the replay window and acceptable for a webhook this quiet.
- **Do not "simplify" the endpoint back to the environment copy alone,** and do not move the HMAC into the edge
  function by reading the secret out of the vault. The first reopens the silent-refusal trap above; the second puts the
  signing secret into a second runtime for no gain.
