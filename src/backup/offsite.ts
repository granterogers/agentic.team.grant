/**
 * The pure half of an OFF-PROJECT backup (G-2 of the 6 October 2026 audit).
 *
 * The folder backup lives in the SAME Supabase project it protects, so losing the project (or filling its storage, which
 * G-1 shows is close) loses the only copy. An off-failure-domain copy needs three things this file provides without
 * touching any service:
 *
 *   1. PACKAGING: the folder (every table object, its checksum, the manifest) as ONE file with a header that vouches for
 *      every byte in it, so a corrupted or truncated bundle is refused rather than half restored;
 *   2. ENCRYPTION behind an interface, with no unencrypted path: `sealForOffsite` cannot be called without an
 *      `Encryptor`, and the two implementations here encrypt to a PUBLIC recipient only. The machine that seals holds no
 *      key that can open it; the identity that can is held off-project by a person (docs/ops/restore-procedure.md);
 *   3. VERIFICATION of a bundle against its own manifest before it is trusted (`verifyBundle`).
 *
 * What is NOT here: any upload. Moving the sealed bundle to a user-owned free store (Cloudflare R2, Backblaze B2, a disk
 * the owner keeps) is a deliberate, separately approved step with its own credential; the candidates and their limits are
 * in the document, marked UNVERIFIED where they cannot be checked offline.
 *
 * Nothing here is secret-bearing: a bundle is encrypted data, a recipient is a public key, and both implementations
 * refuse a recipient that looks like a private key.
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { type Manifest, type ObservedObject, type Verdict, verifyArchive } from './manifest.ts'
import { checksum } from './portable.ts'
import {
  openChunksOfOpenSslFormat,
  openOpenSslFormat,
  sealBytesWithOpenSslFormat,
  sealChunksWithOpenSslFormat,
} from './vault-export.ts'

const MAGIC = new TextEncoder().encode('AITHQBK1')

export interface BundleMeta {
  readonly created_at: string
  /** Which project the bundle came from. A label for a person, never a credential. */
  readonly source: string
  /** The run folder inside the bundle (`run-<uuid>`). */
  readonly prefix: string
}

export interface BundleEntry {
  readonly name: string
  readonly bytes: Uint8Array
}

interface HeaderEntry {
  readonly name: string
  readonly offset: number
  readonly length: number
  readonly sha256: string
}

export interface BundleHeader extends BundleMeta {
  readonly v: 1
  readonly manifest_sha256: string
  readonly entries: readonly HeaderEntry[]
}

/** A name a bundle may carry: relative, no traversal, no empty or dot segments, no backslash or NUL. */
export const safeEntryName = (name: string): boolean =>
  name !== '' &&
  !name.startsWith('/') &&
  !name.includes('\\') &&
  !name.includes('\0') &&
  name.split('/').every((s) => s !== '' && s !== '.' && s !== '..')

const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

/**
 * The bundle's layout without its payload: the entries in packing order, and the prefix (magic, header length, header)
 * that goes before them. One place, so the in-memory and the streaming packers cannot write different bundles.
 */
function layoutBundle(
  entries: readonly BundleEntry[],
  meta: BundleMeta,
): { prefix: Uint8Array; ordered: BundleEntry[]; payload: number } {
  const seen = new Set<string>()
  const header: HeaderEntry[] = []
  let offset = 0
  const ordered = [...entries].sort((a, b) => (a.name < b.name ? -1 : 1))
  for (const e of ordered) {
    if (!safeEntryName(e.name))
      throw new Error(`refusing to pack an unsafe name: ${JSON.stringify(e.name)}`)
    if (seen.has(e.name)) throw new Error(`refusing to pack ${e.name} twice`)
    seen.add(e.name)
    header.push({ name: e.name, offset, length: e.bytes.length, sha256: sha256Hex(e.bytes) })
    offset += e.bytes.length
  }
  const manifestEntry = header.find((h) => h.name === `${meta.prefix}/manifest.json.gz`)
  if (manifestEntry === undefined)
    throw new Error(
      "a bundle must contain the run's manifest: without it nothing can vouch for the rest",
    )
  const head = new TextEncoder().encode(
    JSON.stringify({
      v: 1,
      ...meta,
      manifest_sha256: manifestEntry.sha256,
      entries: header,
    } satisfies BundleHeader),
  )
  const prefix = new Uint8Array(MAGIC.length + 4 + head.length)
  prefix.set(MAGIC, 0)
  new DataView(prefix.buffer).setUint32(MAGIC.length, head.length, false)
  prefix.set(head, MAGIC.length + 4)
  return { prefix, ordered, payload: offset }
}

export async function packBundle(
  entries: readonly BundleEntry[],
  meta: BundleMeta,
): Promise<Uint8Array> {
  const { prefix, ordered, payload } = layoutBundle(entries, meta)
  const out = new Uint8Array(prefix.length + payload)
  out.set(prefix, 0)
  let at = prefix.length
  for (const e of ordered) {
    out.set(e.bytes, at)
    at += e.bytes.length
  }
  return out
}

/**
 * Parse a bundle header and check what can be checked from it alone: version, safe names, no name twice, whole
 * non-negative offsets and lengths, entries laid end to end with no overlap and no gap. Shared by both readers.
 */
function parseHeader(head: Uint8Array): BundleHeader {
  let header: BundleHeader
  try {
    header = JSON.parse(new TextDecoder().decode(head)) as BundleHeader
  } catch {
    throw new Error('bundle header is not valid JSON')
  }
  if (header.v !== 1 || !Array.isArray(header.entries)) throw new Error('unknown bundle version')
  const names = new Set<string>()
  let end = 0
  for (const h of header.entries) {
    if (!safeEntryName(h.name))
      throw new Error(`bundle names an unsafe path: ${JSON.stringify(h.name)}`)
    if (names.has(h.name)) throw new Error(`bundle lists ${h.name} twice`)
    names.add(h.name)
    if (
      !Number.isInteger(h.offset) ||
      !Number.isInteger(h.length) ||
      h.offset < 0 ||
      h.length < 0
    ) {
      throw new Error(`${h.name}: bad offset or length`)
    }
    if (h.offset !== end) throw new Error(`${h.name}: entries overlap or leave a gap`)
    end = h.offset + h.length
  }
  return header
}

/** Open a bundle and verify every byte against the header. Throws on anything that does not add up. */
export async function unpackBundle(
  bytes: Uint8Array,
): Promise<{ header: BundleHeader; entries: Map<string, Uint8Array> }> {
  if (bytes.length < MAGIC.length + 4 || !MAGIC.every((b, i) => bytes[i] === b)) {
    throw new Error('not a backup bundle: bad magic')
  }
  const headLen = new DataView(bytes.buffer, bytes.byteOffset).getUint32(MAGIC.length, false)
  const start = MAGIC.length + 4
  if (headLen === 0 || start + headLen > bytes.length) throw new Error('bundle header is truncated')
  const header = parseHeader(bytes.subarray(start, start + headLen))
  const base = start + headLen
  const payload = bytes.length - base
  const entries = new Map<string, Uint8Array>()
  let end = 0
  for (const h of header.entries) {
    if (entries.has(h.name)) throw new Error(`bundle lists ${h.name} twice`)
    if (h.offset + h.length > payload) throw new Error(`${h.name}: the bundle is truncated`)
    const slice = bytes.slice(base + h.offset, base + h.offset + h.length)
    if ((await checksum(slice)) !== h.sha256) throw new Error(`${h.name}: checksum mismatch`)
    entries.set(h.name, slice)
    end = h.offset + h.length
  }
  if (end !== payload) throw new Error('the bundle carries bytes its header does not account for')
  const manifest = entries.get(`${header.prefix}/manifest.json.gz`)
  if (manifest === undefined || (await checksum(manifest)) !== header.manifest_sha256) {
    throw new Error("the bundle's manifest is missing or is not the one the header names")
  }
  return { header, entries }
}

/** A bundle is trusted only after its own manifest agrees with its own contents. */
export async function verifyBundle(
  header: BundleHeader,
  entries: ReadonlyMap<string, Uint8Array>,
  manifest: Manifest,
): Promise<Verdict> {
  const observed = new Map<string, ObservedObject>()
  for (const [name, bytes] of entries)
    observed.set(name, { sha256: await checksum(bytes), bytes: bytes.length })
  return verifyArchive(manifest, header.prefix, observed)
}

// ---------------------------------------------------------------------------------------------------- encryption

export interface Encryptor {
  readonly name: string
  encrypt(plain: Uint8Array): Promise<Uint8Array>
}
export interface Decryptor {
  readonly name: string
  decrypt(cipher: Uint8Array): Promise<Uint8Array>
}

/** Run a program with bytes on stdin. Injected so the argument lists can be asserted without the program. */
export type Run = (cmd: string, args: readonly string[], stdin: Uint8Array) => Promise<Uint8Array>

export const runProgram: Run = (cmd, args, stdin) =>
  new Promise((resolve, reject) => {
    const child = spawn(cmd, [...args], { stdio: ['pipe', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout.on('data', (d: Buffer) => out.push(d))
    child.stderr.on('data', (d: Buffer) => err.push(d))
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve(new Uint8Array(Buffer.concat(out)))
      else
        reject(
          new Error(
            `${cmd} exited ${String(code)}: ${Buffer.concat(err).toString('utf8').slice(0, 200)}`,
          ),
        )
    })
    child.stdin.end(Buffer.from(stdin))
  })

const AGE_PUBLIC = /^age1[0-9a-z]{50,}$/

/** Encrypts to an age PUBLIC recipient. The private identity is never needed here, never accepted, never logged. */
export class AgeEncryptor implements Encryptor {
  readonly name = 'age'
  constructor(
    private readonly recipient: string,
    private readonly run: Run = runProgram,
  ) {
    if (/AGE-SECRET-KEY-/i.test(recipient)) {
      throw new Error(
        'that is an age PRIVATE key. Refusing it: only a public recipient (age1...) may be given to the sealing side.',
      )
    }
    if (!AGE_PUBLIC.test(recipient))
      throw new Error('the recipient is not an age public key (age1...)')
  }
  encrypt(plain: Uint8Array): Promise<Uint8Array> {
    return this.run('age', ['--recipient', this.recipient], plain)
  }
}

/** Decrypts with an identity FILE kept off-project, on the machine of the person restoring. */
export class AgeDecryptor implements Decryptor {
  readonly name = 'age'
  constructor(
    private readonly identityFile: string,
    private readonly run: Run = runProgram,
  ) {
    if (identityFile === '' || /AGE-SECRET-KEY-/i.test(identityFile)) {
      throw new Error('give the PATH of the identity file, never the key itself')
    }
  }
  decrypt(cipher: Uint8Array): Promise<Uint8Array> {
    return this.run('age', ['--decrypt', '--identity', this.identityFile], cipher)
  }
}

/** GnuPG, to a recipient already present in the keyring as a public key. */
export class GpgEncryptor implements Encryptor {
  readonly name = 'gpg'
  constructor(
    private readonly recipient: string,
    private readonly homedir: string | null = null,
    private readonly run: Run = runProgram,
  ) {
    if (!/^[0-9A-Fa-f]{16,40}$|^[^\s@]+@[^\s@]+$/.test(recipient)) {
      throw new Error(
        'the gpg recipient must be a key fingerprint or an email address that names a PUBLIC key in the keyring',
      )
    }
  }
  encrypt(plain: Uint8Array): Promise<Uint8Array> {
    return this.run(
      'gpg',
      [
        ...(this.homedir === null ? [] : ['--homedir', this.homedir]),
        '--batch',
        '--yes',
        '--trust-model',
        'always',
        '--encrypt',
        '--recipient',
        this.recipient,
      ],
      plain,
    )
  }
}

export class GpgDecryptor implements Decryptor {
  readonly name = 'gpg'
  constructor(
    private readonly homedir: string | null = null,
    private readonly run: Run = runProgram,
  ) {}
  decrypt(cipher: Uint8Array): Promise<Uint8Array> {
    return this.run(
      'gpg',
      [...(this.homedir === null ? [] : ['--homedir', this.homedir]), '--batch', '--decrypt'],
      cipher,
    )
  }
}

/*
  A PASSPHRASE, IN OPENSSL'S OWN CONTAINER (#510, ADR-0084).

  The copy that goes to the owner's Google Drive is sealed in Web Crypto, because the worker that makes it runs where no
  program can be started (no `age`, no `gpg`). The container is `openssl enc -aes-256-cbc -pbkdf2 -iter 600000`, so the
  person holding the passphrase opens it on any machine with openssl, without this repository or this project:

    openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -in team-hq-backup-<date>.bundle.enc -out bundle

  Unlike the age path this is symmetric: the sealing side holds the passphrase, in the vault beside every other
  credential the office holds. ADR-0084 records why that is acceptable here (whoever reads the vault already holds the
  live database's service key, so the passphrase gives them nothing more) and what the age path still offers.
*/
export class PassphraseEncryptor implements Encryptor {
  readonly name = 'openssl-aes-256-cbc-pbkdf2'
  constructor(private readonly passphrase: string) {
    if (passphrase.length < 24) throw new Error('refusing a passphrase under 24 characters')
  }
  encrypt(plain: Uint8Array): Promise<Uint8Array> {
    return sealBytesWithOpenSslFormat(plain, this.passphrase)
  }
}

export class PassphraseDecryptor implements Decryptor {
  readonly name = 'openssl-aes-256-cbc-pbkdf2'
  constructor(private readonly passphrase: string) {}
  decrypt(cipher: Uint8Array): Promise<Uint8Array> {
    return openOpenSslFormat(cipher, this.passphrase)
  }
}

export interface Sealed {
  readonly bytes: Uint8Array
  readonly sha256: string
  readonly plaintextSha256: string
  readonly plaintextBytes: number
  readonly encryptedWith: string
}

/**
 * Package and encrypt. There is no overload without an encryptor and no flag to skip it: an off-project copy that is
 * readable by whoever holds the bucket would put every login and every document where the backup was kept to avoid it.
 */
export async function sealForOffsite(
  entries: readonly BundleEntry[],
  meta: BundleMeta,
  encryptor: Encryptor,
): Promise<Sealed> {
  const plain = await packBundle(entries, meta)
  const cipher = await encryptor.encrypt(plain)
  if (cipher.length === 0) throw new Error('the encryptor returned nothing')
  // a cheap tripwire against an encryptor that passes its input through: the bundle begins with a known magic
  if (MAGIC.every((b, i) => cipher[i] === b))
    throw new Error(
      'the "encrypted" bytes begin with the plaintext magic: the encryptor did nothing',
    )
  return {
    bytes: cipher,
    sha256: await checksum(cipher),
    plaintextSha256: await checksum(plain),
    plaintextBytes: plain.length,
    encryptedWith: encryptor.name,
  }
}

/** Decrypt, unpack and verify against the bundle's own manifest. Returns the verdict, never a partial bundle. */
export async function openOffsite(
  cipher: Uint8Array,
  decryptor: Decryptor,
): Promise<{
  header: BundleHeader
  entries: Map<string, Uint8Array>
  verdict: Verdict
  manifest: Manifest
}> {
  const plain = await decryptor.decrypt(cipher)
  const { header, entries } = await unpackBundle(plain)
  const manifestBytes = entries.get(`${header.prefix}/manifest.json.gz`) as Uint8Array
  const stream = new Blob([manifestBytes as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'))
  const manifest = JSON.parse(await new Response(stream).text()) as Manifest
  return { header, entries, manifest, verdict: await verifyBundle(header, entries, manifest) }
}

/*
  THE WEEKLY COPY, WITHOUT HOLDING IT FOUR TIMES (#510).

  `sealForOffsite` then `openOffsite` hold, at their worst, the downloaded files, the packed bundle, the sealed copy,
  Web Crypto's copies of each, the decrypted bundle and every entry sliced out of it: about four to five times the
  backup. Measured on a 60 MB run that is about 230 MB of buffers, against an edge worker's 256 MB.

  The pair below gives the same file and the same proof with the backup held about twice:
  - `sealForOffsiteReleasing` packs and seals in 1 MiB pieces straight into the one buffer that will be uploaded, and
    lets go of each downloaded file as soon as its bytes are sealed (it empties the array it is given);
  - `verifySealedOffsite` decrypts that buffer in pieces and checks every byte as it passes: every entry against the
    header's checksum, the header's manifest checksum, the manifest against every object, and the SHA-256 of the whole
    decrypted plaintext against the one taken while packing. Only the manifest (a few kilobytes) is kept.
  So the proof is still "the bytes that will be uploaded decrypt to exactly what was packed, and what was packed
  verifies against its own manifest", without a second plaintext.
*/

const PIECE = 1 << 20

export interface SealedForOffsite extends Sealed {
  /** How many files went in. */
  readonly files: number
}

/**
 * Pack and seal with the passphrase, piece by piece. CONSUMES `entries`: the array is emptied, and each file's bytes are
 * released once sealed, so a caller must not keep its own reference to them if the memory is to come back.
 */
export async function sealForOffsiteReleasing(
  entries: BundleEntry[],
  meta: BundleMeta,
  passphrase: string,
): Promise<SealedForOffsite> {
  if (passphrase.length < 24) throw new Error('refusing a passphrase under 24 characters')
  const { prefix, ordered, payload } = layoutBundle(entries, meta)
  entries.length = 0
  const files = ordered.length
  const slots: (Uint8Array | undefined)[] = [prefix, ...ordered.map((e) => e.bytes)]
  ordered.length = 0
  const plainLength = prefix.length + payload
  const plainHash = createHash('sha256')
  async function* pieces(): AsyncGenerator<Uint8Array> {
    const buf = new Uint8Array(PIECE)
    let fill = 0
    for (let i = 0; i < slots.length; i++) {
      const src = slots[i] as Uint8Array
      slots[i] = undefined
      plainHash.update(src)
      let at = 0
      while (at < src.length) {
        const n = Math.min(PIECE - fill, src.length - at)
        buf.set(src.subarray(at, at + n), fill)
        fill += n
        at += n
        if (fill === PIECE) {
          yield buf
          fill = 0
        }
      }
    }
    yield buf.subarray(0, fill)
  }
  const bytes = await sealChunksWithOpenSslFormat(pieces(), plainLength, passphrase)
  if (MAGIC.every((b, i) => bytes[i] === b))
    throw new Error(
      'the "encrypted" bytes begin with the plaintext magic: the encryptor did nothing',
    )
  return {
    bytes,
    sha256: sha256Hex(bytes),
    plaintextSha256: plainHash.digest('hex'),
    plaintextBytes: plainLength,
    encryptedWith: 'openssl-aes-256-cbc-pbkdf2',
    files,
  }
}

export interface OffsiteCheck {
  readonly header: BundleHeader
  readonly manifest: Manifest
  readonly verdict: Verdict
  /** The SHA-256 and length of everything the sealed copy decrypted to: compare with what was packed. */
  readonly plaintextSha256: string
  readonly plaintextBytes: number
}

/**
 * Decrypt a sealed copy in pieces and verify it as `openOffsite` does, keeping only the manifest. Throws on a wrong
 * passphrase, a damaged container, or a bundle whose bytes do not add up; returns the manifest's verdict otherwise.
 */
export async function verifySealedOffsite(
  sealed: Uint8Array,
  passphrase: string,
): Promise<OffsiteCheck> {
  const whole = createHash('sha256')
  let total = 0
  const lead = new Uint8Array(MAGIC.length + 4)
  let leadFill = 0
  let head: Uint8Array | null = null
  let headFill = 0
  let header: BundleHeader | null = null
  let index = 0
  let remaining = 0
  let hasher: ReturnType<typeof createHash> | null = null
  let manifestParts: Uint8Array[] | null = null
  let manifestBytes: Uint8Array | null = null
  const observed = new Map<string, ObservedObject>()

  const close = (h: HeaderEntry): void => {
    const sha = (hasher as ReturnType<typeof createHash>).digest('hex')
    if (sha !== h.sha256) throw new Error(`${h.name}: checksum mismatch`)
    observed.set(h.name, { sha256: sha, bytes: h.length })
    if (manifestParts !== null) {
      manifestBytes = new Uint8Array(h.length)
      let at = 0
      for (const p of manifestParts) {
        manifestBytes.set(p, at)
        at += p.length
      }
      manifestParts = null
    }
  }
  /** Begin entry `index`, closing at once any that are empty. */
  const open = (hd: BundleHeader): void => {
    while (index < hd.entries.length) {
      const h = hd.entries[index] as HeaderEntry
      hasher = createHash('sha256')
      remaining = h.length
      manifestParts = h.name === `${hd.prefix}/manifest.json.gz` ? [] : null
      if (remaining > 0) return
      close(h)
      index++
    }
  }
  const take = (piece: Uint8Array): void => {
    whole.update(piece)
    total += piece.length
    let at = 0
    while (at < piece.length) {
      if (leadFill < lead.length) {
        const n = Math.min(lead.length - leadFill, piece.length - at)
        lead.set(piece.subarray(at, at + n), leadFill)
        leadFill += n
        at += n
        if (leadFill === lead.length) {
          if (!MAGIC.every((b, i) => lead[i] === b))
            throw new Error('not a backup bundle: bad magic')
          const len = new DataView(lead.buffer).getUint32(MAGIC.length, false)
          if (len === 0 || lead.length + len > sealed.length)
            throw new Error('bundle header is truncated')
          head = new Uint8Array(len)
        }
        continue
      }
      if (header === null) {
        const h = head as Uint8Array
        const n = Math.min(h.length - headFill, piece.length - at)
        h.set(piece.subarray(at, at + n), headFill)
        headFill += n
        at += n
        if (headFill === h.length) {
          header = parseHeader(h)
          head = null
          open(header)
        }
        continue
      }
      const hd: BundleHeader = header
      if (index >= hd.entries.length)
        throw new Error('the bundle carries bytes its header does not account for')
      const n = Math.min(remaining, piece.length - at)
      const part = piece.subarray(at, at + n)
      ;(hasher as ReturnType<typeof createHash>).update(part)
      if (manifestParts !== null) manifestParts.push(part.slice())
      remaining -= n
      at += n
      if (remaining === 0) {
        close(hd.entries[index] as HeaderEntry)
        index++
        open(hd)
      }
    }
  }

  await openChunksOfOpenSslFormat(sealed, passphrase, take, PIECE)

  if (leadFill < lead.length) throw new Error('not a backup bundle: bad magic')
  if (header === null) throw new Error('bundle header is truncated')
  const hd: BundleHeader = header
  if (index < hd.entries.length)
    throw new Error(`${(hd.entries[index] as HeaderEntry).name}: the bundle is truncated`)
  const mf = manifestBytes as Uint8Array | null
  if (mf === null || observed.get(`${hd.prefix}/manifest.json.gz`)?.sha256 !== hd.manifest_sha256) {
    throw new Error("the bundle's manifest is missing or is not the one the header names")
  }
  const stream = new Blob([mf as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'))
  const manifest = JSON.parse(await new Response(stream).text()) as Manifest
  return {
    header: hd,
    manifest,
    verdict: verifyArchive(manifest, hd.prefix, observed),
    plaintextSha256: whole.digest('hex'),
    plaintextBytes: total,
  }
}
