/*
  #510: openssl's container, written and read a chunk at a time. The chunked output must be byte for byte the one-shot
  output (and so what openssl writes), and reading it in chunks must give the plaintext back and refuse what the
  one-shot reader refuses.
*/
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  openChunksOfOpenSslFormat,
  openOpenSslFormat,
  sealBytesWithOpenSslFormat,
  sealChunksWithOpenSslFormat,
  sealedLength,
} from '../../src/backup/vault-export.ts'

const PASS = 'a-long-test-passphrase-0123456789'
const SALT = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
const bytes = (n: number, seed = 7): Uint8Array => {
  const out = new Uint8Array(n)
  let x = seed
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0
    out[i] = x >>> 24
  }
  return out
}
/** Split into pieces of `size` (a multiple of 16), the last one whatever is left. */
const split = (b: Uint8Array, size: number): Uint8Array[] => {
  const out: Uint8Array[] = []
  for (let at = 0; at < b.length; at += size) out.push(b.subarray(at, at + size))
  return out.length === 0 ? [b] : out
}
const opened = async (sealed: Uint8Array, chunk: number, pass = PASS): Promise<Uint8Array> => {
  const parts: Uint8Array[] = []
  await openChunksOfOpenSslFormat(sealed, pass, (p) => void parts.push(p.slice()), chunk)
  return new Uint8Array(Buffer.concat(parts))
}

describe('R510 the chunked openssl container', () => {
  it('writes exactly what the one-shot seal writes, for every length and every piece size', async () => {
    // each seal derives the key at 600,000 PBKDF2 rounds (~0.2 s), so the grid is kept to the cases that differ
    for (const n of [0, 15, 16, 17, 5003]) {
      const plain = bytes(n, n + 1)
      const oneShot = await sealBytesWithOpenSslFormat(plain, PASS, SALT)
      expect(oneShot.length).toBe(sealedLength(n))
      for (const size of [16, 1024]) {
        const chunked = await sealChunksWithOpenSslFormat(split(plain, size), n, PASS, SALT)
        expect(Buffer.from(chunked).equals(Buffer.from(oneShot)), `n=${n} size=${size}`).toBe(true)
      }
    }
  })

  it('reads back what was sealed in any chunk size, including a body that is an exact multiple of it', async () => {
    // 4095 bytes seal to a 4096-byte body, an exact multiple of the 1024-byte chunk; 16 is the smallest chunk
    for (const n of [0, 16, 4095, 5003]) {
      const plain = bytes(n, n + 3)
      const sealed = await sealBytesWithOpenSslFormat(plain, PASS, SALT)
      for (const chunk of [16, 1024, 1 << 20]) {
        const back = await opened(sealed, chunk)
        expect(Buffer.from(back).equals(Buffer.from(plain)), `n=${n} chunk=${chunk}`).toBe(true)
      }
    }
    const plain = bytes(100)
    const sealed = await sealChunksWithOpenSslFormat([plain], 100, PASS, SALT)
    expect(Buffer.from(await openOpenSslFormat(sealed, PASS)).equals(Buffer.from(plain))).toBe(true)
  })

  it('a wrong passphrase or a damaged last block is refused, as the one-shot reader refuses it', async () => {
    const sealed = await sealBytesWithOpenSslFormat(bytes(40), PASS, SALT)
    await expect(opened(sealed, 1 << 20, `${PASS}x`)).rejects.toThrow()
    const damaged = sealed.slice()
    damaged[damaged.length - 1] = (damaged[damaged.length - 1] as number) ^ 1
    await expect(opened(damaged, 16)).rejects.toThrow()
    await expect(opened(sealed.subarray(0, sealed.length - 3), 16)).rejects.toThrow(/whole number/)
    await expect(opened(new Uint8Array(40), 16)).rejects.toThrow(/salted/)
  })

  it('refuses pieces that do not add up or that break the block chain', async () => {
    const plain = bytes(64)
    await expect(
      sealChunksWithOpenSslFormat([plain.subarray(0, 10), plain.subarray(10)], 64, PASS, SALT),
    ).rejects.toThrow(/whole number of 16-byte blocks/)
    await expect(sealChunksWithOpenSslFormat([plain], 63, PASS, SALT)).rejects.toThrow(/more bytes/)
    await expect(sealChunksWithOpenSslFormat([plain], 65, PASS, SALT)).rejects.toThrow(
      /fewer bytes/,
    )
    await expect(
      sealChunksWithOpenSslFormat([plain, new Uint8Array(1)], 64, PASS, SALT),
    ).rejects.toThrow(/more bytes/)
  })

  it.skipIf(spawnSync('openssl', ['version']).status !== 0)(
    'openssl alone opens a chunked seal',
    async () => {
      const plain = bytes(70_000)
      const sealed = await sealChunksWithOpenSslFormat(split(plain, 4096), plain.length, PASS)
      const dir = mkdtempSync(join(tmpdir(), 'r510c-'))
      try {
        writeFileSync(join(dir, 'b.enc'), sealed)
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
          join(dir, 'plain'),
          '-pass',
          `file:${join(dir, 'pass')}`,
        ])
        expect(r.status, String(r.stderr)).toBe(0)
        expect(Buffer.from(readFileSync(join(dir, 'plain'))).equals(Buffer.from(plain))).toBe(true)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )
})
