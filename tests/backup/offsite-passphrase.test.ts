/*
  #510: the off-project copy is sealed with a passphrase in openssl's own container, so the owner opens it with openssl
  alone. These run the real sealing and, where openssl is installed, the real openssl.
*/
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Manifest } from '../../src/backup/manifest.ts'
import {
  openOffsite,
  PassphraseDecryptor,
  PassphraseEncryptor,
  sealForOffsite,
  unpackBundle,
} from '../../src/backup/offsite.ts'
import { checksum } from '../../src/backup/portable.ts'

const P = 'run-bbbbbbbb-0000-4000-8000-000000000000'
const PASS = 'a-long-test-passphrase-0123456789'
const CANARY = 'PLAINTEXT-CANARY-ROW-VALUE'
const META = { created_at: '2026-12-07T12:00:00Z', source: 'a-label', prefix: P }
const gz = async (text: string): Promise<Uint8Array> =>
  new Uint8Array(
    await new Response(
      new Blob([text]).stream().pipeThrough(new CompressionStream('gzip')),
    ).arrayBuffer(),
  )
const archive = async () => {
  const table = await gz(`{"table":"public.t","rows":[{"id": 1, "v": "${CANARY}"}]}`)
  const manifest: Manifest = {
    row_counts: { 'public.t': 1 },
    tables: 1,
    rows: 1,
    objects: { [`${P}/public.t.json.gz`]: { sha256: await checksum(table), bytes: table.length } },
  }
  return [
    { name: `${P}/public.t.json.gz`, bytes: table },
    { name: `${P}/manifest.json.gz`, bytes: await gz(JSON.stringify(manifest)) },
  ]
}
const hasOpenssl = spawnSync('openssl', ['version']).status === 0

describe('R510 the passphrase seal', () => {
  it('seals, opens and verifies against its own manifest', async () => {
    const sealed = await sealForOffsite(await archive(), META, new PassphraseEncryptor(PASS))
    expect(sealed.encryptedWith).toBe('openssl-aes-256-cbc-pbkdf2')
    expect(new TextDecoder().decode(sealed.bytes.slice(0, 8))).toBe('Salted__')
    const opened = await openOffsite(sealed.bytes, new PassphraseDecryptor(PASS))
    expect(opened.verdict.ok).toBe(true)
  })

  it('carries none of the plaintext', async () => {
    const sealed = await sealForOffsite(await archive(), META, new PassphraseEncryptor(PASS))
    expect(Buffer.from(sealed.bytes).includes(Buffer.from(CANARY))).toBe(false)
    expect(Buffer.from(sealed.bytes).includes(Buffer.from('AITHQBK1'))).toBe(false)
  })

  it('a wrong passphrase does not open it', async () => {
    const sealed = await sealForOffsite(await archive(), META, new PassphraseEncryptor(PASS))
    await expect(openOffsite(sealed.bytes, new PassphraseDecryptor(`${PASS}x`))).rejects.toThrow()
  })

  it('refuses a short passphrase', () => {
    expect(() => new PassphraseEncryptor('short')).toThrow(/under 24/)
  })

  it.skipIf(!hasOpenssl)(
    'openssl alone opens it, and what it gives back is the bundle',
    async () => {
      const sealed = await sealForOffsite(await archive(), META, new PassphraseEncryptor(PASS))
      const dir = mkdtempSync(join(tmpdir(), 'r510-'))
      try {
        writeFileSync(join(dir, 'b.enc'), sealed.bytes)
        writeFileSync(join(dir, 'pass'), PASS)
        const r = spawnSync('openssl', [
          'enc',
          '-d',
          '-aes-256-cbc',
          '-pbkdf2',
          '-iter',
          '600000',
          '-md',
          'sha256',
          '-in',
          join(dir, 'b.enc'),
          '-out',
          join(dir, 'bundle'),
          '-pass',
          `file:${join(dir, 'pass')}`,
        ])
        expect(r.status, String(r.stderr)).toBe(0)
        const plain = new Uint8Array(readFileSync(join(dir, 'bundle')))
        expect(await checksum(plain)).toBe(sealed.plaintextSha256)
        const { header } = await unpackBundle(plain)
        expect(header.prefix).toBe(P)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )
})
