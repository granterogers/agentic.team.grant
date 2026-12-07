/**
 * Write project-wide function secrets ONLY when their value changed (#370 items 5 and 10).
 *
 * Function secrets are project-wide: a deploy that re-posts `HQ_API_TOKEN` or an origin allow-list on every run
 * rewrites what EVERY function reads, as a side effect of deploying one of them. While the value is equal that is
 * harmless; the day it differs it is a silent change to production authorisation (a sign-in or voice boundary moved by
 * an unrelated deploy). This reads the secrets the platform lists, compares each wanted value's SHA-256 with the digest
 * listed beside its name, posts only the ones that differ, and returns their NAMES, so the deploy says out loud which
 * boundary it moved.
 *
 * Fail-safe direction: when the listing cannot be read, or its digest is in a shape this does not recognise, nothing
 * compares equal and every wanted secret is written, which is exactly what the scripts did before. A secret is skipped
 * only when the platform's digest equals the SHA-256 of the value being written. No value or digest is ever printed or
 * returned.
 */
import { createHash } from 'node:crypto'

export interface FunctionSecret {
  readonly name: string
  readonly value: string
}

export interface SecretsOutcome {
  /** The HTTP status of the write, or 0 when nothing needed writing. */
  readonly status: number
  readonly ok: boolean
  readonly written: readonly string[]
  readonly unchanged: readonly string[]
}

const sha256 = (v: string): string => createHash('sha256').update(v).digest('hex')

export const setFunctionSecrets = async (
  api: string,
  token: string,
  wanted: readonly FunctionSecret[],
  fetchFn: typeof fetch = fetch,
): Promise<SecretsOutcome> => {
  const auth = { Authorization: `Bearer ${token}` }
  const held = new Map<string, string>()
  try {
    const listed = await fetchFn(`${api}/secrets`, { headers: auth })
    if (listed.ok) {
      const rows = (await listed.json()) as unknown
      if (Array.isArray(rows))
        for (const r of rows as { name?: unknown; value?: unknown }[])
          if (typeof r.name === 'string' && typeof r.value === 'string')
            held.set(r.name, r.value.trim().toLowerCase())
    }
  } catch {
    held.clear()
  }
  const changed = wanted.filter((s) => held.get(s.name) !== sha256(s.value))
  const unchanged = wanted.filter((s) => !changed.includes(s)).map((s) => s.name)
  if (changed.length === 0) return { status: 0, ok: true, written: [], unchanged }
  const res = await fetchFn(`${api}/secrets`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify(changed),
  })
  return { status: res.status, ok: res.ok, written: changed.map((s) => s.name), unchanged }
}

/** One line for the deploy log: names only. */
export const describeSecrets = (o: SecretsOutcome): string =>
  `function secrets: ${
    o.written.length === 0
      ? 'none needed writing'
      : `wrote ${o.written.join(', ')} (http ${String(o.status)}) because the value differed`
  }${o.unchanged.length === 0 ? '' : `; unchanged, not written: ${o.unchanged.join(', ')}`}`
