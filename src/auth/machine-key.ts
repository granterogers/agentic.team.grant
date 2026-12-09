/**
 * The machine key (`hq.api_token`): the one rule every function that accepts it shares (#512).
 *
 * The key is a machine's credential: it names nobody (#385) and resolves to the TEST office. It reaches the functions as
 * project-wide function secrets, so a rotation changes what every function compares at once:
 *
 *   HQ_API_TOKEN                 the key now
 *   HQ_API_TOKEN_PREVIOUS        the key before the last rotation (set by `npm run machine-key:rotate`, removed by its `--finish`)
 *   HQ_API_TOKEN_PREVIOUS_UNTIL  when the previous key stops being accepted, ISO 8601
 *
 * The previous key is accepted only inside its window, and the window is judged HERE on every request, from the clock, so
 * an old key stops working when its window ends even if nobody runs `--finish`. It fails closed: no window, an unreadable
 * one, an ended one, or one that ends further ahead than MACHINE_KEY_GRACE_CEILING_MS refuses the previous key.
 *
 * Pure and dependency-free: `hq-api` uploads it beside its entrypoint (./machine-key.ts), and `signin`, `voice` and
 * `voice-token` carry it in their bundles. Never logs, returns or throws a key.
 */

/** The function secrets the key travels as. Names only: the values live in the vault and the platform. */
export const MACHINE_KEY_SECRETS = {
  current: 'HQ_API_TOKEN',
  previous: 'HQ_API_TOKEN_PREVIOUS',
  previousUntil: 'HQ_API_TOKEN_PREVIOUS_UNTIL',
} as const

/**
 * The longest grace window a function will honour: 7 days. A judgement (#512), not a fact: long enough for the slowest
 * holder in the register (a person updating a device by hand), short enough that a mistyped window (a year instead of an
 * hour) cannot keep a retired key alive. The rotation refuses to set a longer one; the functions refuse to honour one.
 */
export const MACHINE_KEY_GRACE_CEILING_MS = 7 * 24 * 60 * 60 * 1000

export interface MachineKeys {
  readonly current: string
  readonly previous: string
  readonly previousUntil: string
}

/** The keys a function holds, from its environment (`Deno.env.get` in a function, a map in a test). */
export const readMachineKeys = (get: (name: string) => string | undefined): MachineKeys => ({
  current: get(MACHINE_KEY_SECRETS.current) ?? '',
  previous: get(MACHINE_KEY_SECRETS.previous) ?? '',
  previousUntil: get(MACHINE_KEY_SECRETS.previousUntil) ?? '',
})

/** Whether the previous key is still inside its window at `now`. Fails closed on anything it cannot read. */
export const previousKeyOpen = (keys: MachineKeys, now: number): boolean => {
  if (keys.previous === '' || keys.current === '') return false
  const until = Date.parse(keys.previousUntil)
  if (!Number.isFinite(until)) return false
  return now < until && until - now <= MACHINE_KEY_GRACE_CEILING_MS
}

const digest = async (value: string): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))

/** Constant time over fixed-width digests: comparing raw strings of different lengths is itself a length oracle. */
const sameDigest = (a: Uint8Array, b: Uint8Array): boolean => {
  let diff = a.length ^ b.length
  for (let i = 0; i < a.length; i += 1) diff |= (a[i] ?? 0) ^ (b[i] ?? 0)
  return diff === 0
}

/**
 * Which key the presented bearer is: 'current', 'previous' (only inside its window), or null. Both comparisons are always
 * made, so the time taken does not say which key a guess was near.
 */
export const machineKeyMatch = async (
  presented: string | null,
  keys: MachineKeys,
  now: number = Date.now(),
): Promise<'current' | 'previous' | null> => {
  if (presented === null || presented === '' || keys.current === '') return null
  const [p, c, o] = await Promise.all([
    digest(presented),
    digest(keys.current),
    digest(keys.previous === '' ? keys.current : keys.previous),
  ])
  const isCurrent = sameDigest(p, c)
  const isPrevious = sameDigest(p, o) && previousKeyOpen(keys, now)
  if (isCurrent) return 'current'
  return isPrevious ? 'previous' : null
}

/** The yes/no every door asks. */
export const machineKeyMatches = async (
  presented: string | null,
  keys: MachineKeys,
  now: number = Date.now(),
): Promise<boolean> => (await machineKeyMatch(presented, keys, now)) !== null
