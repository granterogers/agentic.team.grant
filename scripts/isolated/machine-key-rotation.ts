/**
 * The machine key rotation, rehearsed on the local replica (#512).
 *
 *   npx tsx scripts/isolated/machine-key-rotation.ts <replica-db>
 *
 * The REAL rotation steps (src/ops/machine-key-rotation.ts, what `npm run machine-key:rotate` runs) write the replica's REAL
 * vault through app.store_secret, and a stand-in for the platform's function secrets that keeps values by name and lists
 * them by SHA-256 digest, as the platform does. The REAL hq-api, signin and voice-token functions run in the edge emulator
 * with those function secrets as their environment. A worker started after a write stands for the platform's fresh worker
 * (the procedure redeploys the functions after a rotation, so every worker is fresh).
 *
 * What it proves, with a control beside each refusal:
 *   1. before: the key works at all three doors, a wrong key is refused at all three;
 *   2. a dry run writes nothing; a rotation is refused while the functions do not hold the vault's key;
 *   3. rotate: the new key works, the old key still works inside its window, the vault rows are classed (migration 1175);
 *   4. a second rotation is refused while the window is open;
 *   5. after the window the SAME workers refuse the old key (judged per request, nobody ran --finish) and accept the new;
 *   6. --finish removes the old key from the vault and the functions, and a fresh worker refuses it;
 *   7. --rollback inside a window makes the previous key the key again and the rotated one stops at once;
 *   8. a failed vault write puts the function secrets back, and the error carries no key;
 *   9. nothing this proof printed contains a key.
 */
import { randomBytes } from 'node:crypto'
import { MACHINE_KEY_SECRETS } from '../../src/auth/machine-key.ts'
import type { SqlExecutor } from '../../src/db/executor.ts'
import {
  type FunctionSecretsPort,
  finishMachineKeyRotation,
  MACHINE_KEY_VAULT,
  readVault,
  rollbackMachineKeyRotation,
  rotateMachineKey,
  sha256,
} from '../../src/ops/machine-key-rotation.ts'
import { startEdge } from './edge-emulator.ts'
import { isolated } from './guard.ts'

// Everything this proof prints goes through here, so step 9 can read it all back.
const printed: string[] = []
const say = (line: string): void => {
  printed.push(line)
  console.log(line)
}
const results: boolean[] = []
const check = (what: string, ok: boolean, detail: string): void => {
  results.push(ok)
  say(`${ok ? 'ok  ' : 'FAIL'} ${what} - ${detail}`)
}

const db = await isolated(process.argv[2] ?? 'post')
const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Every key this proof ever holds, for step 9. */
const keys: string[] = []
const key = (): string => {
  const k = randomBytes(32).toString('base64url')
  keys.push(k)
  return k
}
const OLD = key()
const GRACE_MS = 6_000

// ---- the platform's function secrets: values by name, listed by digest -------------------------------------------------
const platform = new Map<string, string>()
const secrets: FunctionSecretsPort = {
  list: async () => new Map([...platform].map(([k, v]) => [k, sha256(v)])),
  set: async (s) => {
    for (const x of s) platform.set(x.name, x.value)
  },
  remove: async (names) => {
    for (const n of names) platform.delete(n)
  },
}

const BASE_ENV = {
  SUPABASE_SERVICE_ROLE_KEY: 'isolated-service-key',
  SUPABASE_ANON_KEY: 'isolated-anon',
  SIGNIN_ALLOWED_ORIGIN: 'https://page.invalid',
  VOICE_ALLOWED_ORIGIN: 'https://page.invalid',
  // Empty on purpose: voice-token answers 503 "not configured" only AFTER it has accepted the caller, and contacts nothing.
  OPENAI_API_KEY: '',
}

type Doors = { label: string; accepts: (bearer: string) => Promise<Record<string, boolean>> }

/** A fresh set of workers for the three doors, with the function secrets as they are NOW. */
const workers = async (label: string): Promise<Doors> => {
  const env = { ...BASE_ENV, ...Object.fromEntries(platform) }
  const gw = await startEdge({ db, edgeFile: 'supabase/functions/hq-api/index.ts', env })
  const signin = await startEdge({ db, edgeFile: 'supabase/functions/signin/index.ts', env })
  const mint = await startEdge({ db, edgeFile: 'supabase/functions/voice-token/index.ts', env })
  return {
    label,
    accepts: async (bearer: string) => {
      const auth = { Authorization: `Bearer ${bearer}` }
      const read = await gw.call(
        new Request('https://gw.invalid/functions/v1/hq-api?section=overview', { headers: auth }),
      )
      // A stranger's address: an accepted key is told "not somebody the office works for" (403) and nothing is minted;
      // a refused key is 401 before anything is asked.
      const link = await signin.call(
        new Request('https://gw.invalid/functions/v1/signin', {
          method: 'POST',
          headers: { ...auth, 'Content-Type': 'application/json', Origin: 'https://page.invalid' },
          body: JSON.stringify({
            action: 'link_for_operator',
            email: 'not.a.member@example.invalid',
          }),
        }),
      )
      const minted = await mint.call(
        new Request('https://gw.invalid/functions/v1/voice-token', {
          method: 'POST',
          headers: { ...auth, Origin: 'https://page.invalid' },
        }),
      )
      return {
        'hq-api': read.status === 200,
        signin: link.status === 403,
        'voice-token': minted.status === 503,
      }
    },
  }
}
const refusedEverywhere = async (d: Doors, bearer: string) =>
  Object.values(await d.accepts(bearer)).every((v) => v === false)
const acceptedEverywhere = async (d: Doors, bearer: string) =>
  Object.values(await d.accepts(bearer)).every((v) => v === true)
const show = async (d: Doors, bearer: string) =>
  Object.entries(await d.accepts(bearer))
    .map(([k, v]) => `${k} ${v ? 'yes' : 'no'}`)
    .join(', ')

const deps = { db, secrets }
const vaultNames = async () =>
  (
    await db.execute(
      `select name from vault.secrets where name like 'hq.api\\_token%' order by name`,
    )
  ).rows.map((r) => String(r.name))

try {
  // ---- 0. the replica holds a key in both places, as production does --------------------------------------------------
  await db.execute(
    `delete from vault.secrets where name in (${Object.values(MACHINE_KEY_VAULT).map(lit).join(', ')})`,
  )
  await db.execute(
    `select app.store_secret('hq.api_token', ${lit(OLD)}, 'replica rehearsal') is not null as r`,
  )
  platform.set(MACHINE_KEY_SECRETS.current, OLD)

  // ---- 1. before ------------------------------------------------------------------------------------------------------
  const before = await workers('before')
  check(
    'before: the key works at all three doors',
    await acceptedEverywhere(before, OLD),
    await show(before, OLD),
  )
  const WRONG = key()
  check(
    'CONTROL: a wrong key is refused at all three doors',
    await refusedEverywhere(before, WRONG),
    await show(before, WRONG),
  )

  // ---- 2. a dry run, and a rotation the functions are not ready for -----------------------------------------------------
  const plan = await rotateMachineKey(deps, { graceMs: GRACE_MS, dryRun: true })
  check(
    'a dry run plans and writes nothing',
    plan.ok &&
      plan.lines.some((l) => l === 'nothing was written') &&
      (await readVault(db)).current === OLD &&
      (await readVault(db)).previous === '' &&
      platform.size === 1,
    `${String(plan.lines.length)} line(s); vault rows ${(await vaultNames()).join(', ')}; ${String(platform.size)} function secret(s)`,
  )
  platform.set(MACHINE_KEY_SECRETS.current, WRONG)
  const drift = await rotateMachineKey(deps, { graceMs: GRACE_MS, dryRun: false })
  check(
    'a rotation is refused while the functions do not hold the vault key, and writes nothing',
    !drift.ok &&
      drift.lines.some((l) => /run deploy:hq/.test(l)) &&
      (await readVault(db)).current === OLD,
    drift.lines[drift.lines.length - 1] ?? '',
  )
  platform.set(MACHINE_KEY_SECRETS.current, OLD)

  // ---- 3. rotate ------------------------------------------------------------------------------------------------------
  const rotated = await rotateMachineKey(deps, { graceMs: GRACE_MS, dryRun: false })
  const vault = await readVault(db)
  const NEW = vault.current
  keys.push(NEW)
  check(
    'rotate: the vault holds a new key, the old one as previous, and the window; the functions hold the same',
    rotated.ok &&
      NEW !== OLD &&
      NEW.length >= 40 &&
      vault.previous === OLD &&
      vault.previousUntil === rotated.previousUntil &&
      platform.get(MACHINE_KEY_SECRETS.current) === NEW &&
      platform.get(MACHINE_KEY_SECRETS.previous) === OLD &&
      platform.get(MACHINE_KEY_SECRETS.previousUntil) === rotated.previousUntil,
    rotated.lines[rotated.lines.length - 1] ?? '',
  )
  const unclassified = (
    await db.execute(
      `select name from vault.secrets where name like 'hq.api\\_token%' and app.credential_class(name) is distinct from 'infra'`,
    )
  ).rows
  check(
    "the window's vault rows are classed infra, so check:system-secrets accepts them (migration 1175)",
    unclassified.length === 0 && (await vaultNames()).length === 3,
    `${(await vaultNames()).join(', ')}; ${String(unclassified.length)} unclassified`,
  )
  const fresh = await workers('after rotation')
  check(
    'after rotation: the new key works at all three doors',
    await acceptedEverywhere(fresh, NEW),
    await show(fresh, NEW),
  )
  check(
    'after rotation: the old key still works at all three doors, inside its window',
    await acceptedEverywhere(fresh, OLD),
    await show(fresh, OLD),
  )
  check(
    'CONTROL: a wrong key is still refused at all three doors',
    await refusedEverywhere(fresh, WRONG),
    await show(fresh, WRONG),
  )
  /*
    Not asserted: what a WARM worker from before the rotation answers. The emulator has one Deno global, so a function that
    reads its environment per request (voice-token) sees the newest secrets while one that reads them at load (hq-api,
    signin) keeps the old: that is the emulator, not the platform. The procedure redeploys the three functions after a
    rotation so no worker of either kind is left holding the old values (docs/ops/machine-key-rotation.md, step 6).
  */

  // ---- 4. no second rotation inside the window ------------------------------------------------------------------------
  const again = await rotateMachineKey(deps, { graceMs: GRACE_MS, dryRun: false })
  check(
    'a second rotation is refused while the window is open, and changes nothing',
    !again.ok &&
      (await readVault(db)).current === NEW &&
      platform.get(MACHINE_KEY_SECRETS.current) === NEW,
    again.lines[again.lines.length - 1] ?? '',
  )
  const early = await finishMachineKeyRotation(deps, { early: false, dryRun: false })
  check(
    '--finish is refused inside the window without --now',
    !early.ok && (await readVault(db)).previous === OLD,
    early.lines[0] ?? '',
  )

  // ---- 5. after the window: the same workers refuse the old key ---------------------------------------------------------
  const wait = Date.parse(String(rotated.previousUntil)) - Date.now() + 300
  await sleep(Math.max(0, wait))
  check(
    'after the window: the SAME workers refuse the old key at all three doors, though nobody ran --finish',
    await refusedEverywhere(fresh, OLD),
    await show(fresh, OLD),
  )
  check(
    'after the window: and still accept the new key at all three doors',
    await acceptedEverywhere(fresh, NEW),
    await show(fresh, NEW),
  )

  // ---- 6. finish --------------------------------------------------------------------------------------------------------
  const done = await finishMachineKeyRotation(deps, { early: false, dryRun: false })
  const afterFinish = await workers('after finish')
  check(
    '--finish removes the old key from the vault and the functions; the key now is unchanged',
    done.ok &&
      (await vaultNames()).join(',') === 'hq.api_token' &&
      !platform.has(MACHINE_KEY_SECRETS.previous) &&
      !platform.has(MACHINE_KEY_SECRETS.previousUntil) &&
      (await readVault(db)).current === NEW,
    done.lines[done.lines.length - 1] ?? '',
  )
  check(
    'after finish: a fresh worker refuses the old key and accepts the new one',
    (await refusedEverywhere(afterFinish, OLD)) && (await acceptedEverywhere(afterFinish, NEW)),
    `old: ${await show(afterFinish, OLD)}`,
  )

  // ---- 7. rollback ------------------------------------------------------------------------------------------------------
  const second = await rotateMachineKey(deps, { graceMs: 60_000, dryRun: false })
  const NEW2 = (await readVault(db)).current
  keys.push(NEW2)
  const back = await rollbackMachineKeyRotation(deps, { dryRun: false })
  const afterBack = await workers('after rollback')
  check(
    '--rollback inside the window: the previous key is the key again in the vault and the functions',
    second.ok &&
      back.ok &&
      NEW2 !== NEW &&
      (await readVault(db)).current === NEW &&
      platform.get(MACHINE_KEY_SECRETS.current) === NEW &&
      (await vaultNames()).join(',') === 'hq.api_token' &&
      !platform.has(MACHINE_KEY_SECRETS.previous),
    back.lines[back.lines.length - 1] ?? '',
  )
  check(
    'after rollback: the rolled-back key works and the key it replaced is refused at once',
    (await acceptedEverywhere(afterBack, NEW)) && (await refusedEverywhere(afterBack, NEW2)),
    `rolled-back key: ${await show(afterBack, NEW2)}`,
  )

  // ---- 8. a failed vault write puts the functions back ---------------------------------------------------------------
  const failing: SqlExecutor = {
    kind: 'replica-with-a-failing-vault-write',
    execute: async (sql: string) => {
      if (sql.includes('app.store_secret')) {
        // A message that quotes what it was given, as a database error can: the rotation must not pass it on as it is.
        const quoted = /'([A-Za-z0-9_-]{40,})'/.exec(sql)?.[1] ?? ''
        throw new Error(`could not store ${quoted}`)
      }
      return await db.execute(sql)
    },
  }
  let attempted = ''
  const failed = await rotateMachineKey(
    {
      db: failing,
      secrets,
      newKey: () => {
        attempted = key()
        return attempted
      },
    },
    { graceMs: GRACE_MS, dryRun: false },
  ).catch((e: Error) => e)
  const message = failed instanceof Error ? failed.message : ''
  check(
    'a failed vault write puts the function secrets back: the key now is the key, and no window is left',
    failed instanceof Error &&
      /put back/.test(message) &&
      platform.get(MACHINE_KEY_SECRETS.current) === NEW &&
      !platform.has(MACHINE_KEY_SECRETS.previous) &&
      (await readVault(db)).current === NEW &&
      (await vaultNames()).join(',') === 'hq.api_token',
    message.slice(0, 160),
  )
  check(
    'and its error names no key (the one it quoted is replaced)',
    attempted !== '' && keys.every((k) => !message.includes(k)) && message.includes('[key]'),
    `${String(message.length)} characters checked`,
  )

  // ---- 9. nothing printed carried a key ----------------------------------------------------------------------------------
  const outcomes = [plan, drift, rotated, again, early, done, second, back].flatMap((o) => o.lines)
  const leaks = [...printed, ...outcomes].filter((line) =>
    keys.some((k) => line.includes(k) || line.includes(sha256(k))),
  )
  check(
    'nothing this proof printed, and no line the rotation returned, contains a key or its digest',
    leaks.length === 0 && keys.length >= 5,
    `${String(printed.length + outcomes.length)} line(s) checked against ${String(keys.length)} key(s)`,
  )
} finally {
  await db.end()
}

const passed = results.filter(Boolean).length
console.log(`\n${String(passed)}/${String(results.length)} passed`)
process.exit(passed === results.length && results.length > 0 ? 0 : 1)
