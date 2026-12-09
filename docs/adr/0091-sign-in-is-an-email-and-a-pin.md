# ADR-0091: sign-in is an email and a PIN the person chose; passwords and Google stay switched off (#466, #467)

- Status: accepted, 9 December 2026, under mission `BACKLOG-CLOSE-2026-12-09`. It records the owner's decision of
  15 October 2026, which no ADR had written down.
- Code: `src/auth/pin.ts`, migration `1073_a_sign_in_is_a_pin_the_person_chose.sql`, `pin_sign_in` in
  `supabase/functions/signin/index.ts`, `scripts/ops/set-pin.ts`; tests `tests/auth/pin.test.ts`

## Decision

1. **Sign-in is an email address plus a PIN the person chose.** Five wrong PINs lock the login for fifteen minutes. A PIN
   is set with `scripts/ops/set-pin.ts`.
2. **Password sign-in (#466) is in the code and switched off.** It lives in `src/auth/password.ts` and the `password_*`
   actions, tested by `tests/auth/password.test.ts`. The signin function answers those actions only when the deployment
   sets `PASSWORD_SIGN_IN` to 1 or true, and `scripts/deploy/signin.ts` deploys it as `0`. No username was built. The
   branch `feat/signin-password-on-2026-10-15` would switch it on; it is superseded and stays unmerged.
3. **Google sign-in (#467) is in the code and switched off.** It lives in `src/auth/google-policy.ts` and
   `src/auth/google-flow.ts`, with tests and `npm run verify:google-signin` (provider mocked). It is gated by
   `GOOGLE_SIGN_IN`. For a one-person office it would add a second, identity-linking way in and a console step for little
   gain, so it stays parked.

## Turning Google sign-in on later (owner steps, in order)

1. In Google Cloud Console → APIs & Services → Credentials, open (or create) the OAuth client for Team HQ and add the
   authorised redirect URI `https://<project-ref>.supabase.co/auth/v1/callback`.
2. Put the client id and secret into the Supabase Vault through the project's secret mechanism (never in chat or a file).
3. In Supabase → Authentication → Providers, enable Google with that client.
4. Set `GOOGLE_SIGN_IN=1` on the signin function in `scripts/deploy/signin.ts`, deploy it, and run
   `npm run verify:google-signin`.
5. If the consent screen is published to people outside the test-user list, publish the privacy policy first (draft on
   branch `docs/privacy-policy-draft-2026-10-15`).

## Reopen if

A second person needs to sign in and a PIN set by the operator is not acceptable to them.
