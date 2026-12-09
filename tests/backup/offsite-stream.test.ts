/*
  #510: the weekly copy packed and sealed piece by piece, releasing each file as it goes, and verified piece by piece
  without a second plaintext. Same file as the in-memory path; same refusals.
*/
import { describe, expect, it } from 'vitest'
import type { Manifest } from '../../src/backup/manifest.ts'
import {
  type BundleEntry,
  packBundle,
  sealForOffsiteReleasing,
  verifySealedOffsite,
} from '../../src/backup/offsite.ts'
import { checksum } from '../../src/backup/portable.ts'
import { openOpenSslFormat, sealBytesWithOpenSslFormat } from '../../src/backup/vault-export.ts'

const P = 'run-dddddddd-0000-4000-8000-000000000000'
const PASS = 'a-long-test-passphrase-0123456789'
const META = { created_at: '2026-12-09T12:00:00Z', source: 'a-label', prefix: P }
const gz = async (text: string): Promise<Uint8Array> =>
  new Uint8Array(
    await new Response(
      new Blob([text]).stream().pipeThrough(new CompressionStream('gzip')),
    ).arrayBuffer(),
  )
const fill = (n: number, seed: number): Uint8Array => {
  const out = new Uint8Array(n)
  let x = seed
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0
    out[i] = x >>> 24
  }
  return out
}

/** Four tables: one larger than a 1 MiB piece, one empty, two small; and a manifest vouching for them. */
const archive = async (tamper?: string): Promise<BundleEntry[]> => {
  const tables: [string, Uint8Array][] = [
    ['public.big', fill(2_500_000, 1)],
    ['public.empty', new Uint8Array(0)],
    ['public.a', fill(777, 2)],
    ['public.b', fill(1_048_576, 3)],
  ]
  const objects: Record<string, { sha256: string; bytes: number }> = {}
  const row_counts: Record<string, number> = {}
  for (const [t, b] of tables) {
    objects[`${P}/${t}.json.gz`] = {
      sha256: t === tamper ? '0'.repeat(64) : await checksum(b),
      bytes: b.length,
    }
    row_counts[t] = 1
  }
  const manifest: Manifest = { row_counts, tables: tables.length, rows: tables.length, objects }
  return [
    ...tables.map(([t, b]) => ({ name: `${P}/${t}.json.gz`, bytes: b })),
    { name: `${P}/manifest.json.gz`, bytes: await gz(JSON.stringify(manifest)) },
  ]
}

describe('R510 the releasing seal and the streaming check', () => {
  it('seals the same bundle the in-memory packer writes, empties what it was given, and verifies', async () => {
    const entries = await archive()
    const reference = await packBundle(await archive(), META)
    const sealed = await sealForOffsiteReleasing(entries, META, PASS)
    expect(entries).toHaveLength(0)
    expect(sealed.files).toBe(5)
    expect(new TextDecoder().decode(sealed.bytes.slice(0, 8))).toBe('Salted__')
    expect(sealed.plaintextBytes).toBe(reference.length)
    expect(sealed.plaintextSha256).toBe(await checksum(reference))
    // the one-shot reader (and so openssl) opens it to that same bundle
    expect(await checksum(await openOpenSslFormat(sealed.bytes, PASS))).toBe(
      await checksum(reference),
    )
    const check = await verifySealedOffsite(sealed.bytes, PASS)
    expect(check.verdict.ok).toBe(true)
    expect(check.header.prefix).toBe(P)
    expect(check.plaintextSha256).toBe(sealed.plaintextSha256)
    expect(check.plaintextBytes).toBe(sealed.plaintextBytes)
  })

  it('a manifest that disagrees with an object gives a failing verdict', async () => {
    const sealed = await sealForOffsiteReleasing(await archive('public.a'), META, PASS)
    const check = await verifySealedOffsite(sealed.bytes, PASS)
    expect(check.verdict.ok).toBe(false)
    expect(check.verdict.errors.join(' ')).toMatch(/public\.a/)
  })

  it('refuses a wrong passphrase and a byte flipped anywhere in the sealed copy', async () => {
    const sealed = await sealForOffsiteReleasing(await archive(), META, PASS)
    await expect(verifySealedOffsite(sealed.bytes, `${PASS}x`)).rejects.toThrow()
    const n = sealed.bytes.length
    for (const at of [40, 2_000_000, n - 600_000, n - 20, n - 1]) {
      const bad = sealed.bytes.slice()
      bad[at] = (bad[at] as number) ^ 0x40
      await expect(verifySealedOffsite(bad, PASS), `byte ${at}`).rejects.toThrow()
    }
  })

  it('refuses a truncated bundle, trailing bytes and a bad magic, sealed correctly', async () => {
    const plain = await packBundle(await archive(), META)
    const seal = (b: Uint8Array) => sealBytesWithOpenSslFormat(b, PASS)
    await expect(
      verifySealedOffsite(await seal(plain.subarray(0, plain.length - 9)), PASS),
    ).rejects.toThrow(/truncated/)
    const longer = new Uint8Array(plain.length + 5)
    longer.set(plain)
    await expect(verifySealedOffsite(await seal(longer), PASS)).rejects.toThrow(/does not account/)
    const wrong = plain.slice()
    wrong[0] = 0
    await expect(verifySealedOffsite(await seal(wrong), PASS)).rejects.toThrow(/bad magic/)
    await expect(verifySealedOffsite(await seal(plain.subarray(0, 6)), PASS)).rejects.toThrow(
      /bad magic/,
    )
  })

  it('refuses a short passphrase and a bundle without its manifest', async () => {
    await expect(sealForOffsiteReleasing(await archive(), META, 'short')).rejects.toThrow(
      /under 24/,
    )
    const noManifest = (await archive()).filter((e) => !e.name.endsWith('manifest.json.gz'))
    await expect(sealForOffsiteReleasing(noManifest, META, PASS)).rejects.toThrow(/manifest/)
  })
})
