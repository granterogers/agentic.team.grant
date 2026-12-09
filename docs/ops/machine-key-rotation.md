# Rotating the machine key

Issue #512. The machine key is `hq.api_token` in the Supabase Vault and the function secret `HQ_API_TOKEN`. It names
nobody and resolves to the TEST office (#385). Every holder is listed in [`machine-key-holders.json`](machine-key-holders.json),
which `npm test` and `npm run check:machine-key` hold against the code.

## How a rotation works

`npm run machine-key:rotate` (steps in `src/ops/machine-key-rotation.ts`):

1. **Refuses** if the vault and the functions disagree about the key now, or if a previous rotation's window is still open.
2. **Generates** a new key (32 random bytes, base64url). It is never printed.
3. **Function secrets, one request:** `HQ_API_TOKEN` (new), `HQ_API_TOKEN_PREVIOUS` (old), `HQ_API_TOKEN_PREVIOUS_UNTIL`
   (now + grace). From this request on, both keys work.
4. **Vault, one statement:** `hq.api_token` (new), `hq.api_token.previous` (old), `hq.api_token.previous_until`. If this
   fails, step 3 is undone and the old key stays the key.
5. **Reads both back** by SHA-256 digest only.

The functions judge the window on every request (`src/auth/machine-key.ts`), so the old key stops working when the window ends
even if nobody runs `--finish`. A function refuses a window that ends more than 7 days ahead (`MACHINE_KEY_GRACE_CEILING_MS`).
The default window is 60 minutes (`MACHINE_KEY_GRACE_DEFAULT_MINUTES`).

## The procedure

It needs both production switches, so only Grant can authorise it. It changes what Grant's devices must present, so the
first step is his.

1. **Before.** On every browser and phone where Team HQ is used, sign in with email and PIN. A signed-in session beats the
   key, so a device that has signed in no longer depends on it.
2. **Deploy the functions that understand the window once** (needed only for the first rotation after #512):
   `npm run deploy:hq`, `npm run deploy:signin`, `npm run deploy:voice`. Without this, the old key stops at once instead of
   after the window.
3. **Rehearse** in a staging shell that `npm run staging:preflight` has attested:
   `TARGET_ENVIRONMENT=staging ALLOW_PRODUCTION_CHECKS=1 ALLOW_PRODUCTION_WRITES=1 npm run machine-key:rotate -- --dry-run`,
   then the same command without `--dry-run`, then `-- --finish --now`. The command refuses any project except the attested one.
4. **Plan, against production:** `ALLOW_PRODUCTION_CHECKS=1 ALLOW_PRODUCTION_WRITES=1 npm run machine-key:rotate -- --dry-run`.
   It writes nothing. It prints the checks and the three secrets and three vault rows it would write.
5. **Rotate:** the same command without `--dry-run`. Add `--grace-minutes=N` for a longer window if a holder must be updated by hand.
6. **Refresh the functions:** `npm run deploy:hq-api`, `npm run deploy:signin`, `npm run deploy:voice`. Each reads the new key
   from the vault, sees that `HQ_API_TOKEN` already matches, and starts fresh workers.
7. **Check:** `ALLOW_PRODUCTION_CHECKS=1 npm run check:machine-key` and `ALLOW_PRODUCTION_CHECKS=1 npm run verify:hq`. Both read
   the new key from the vault.
8. **Holders** (see the register): the scripts need nothing, because they read the vault when they start. A device that still
   presents the old key is refused when the window ends, clears the key and asks the person to sign in. If a device really
   must hold the key by hand, `npm run hq:token` sends the new key to Grant on Telegram. Delete that message, and any older
   one, once it is used.
9. **After the window:** `npm run machine-key:rotate -- --finish`. This removes the old key from the function secrets and the
   vault. Use `--finish --now` to end the window early.
10. **Record** the rotation (date, window, and which deploys followed) in `docs/ops/deployment-state.json` in the next commit.
    Never record the key.

To back out inside the window: `npm run machine-key:rotate -- --rollback`. The old key becomes the key again, and the new
key stops working at once.

`npm run machine-key:rotate -- --status` reports what is held where. It shows presence, agreement and the window, never a
value or a digest.

## Decisions a later change should not undo

- `deploy:hq --rotate-token` is gone and now refuses. It replaced the key with no window, set only `HQ_API_TOKEN` and recorded
  nothing. A rotation has one command.
- The window lives in the function secrets and is judged by each function, not by a scheduled job. Nothing has to run on time
  for the old key to stop working.
- `hq.api_token.previous` and `hq.api_token.previous_until` are classed `infra` (migration 1175), like `hq.api_token`, so
  `check:system-secrets` accepts them.

## Rehearsed

On the local replica: `scripts/isolated/machine-key-rotation.ts` (extended tier). It runs the real gateway and signin function,
and checks:

- the old key works;
- rotate;
- the new key works;
- the old key works only inside the window;
- after the window it is refused;
- `--finish` and `--rollback` work;
- refusals while a window is open, or while the vault and the functions disagree;
- a failed vault write puts the functions back;
- nothing printed contains a key.
