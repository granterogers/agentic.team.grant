/**
 * Rotate the machine key (`hq.api_token`), with a grace window for the old one (#512).
 *
 *   npm run machine-key:rotate -- --status                 # what is held where (presence and agreement only), writes nothing
 *   npm run machine-key:rotate -- --dry-run                # the checks and the plan, writes nothing
 *   npm run machine-key:rotate                             # rotate; the old key keeps working for 60 minutes
 *   npm run machine-key:rotate -- --grace-minutes=240      # rotate with a longer window (at most 7 days)
 *   npm run machine-key:rotate -- --finish                 # after the window: remove the old key from the vault and the functions
 *   npm run machine-key:rotate -- --finish --now           # end the window early (the old key stops working at once)
 *   npm run machine-key:rotate -- --rollback               # inside the window: make the old key the key again
 *
 * Every mode needs ALLOW_PRODUCTION_CHECKS=1 and ALLOW_PRODUCTION_WRITES=1 (the gate below), and in a staging shell
 * (TARGET_ENVIRONMENT=staging, attested by `npm run staging:preflight`) it refuses any project but the attested one.
 *
 * The steps are `src/ops/machine-key-rotation.ts`, rehearsed on the local replica by `scripts/isolated/machine-key-rotation.ts`.
 * The key is generated here, written to the platform's function secrets and to the Supabase Vault, and never printed: not
 * here, not in an error, not in the plan. To get it onto a device that needs it by hand, `npm run hq:token` sends it to
 * Grant on Telegram. Who holds the key, and what each holder does after a rotation: docs/ops/machine-key-holders.json.
 */
import '../../src/safety/require-production-writes.ts'
import { ManagementApiExecutor } from '../../src/db/executor.ts'
import {
  type FunctionSecret,
  type FunctionSecretsPort,
  finishMachineKeyRotation,
  MACHINE_KEY_GRACE_DEFAULT_MINUTES,
  machineKeyStatus,
  type RotationOutcome,
  rollbackMachineKeyRotation,
  rotateMachineKey,
} from '../../src/ops/machine-key-rotation.ts'

const token = process.env.SUPABASE_ACCESS_TOKEN
if (token === undefined || token === '') {
  console.error('SUPABASE_ACCESS_TOKEN is required')
  process.exit(2)
}
const ref = process.env.SUPABASE_PROJECT_REF ?? 'baujwlzcziasnfhhkchg'
const api = `https://api.supabase.com/v1/projects/${ref}`
const auth = { Authorization: `Bearer ${token}` }

/** The platform's function secrets. Statuses only in an error: a response body is never echoed. */
const secrets: FunctionSecretsPort = {
  list: async () => {
    const r = await fetch(`${api}/secrets`, { headers: auth }).catch(() => null)
    if (r === null || !r.ok) return null
    const rows = (await r.json().catch(() => null)) as unknown
    if (!Array.isArray(rows)) return null
    const out = new Map<string, string>()
    for (const row of rows as { name?: unknown; value?: unknown }[])
      if (typeof row.name === 'string' && typeof row.value === 'string')
        out.set(row.name, row.value.trim().toLowerCase())
    return out
  },
  set: async (wanted: readonly FunctionSecret[]) => {
    const r = await fetch(`${api}/secrets`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(wanted),
    })
    if (!r.ok) throw new Error(`the platform answered http ${String(r.status)}`)
  },
  remove: async (names: readonly string[]) => {
    const r = await fetch(`${api}/secrets`, {
      method: 'DELETE',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(names),
    })
    if (!r.ok) throw new Error(`the platform answered http ${String(r.status)}`)
  },
}

const argv = process.argv.slice(2)
const has = (flag: string): boolean => argv.includes(flag)
const graceArg = argv.find((a) => a.startsWith('--grace-minutes='))
const graceMinutes =
  graceArg === undefined
    ? MACHINE_KEY_GRACE_DEFAULT_MINUTES
    : Number(graceArg.slice('--grace-minutes='.length))
if (!Number.isInteger(graceMinutes) || graceMinutes < 1) {
  console.error('--grace-minutes must be a whole number of minutes, at least 1')
  process.exit(2)
}
const dryRun = has('--dry-run')
const deps = { db: new ManagementApiExecutor(ref, token), secrets }

console.log(`machine key, project ${ref}${dryRun ? ' (dry run: nothing is written)' : ''}`)
let outcome: RotationOutcome
try {
  outcome = has('--status')
    ? await machineKeyStatus(deps)
    : has('--finish')
      ? await finishMachineKeyRotation(deps, { early: has('--now'), dryRun })
      : has('--rollback')
        ? await rollbackMachineKeyRotation(deps, { dryRun })
        : await rotateMachineKey(deps, { graceMs: graceMinutes * 60_000, dryRun })
} catch (error) {
  // The library has already replaced any key the message could quote.
  console.error(`FAILED ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
for (const line of outcome.lines) console.log(`  ${line}`)

if (outcome.ok && !outcome.dryRun && outcome.previousUntil !== undefined) {
  console.log(`
ROTATED. The old key is accepted until ${outcome.previousUntil}; the new one is in the vault as hq.api_token, not printed.
Next, in order:
  1. Holders that read the vault (deploy and verify scripts) pick the new key up on their next run: nothing to do.
  2. A device that holds the key by hand (see docs/ops/machine-key-holders.json): npm run hq:token sends the new key to
     Grant on Telegram; paste it there, then delete the message.
  3. Check: npm run check:machine-key, then npm run verify:hq (it reads the new key from the vault).
  4. After ${outcome.previousUntil}: npm run machine-key:rotate -- --finish (the functions already refuse the old key by then).
  5. Record the rotation in docs/ops/deployment-state.json in the next commit.`)
}
process.exit(outcome.ok ? 0 : 1)
