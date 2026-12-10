# ADR-0096: The office owner reconnects Slack through Slack's consent screen

- Status: Accepted
- Date: 10 December 2026
- Release: 0.229.0, migration `1179_the_owner_reconnects_slack_with_one_click`
- Related: ADR-0065 (a person installs Slack into their own workspace), ADR-0095 (the signing secret is asked of the vault),
  #520, #213, #410

## Context

After the reinstall at Slack on 10 December, Grant pasted a valid bot token and signing secret into the Reconnect Slack
form three times. Each time the office answered "no bot token among those - neither of them". The database strips
whitespace and sorts the two values by shape, and hq-api passes them through unchanged. So the values that arrived were
not the values he had pasted. The two boxes were `type="password"`, and his password manager (Keeper) filled them when
the button was pressed. The form then cleared both boxes on any failure, so every retry began from boxes the manager
filled again.

Pasting a bot token is the fragile step in any case. Slack's OAuth flow hands a new bot token straight to a server, and
this deployment already runs that flow for other offices' installs (`slack-oauth`, ADR-0065, migration 0891).

## Decision

1. **Add to Slack for the operator's office.**
   - `app.slack_reconnect_begin(office, by)` mints the same single-use, ten-minute, hashed state that 0891 mints, in the
     same table and under the same five-an-hour limit.
   - It serves only the operator office's own person, and only once `slack.client_id` is held.
   - hq-api's `slack_reconnect_begin` composes the same authorise link as `slack_link_begin`.
2. **One callback, two halves.** `public.slack_link_redeem` is now a dispatcher:
   - A state minted for the operator's office goes to `app.slack_reconnect_redeem`. That half accepts only the workspace
     (`team_id`) and app the deployment is registered with. It stores the token as `slack.bot_token`, re-enables the
     credentials row and marks the bot token ok.
   - Every other state goes to 0891's `app.slack_install_redeem`, unchanged.
   - A reconnect therefore never moves the deployment's Slack to another workspace, and one workspace still belongs to
     one office.
3. **The signing secret has a box of its own.** Slack never sends it through OAuth.
   - It is set through `app.hq_set_slack_signing_secret`. The value is cleaned of invisible characters and refused with
     its own reason: `empty`, `token_given`, `wrong_length` or `not_hex`.
   - Through ADR-0095, slack-events honours a rotation at once.
4. **Boxes no password manager takes for a password.**
   - Each box is a TEXT input masked by CSS (`-webkit-text-security`), unmasked with a Show button.
   - Each has no name, `autocomplete="off"`, and every manager's ignore attribute (`data-1p-ignore`, `data-lpignore`,
     `data-bwignore`, `data-form-type="other"`, `data-keeper-ignore`).
   - Values are read at the press, cleaned, and sorted by shape whichever box they are in.
   - A refusal names what each box held by **kind and length only**, never a character.
   - The boxes are cleared only once the values are stored.
5. **Slack is asked before a pasted token is stored.**
   - hq-api calls `auth.test` first and refuses `invalid_auth`, `token_revoked`, `account_inactive` and `not_authed`,
     each with its own sentence.
   - It logs the error code only, never the token. `slack-oauth` logs Slack's refusal code and the office's refusal code
     the same way.

## Consequences

- Reconnecting Slack takes one press and one Allow, with nothing copied. The signing secret is entered once, only when it
  was regenerated.
- The operator's state can only reconnect the app it was registered with. Pointing the deployment at a different
  workspace is still a deliberate change to `slack_app_credentials`, not something a consent screen can do.
- `-webkit-text-security` is not honoured by every browser. In one that ignores it, the box shows its value. The value
  is still not saved, logged or sent anywhere other than the office.
- Proof: `scripts/isolated/slack-reconnect-1179.ts` (28 assertions, extended gate).

## Addendum, 10 December 2026: the Messaging row is judged by the credential messages ride on (0.231.0, migration 1180)

The reconnect worked: the token was stored at 19:07:04 UTC, and the bot answered a test DM within seconds. But the Slack row
in Settings > Messaging still read "Needs attention - the sign-in has expired".

That row took the worst of Slack's `connection_health` rows. The 12-hour configuration token is dead (since 18 September)
and is used only by scripts that edit the app's settings. 0590 had already marked it `purpose = 'maintains'` and taught the
capability index to prefer an acting credential. The Messaging row asks the same question, "are messages carried?", so 1180
gives the channels block of `app.hq_studio_settings` the same ordering:

- An acting credential comes first, then the worst state.
- A dead bot token still shows red.
- A service whose only credential maintains still shows its worst row. This is an ORDER BY, not a WHERE.
- The health list (`app.hq_connections`) still lists every credential, the dead configuration token included (#363).

**And the configuration token is retired (0.232.0, migration 1181).** On Grant's "Do all of it", the `slack-rotation` duty
is switched off, and the configuration token's health row reads `parked` ("retired: only scripts that edit the app settings
used it"). That duty renewed the 12-hour app-administration pair, and its refresh token had died on 18 September. Nothing is
deleted. To revive it, generate a new pair in the Slack console, store it in the vault and re-enable the duty.

Do not change this back to worst-state-wins for channels. That is how a working Slack read as broken. Proof:
`scripts/isolated/channel-acting-credential-1180.ts` (6 assertions; red with the splice undone).

## Addendum, 10 December 2026: a failure that later deliveries got past is not "Struggling" (0.233.0, migration 1182)

Grant's composed request in Slack (#287) was answered in a minute, and Settings > Messaging still said "Struggling -
Connected, but the provider is refusing messages". `app.conversation_channels` read any failed delivery in the last 24
hours as the provider refusing now; Slack's one failure was `invalid_auth` at 17:30 UTC, before the reconnect. The state
now reads degraded only on failures that no later delivery on the same channel got past (`unrecovered`). The day's
failure count and last error are still reported, so "1 could not be delivered today" stays true and visible.

Do not go back to "any failure in 24 hours". A channel whose latest delivery failed still reads degraded. Proof:
`scripts/isolated/recovered-channel-1182.ts` (7 assertions; red, 5/7, with 0753's definition restored).

The same check changed two words the owner reads: the office says "I have added that to your list" for a task it has
just added (`src/agents/reminder-say.ts`; "already on your list from a moment ago" is the repeat), and a personal to-do's
page says "Assigned to: You" (`web/studio/bc/shell.js`; the value is still empty, so Save never reassigns it;
`verify:basecamp-journey` with a control).
