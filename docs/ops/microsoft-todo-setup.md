# Connecting Microsoft To Do (ADR-0103)

What this gives you, once it is done:

- every list you keep in Microsoft To Do appears in Team HQ, on **My Tasks**, under "Your lists in Microsoft To Do";
- every live dashboard project gets a list of its own in To Do, named after the project, holding that project's to-dos;
- the two are kept in step every quarter of an hour, and at once when you press **Sync now**.

Team HQ never deletes a list in To Do. It removes a task there only when the to-do was deleted here and the removal
was approved (task.board.delete asks first). Archiving a project leaves its list where it is.

There are two parts. Part A is done **once per Team HQ** by whoever runs it (the operator). Part B is done **by each
office** (each person) that wants its own To Do connected. Part A takes about ten minutes; Part B takes one click.

---

## Part A: register Team HQ with Microsoft (once)

Microsoft needs to know Team HQ before it lets anyone sign in to it. You make that record in Microsoft Entra.

1. Open **https://entra.microsoft.com** and sign in with your Microsoft account.
   - A personal account (outlook.com, hotmail.com, live.com) works.
   - A work account works too; see "If you use the innergy.com work account" below first.
2. In the left menu: **Identity → Applications → App registrations**, or go straight to
   **https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade**.
3. Press **+ New registration** at the top. Fill in:
   - **Name:** `Team HQ To Do`
   - **Supported account types:** *Accounts in any organizational directory (Any Microsoft Entra ID tenant -
     Multitenant) and personal Microsoft accounts (e.g. Skype, Xbox)*. This is the option that reads "Accounts in any
     organizational directory and personal Microsoft accounts".
   - **Redirect URI:** choose platform **Web**, and paste exactly:
     `https://baujwlzcziasnfhhkchg.supabase.co/functions/v1/microsoft-oauth/callback`
   - Press **Register**.
4. You land on the app's **Overview** page. Copy the **Application (client) ID** (a GUID like
   `1a2b3c4d-....`). Keep the tab open.
5. Left menu → **API permissions** → **+ Add a permission** → **Microsoft Graph** → **Delegated permissions**. Tick:
   - `Tasks.ReadWrite` (under *Tasks*)
   - `User.Read` (under *User*; it is usually there already)
   - `offline_access` (under *OpenId permissions*)

   Press **Add permissions**. Do not add *Application* permissions; Team HQ only ever acts as the person who signed in.
6. Left menu → **Certificates & secrets** → **Client secrets** tab → **+ New client secret**.
   - Description: `Team HQ`. Expires: 24 months (the longest offered).
   - Press **Add**, then copy the **Value** column straight away. It is shown once. **Do not copy the "Secret ID"**:
     Team HQ refuses a GUID there, because that is the usual mistake.
7. In Team HQ: open **https://ai-team-hq.vercel.app/settings/connections** → **Services** → **Microsoft To Do** →
   **Set up**. Paste the **Application (client) ID** into the first box and the secret's **Value** into the second.
   Press **Save**.

   The two are stored in the Supabase Vault (`microsoft.client_id`, `microsoft.client_secret`) and never shown again.
   Only the operator can save them. Do not paste the secret anywhere else, including chat.

When the secret nears its expiry, make a new one in step 6, open **Change the app registration (a new client secret)**
on the Microsoft To Do card, paste both values and press **Replace**.

### If you use the innergy.com work account

A work tenant can stop its members from consenting to a new app. If, at Part B, Microsoft says
**"Need admin approval"** or **AADSTS65001 / AADSTS90094**, an administrator of the innergy.com tenant has to approve
the app once:

- The administrator opens **https://entra.microsoft.com** → **Identity → Applications → Enterprise applications**, finds
  **Team HQ To Do** (it appears after the first attempted sign-in), opens **Permissions**, and presses
  **Grant admin consent for INNERGY**; or
- the administrator opens this link, signed in as an admin, replacing `<CLIENT_ID>` with the Application (client) ID:
  `https://login.microsoftonline.com/innergy.com/adminconsent?client_id=<CLIENT_ID>`

A personal Microsoft account never needs this.

---

## Part B: connect your office's To Do (each office, one click)

1. Open **https://ai-team-hq.vercel.app/settings/connections** → **Services** → **Microsoft To Do**.
2. On the row "Connect your Microsoft To Do", press **Connect**. A Microsoft sign-in opens in a new tab.
3. Pick the account whose To Do you want, and accept the permissions it lists (read and write your tasks, sign you in,
   keep access).
4. You come back to Team HQ with the card saying **Connected as you@example.com**. The first sync is queued at once.

Within a few minutes:

- **My Tasks** shows a column for each of your To Do lists ("Tasks" is your default list; "Flagged email" is not brought
  in, because To Do does not let other apps add to it);
- To Do has a new list for each live dashboard project, named after it (a second project with the same name gets its
  slug in brackets, for example "Kitchen (kitchen-2)"). A list you already had with exactly a project's name is adopted
  rather than duplicated;
- each project's to-do page says which list it is kept in step with.

What travels each way:

| Team HQ | Microsoft To Do |
|---|---|
| title | title |
| detail | notes (body) |
| due date | due date (noon UTC, so it shows on the same day everywhere) |
| done | completed |
| priority 1 to 20 (urgent, important) | High importance |
| priority 21 to 50 | Normal |
| priority above 50 | Low |

If both sides change one task between two syncs, Team HQ's version wins (Supabase is the source of truth).

## Disconnecting

Settings → Services → Microsoft To Do → **Disconnect**. Team HQ forgets the sign-in and its record of which list is
which. Your lists and tasks in To Do stay exactly as they are, and every to-do stays in Team HQ.

## When it stops

The card shows a chip:

- **In step**: the last sync worked.
- **Turned down**: Microsoft refused the sign-in (you removed the permission, or the client secret expired). Disconnect,
  then Connect again; if the secret expired, the operator replaces it first (Part A step 6 and 7).
- **Not answering**: Microsoft was unreachable or throttling. Nothing to do; the next round retries.

## For an agent

- Deploy the callback function with `npm run deploy:microsoft` (needs Grant's standing deploy permission and the usual
  provenance), and the gateway with `npm run deploy:hq`. Apply `migrations/1190_*.sql` then `migrations/1191_*.sql`
  with `npm run migrate:one -- <file>`, one at a time.
- Replica proof: `npx tsx scripts/isolated/mstodo-lists.ts <db>` (36 checks, extended gate tier `mstodo-lists`).
- Screens: `npx tsx scripts/verify/mstodo-ui.ts` writes `.out/mstodo-*.png`.
