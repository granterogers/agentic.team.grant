/**
 * Rotating the machine key (`hq.api_token`) with a grace window, as a library (#512).
 *
 * `npm run machine-key:rotate` (scripts/ops/rotate-machine-key.ts) is the command; this file is what it does, written against
 * two small ports so the same steps run against the local replica (`scripts/isolated/machine-key-rotation.ts`) and against a
 * real project: the VAULT through a SqlExecutor, and the platform's FUNCTION SECRETS through `FunctionSecretsPort`.
 *
 * Where the key lives, and what each step changes:
 *
 *   vault  hq.api_token                  the key now. Every script in docs/ops/machine-key-holders.json reads it from here.
 *          hq.api_token.previous         the key before the last rotation, while its window is open
 *          hq.api_token.previous_until   when that window ends (ISO 8601)
 *   functions  HQ_API_TOKEN, HQ_API_TOKEN_PREVIOUS, HQ_API_TOKEN_PREVIOUS_UNTIL (src/auth/machine-key.ts), project-wide,
 *          so hq-api, signin, voice and voice-token all change together.
 *
 * rotate:  refuse unless the vault and the functions agree about the key now and no window is open; generate a new key;
 *          write the three function secrets in ONE request (both keys work from that moment); write the three vault rows in
 *          ONE statement; read both back by digest. If the vault write fails the function secrets are put back.
 * finish:  after the window (or early, when asked): remove the two PREVIOUS function secrets in one request and the two vault
 *          rows in one statement. The functions stop honouring the old key at the window's end even if nobody finishes.
 * rollback: inside the window, make the previous key the key again (the new one stops working at once).
 *
 * NOTHING HERE PRINTS, RETURNS OR THROWS A KEY. Outcomes carry names and booleans; an error from the database or the platform
 * is re-thrown with every key it might quote replaced by `[key]`.
 */
import { createHash, randomBytes } from 'node:crypto'
import { MACHINE_KEY_GRACE_CEILING_MS, MACHINE_KEY_SECRETS } from '../auth/machine-key.ts'
import type { SqlExecutor } from '../db/executor.ts'

/** The vault rows. `hq.api_token` is the established name every holder reads; the other two exist only during a window. */
export const MACHINE_KEY_VAULT = {
  current: 'hq.api_token',
  previous: 'hq.api_token.previous',
  previousUntil: 'hq.api_token.previous_until',
} as const

/**
 * How long the old key keeps working after a rotation unless `--grace-minutes` says otherwise: 60 minutes. A judgement
 * (#512), not a fact. Every holder in the register but one reads the key from the vault when it starts, so it needs only as
 * long as the longest run already in flight (a verify suite: minutes). The exception is a person's device holding a pasted
 * key, which the page no longer asks for (web/studio/office.js): that device signs in instead, and does not need the window.
 * Raise it with the flag for a holder that must be updated by hand; the ceiling is MACHINE_KEY_GRACE_CEILING_MS.
 */
export const MACHINE_KEY_GRACE_DEFAULT_MINUTES = 60

export interface FunctionSecret {
  readonly name: string
  readonly value: string
}

/** The platform's project-wide function secrets. A failing call throws; nothing it throws may contain a value. */
export interface FunctionSecretsPort {
  /** Every secret name with the platform's lowercase hex SHA-256 of its value, or null when the listing cannot be read. */
  list(): Promise<ReadonlyMap<string, string> | null>
  /** Set every secret given, in ONE request. */
  set(secrets: readonly FunctionSecret[]): Promise<void>
  /** Remove the named secrets, in ONE request. */
  remove(names: readonly string[]): Promise<void>
}

export interface RotationDeps {
  readonly db: SqlExecutor
  readonly secrets: FunctionSecretsPort
  readonly now?: () => number
  /** The new key. 32 random bytes, base64url, as `deploy:hq` has always generated it. */
  readonly newKey?: () => string
}

export interface RotationOutcome {
  readonly ok: boolean
  readonly dryRun: boolean
  /** One line per step, names and booleans only. */
  readonly lines: readonly string[]
  /** When the old key stops being accepted, for a rotation. */
  readonly previousUntil?: string
}

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')
const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
const generate = (): string => randomBytes(32).toString('base64url')

/** Replace every key an error message might quote. A message is never allowed to carry one out. */
export const redact = (message: string, keys: readonly string[]): string =>
  keys.filter((k) => k.length >= 8).reduce((m, k) => m.split(k).join('[key]'), message)

const guarded = async <T>(
  keys: readonly string[],
  what: string,
  step: () => Promise<T>,
): Promise<T> => {
  try {
    return await step()
  } catch (error) {
    throw new Error(
      `${what}: ${redact(error instanceof Error ? error.message : String(error), keys)}`,
    )
  }
}

export interface VaultState {
  readonly current: string
  readonly previous: string
  readonly previousUntil: string
}

/** The three vault rows (empty string when absent). Read once, held in memory, never printed. */
export const readVault = async (db: SqlExecutor): Promise<VaultState> => {
  // The names written out, not built: tests/credentials/direct-reads.test.ts reads them and holds each to its class (1175).
  const { rows } = await db.execute(
    `select name, decrypted_secret as v from vault.decrypted_secrets
      where name in ('hq.api_token', 'hq.api_token.previous', 'hq.api_token.previous_until')`,
  )
  const of = (name: string): string =>
    String((rows.find((r) => r.name === name) as { v?: unknown } | undefined)?.v ?? '')
  return {
    current: of(MACHINE_KEY_VAULT.current),
    previous: of(MACHINE_KEY_VAULT.previous),
    previousUntil: of(MACHINE_KEY_VAULT.previousUntil),
  }
}

const windowOpen = (v: VaultState, now: number): boolean => {
  const until = Date.parse(v.previousUntil)
  return v.previous !== '' && Number.isFinite(until) && until > now
}

/** What a person can be told about the key's state: presence, agreement and the window, never a value or a digest. */
export const machineKeyStatus = async (deps: RotationDeps): Promise<RotationOutcome> => {
  const now = (deps.now ?? Date.now)()
  const v = await readVault(deps.db)
  const listed = await deps.secrets.list()
  const lines = [
    `vault ${MACHINE_KEY_VAULT.current}: ${v.current === '' ? 'ABSENT' : 'present'}`,
    `vault ${MACHINE_KEY_VAULT.previous}: ${v.previous === '' ? 'absent' : 'present'}`,
    `window: ${
      v.previous === ''
        ? 'none'
        : windowOpen(v, now)
          ? `open until ${v.previousUntil}`
          : `ended ${v.previousUntil} (run --finish to remove the old key's rows)`
    }`,
  ]
  if (listed === null) lines.push('function secrets: the listing could not be read')
  else {
    const agree = listed.get(MACHINE_KEY_SECRETS.current) === sha256(v.current)
    lines.push(
      `function secret ${MACHINE_KEY_SECRETS.current}: ${listed.has(MACHINE_KEY_SECRETS.current) ? (agree ? 'set, and equal to the vault' : 'set, and DIFFERENT from the vault') : 'ABSENT'}`,
      `function secret ${MACHINE_KEY_SECRETS.previous}: ${listed.has(MACHINE_KEY_SECRETS.previous) ? 'set' : 'absent'}`,
    )
  }
  return { ok: v.current !== '', dryRun: true, lines }
}

/** Generate a new key and open a grace window for the old one. */
export const rotateMachineKey = async (
  deps: RotationDeps,
  opts: { readonly graceMs: number; readonly dryRun: boolean },
): Promise<RotationOutcome> => {
  const now = (deps.now ?? Date.now)()
  const lines: string[] = []
  const refuse = (why: string): RotationOutcome => ({
    ok: false,
    dryRun: opts.dryRun,
    lines: [...lines, `REFUSED ${why}`],
  })
  if (
    !Number.isFinite(opts.graceMs) ||
    opts.graceMs <= 0 ||
    opts.graceMs > MACHINE_KEY_GRACE_CEILING_MS
  )
    return refuse(
      `a grace window must be more than zero and at most ${String(MACHINE_KEY_GRACE_CEILING_MS / 3_600_000)} hours`,
    )

  const v = await readVault(deps.db)
  if (v.current === '')
    return refuse(`there is no ${MACHINE_KEY_VAULT.current} in the vault to rotate`)
  if (windowOpen(v, now))
    return refuse(
      `a window is already open until ${v.previousUntil}; run --finish after it (or --rollback) before rotating again, or the key before this one would stop working early`,
    )
  const listed = await guarded([v.current], 'listing the function secrets', () =>
    deps.secrets.list(),
  )
  if (listed === null)
    return refuse(
      'the function secrets could not be listed, so nothing can say the functions hold the vault key',
    )
  if (listed.get(MACHINE_KEY_SECRETS.current) !== sha256(v.current))
    return refuse(
      `the functions' ${MACHINE_KEY_SECRETS.current} is not the vault's ${MACHINE_KEY_VAULT.current}; run deploy:hq (it sets the function secret from the vault) and rotate after`,
    )
  lines.push('checked: the vault and the functions agree about the key now, and no window is open')

  const until = new Date(now + opts.graceMs).toISOString()
  if (opts.dryRun) {
    lines.push(
      `would generate a new key (32 random bytes, base64url)`,
      `would set ${MACHINE_KEY_SECRETS.current} (new), ${MACHINE_KEY_SECRETS.previous} (old), ${MACHINE_KEY_SECRETS.previousUntil} (${until}) in one request`,
      `would store ${MACHINE_KEY_VAULT.current} (new), ${MACHINE_KEY_VAULT.previous} (old), ${MACHINE_KEY_VAULT.previousUntil} in one statement`,
      'nothing was written',
    )
    return { ok: true, dryRun: true, lines, previousUntil: until }
  }

  const fresh = (deps.newKey ?? generate)()
  const keys = [v.current, fresh]
  if (fresh.length < 32 || fresh === v.current)
    return refuse('the new key is too short or equal to the old one')

  // 1. The functions: both keys work from this request on.
  await guarded(keys, 'setting the function secrets', () =>
    deps.secrets.set([
      { name: MACHINE_KEY_SECRETS.current, value: fresh },
      { name: MACHINE_KEY_SECRETS.previous, value: v.current },
      { name: MACHINE_KEY_SECRETS.previousUntil, value: until },
    ]),
  )
  lines.push(
    `set ${MACHINE_KEY_SECRETS.current}, ${MACHINE_KEY_SECRETS.previous}, ${MACHINE_KEY_SECRETS.previousUntil} in one request`,
  )

  // 2. The vault, in one statement. If it fails, the functions are put back as they were, so the holders that read the vault
  //    and the functions never disagree for longer than this call.
  try {
    await guarded(keys, 'storing the vault rows', () =>
      deps.db.execute(`
        select app.store_secret(${lit(MACHINE_KEY_VAULT.previous)}, ${lit(v.current)},
                 'The machine key before the last rotation (#512): accepted until hq.api_token.previous_until, then removed by npm run machine-key:rotate -- --finish.') is not null as a,
               app.store_secret(${lit(MACHINE_KEY_VAULT.previousUntil)}, ${lit(until)},
                 'When the previous machine key stops being accepted (#512). Not a credential; kept beside the key it qualifies.') is not null as b,
               app.store_secret(${lit(MACHINE_KEY_VAULT.current)}, ${lit(fresh)},
                 'The machine key (#385, #512): names nobody and resolves to the TEST office. Rotate with npm run machine-key:rotate; holders in docs/ops/machine-key-holders.json.') is not null as c`),
    )
  } catch (error) {
    await guarded(
      keys,
      'putting the function secrets back after a failed vault write',
      async () => {
        await deps.secrets.set([{ name: MACHINE_KEY_SECRETS.current, value: v.current }])
        await deps.secrets.remove([MACHINE_KEY_SECRETS.previous, MACHINE_KEY_SECRETS.previousUntil])
      },
    )
    throw new Error(
      `${error instanceof Error ? error.message : String(error)} (the function secrets were put back; the old key is the key)`,
    )
  }
  lines.push(
    `stored ${MACHINE_KEY_VAULT.current}, ${MACHINE_KEY_VAULT.previous}, ${MACHINE_KEY_VAULT.previousUntil} in one statement`,
  )

  // 3. Read both back, by digest only.
  const after = await readVault(deps.db)
  const relisted = await guarded(keys, 'listing the function secrets again', () =>
    deps.secrets.list(),
  )
  const vaultOk =
    after.current === fresh && after.previous === v.current && after.previousUntil === until
  const fnOk =
    relisted === null
      ? null
      : relisted.get(MACHINE_KEY_SECRETS.current) === sha256(fresh) &&
        relisted.get(MACHINE_KEY_SECRETS.previous) === sha256(v.current) &&
        relisted.get(MACHINE_KEY_SECRETS.previousUntil) === sha256(until)
  lines.push(
    `read back: vault ${vaultOk ? 'holds the new key and the window' : 'DOES NOT hold what was written'}; functions ${fnOk === null ? 'not listable' : fnOk ? 'hold the new key and the window' : 'DO NOT hold what was written'}`,
  )
  return { ok: vaultOk && fnOk !== false, dryRun: false, lines, previousUntil: until }
}

/** Remove the old key's rows once its window has ended (or before, with `early`). */
export const finishMachineKeyRotation = async (
  deps: RotationDeps,
  opts: { readonly early: boolean; readonly dryRun: boolean },
): Promise<RotationOutcome> => {
  const now = (deps.now ?? Date.now)()
  const v = await readVault(deps.db)
  const keys = [v.current, v.previous]
  if (v.previous === '' && v.previousUntil === '')
    return { ok: true, dryRun: opts.dryRun, lines: ['nothing to finish: no previous key is held'] }
  if (windowOpen(v, now) && !opts.early)
    return {
      ok: false,
      dryRun: opts.dryRun,
      lines: [
        `REFUSED the window is open until ${v.previousUntil}; finish after it, or pass --now to end it early (the old key stops working at once)`,
      ],
    }
  if (opts.dryRun)
    return {
      ok: true,
      dryRun: true,
      lines: [
        `would remove ${MACHINE_KEY_SECRETS.previous}, ${MACHINE_KEY_SECRETS.previousUntil} in one request`,
        `would delete ${MACHINE_KEY_VAULT.previous}, ${MACHINE_KEY_VAULT.previousUntil} from the vault in one statement`,
        'nothing was written',
      ],
    }
  await guarded(keys, 'removing the function secrets', () =>
    deps.secrets.remove([MACHINE_KEY_SECRETS.previous, MACHINE_KEY_SECRETS.previousUntil]),
  )
  await guarded(keys, 'deleting the vault rows', () =>
    deps.db.execute(
      `delete from vault.secrets where name in (${lit(MACHINE_KEY_VAULT.previous)}, ${lit(MACHINE_KEY_VAULT.previousUntil)})`,
    ),
  )
  const after = await readVault(deps.db)
  const listed = await deps.secrets.list()
  const gone =
    after.previous === '' &&
    after.previousUntil === '' &&
    (listed === null ||
      (!listed.has(MACHINE_KEY_SECRETS.previous) && !listed.has(MACHINE_KEY_SECRETS.previousUntil)))
  return {
    ok: gone && after.current === v.current,
    dryRun: false,
    lines: [
      `removed ${MACHINE_KEY_SECRETS.previous}, ${MACHINE_KEY_SECRETS.previousUntil} and the two vault rows`,
      `read back: ${gone ? 'the old key is held nowhere' : 'SOMETHING OF THE OLD KEY REMAINS'}; the key now is unchanged`,
    ],
  }
}

/** Inside the window: make the previous key the key again. The key from the rotation stops working at once. */
export const rollbackMachineKeyRotation = async (
  deps: RotationDeps,
  opts: { readonly dryRun: boolean },
): Promise<RotationOutcome> => {
  const now = (deps.now ?? Date.now)()
  const v = await readVault(deps.db)
  const keys = [v.current, v.previous]
  if (!windowOpen(v, now))
    return {
      ok: false,
      dryRun: opts.dryRun,
      lines: [
        'REFUSED no window is open, so there is no previous key that still works to go back to',
      ],
    }
  if (opts.dryRun)
    return {
      ok: true,
      dryRun: true,
      lines: [
        `would set ${MACHINE_KEY_SECRETS.current} to the previous key and remove ${MACHINE_KEY_SECRETS.previous}, ${MACHINE_KEY_SECRETS.previousUntil}`,
        `would store the previous key as ${MACHINE_KEY_VAULT.current} and delete the two window rows`,
        'nothing was written',
      ],
    }
  await guarded(keys, 'setting the function secret back', () =>
    deps.secrets.set([{ name: MACHINE_KEY_SECRETS.current, value: v.previous }]),
  )
  await guarded(keys, 'removing the window function secrets', () =>
    deps.secrets.remove([MACHINE_KEY_SECRETS.previous, MACHINE_KEY_SECRETS.previousUntil]),
  )
  // One execute: the SqlExecutor contract applies the whole string all-or-nothing.
  await guarded(keys, 'storing the vault rows', () =>
    deps.db.execute(`
      select app.store_secret(${lit(MACHINE_KEY_VAULT.current)}, ${lit(v.previous)},
               'The machine key (#385, #512), rolled back to the key before the last rotation.') is not null as r;
      delete from vault.secrets
       where name in (${lit(MACHINE_KEY_VAULT.previous)}, ${lit(MACHINE_KEY_VAULT.previousUntil)});`),
  )
  const after = await readVault(deps.db)
  const ok = after.current === v.previous && after.previous === '' && after.previousUntil === ''
  return {
    ok,
    dryRun: false,
    lines: [
      `rolled back: ${MACHINE_KEY_SECRETS.current} and ${MACHINE_KEY_VAULT.current} hold the previous key; the window rows are gone`,
      `read back: ${ok ? 'the previous key is the key' : 'THE VAULT DOES NOT HOLD WHAT WAS WRITTEN'}`,
    ],
  }
}
