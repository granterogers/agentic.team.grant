/**
 * The credentials half of §16, in a form that runs anywhere.
 *
 * The database backup (`portable.ts`) deliberately excludes the vault: a
 * portable file full of decryptable secrets is a worse problem than the one it
 * solves. So a restore gives a working database with an empty vault, and this
 * is the file that refills it.
 *
 * `scripts/vault/export.ts` has done this since 2026-09-06 and does it well.
 * It also shells out to `openssl` and writes to `os.tmpdir()`, so it cannot run
 * in the worker — which is why `vault-export` has been a seeded, disabled duty
 * and the export has run "when someone remembers".
 *
 * ## Why this reproduces openssl's format rather than choosing a better one
 *
 * AES-GCM would be the obvious choice for new code and it is the wrong one
 * here. This file exists for the morning when the Supabase project is gone,
 * and on that morning the only thing that should stand between Grant and his
 * credentials is a command he can find in a message:
 *
 *     openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -salt \
 *       -in ai-team-hq-vault-….json.enc -out vault.json -pass pass:THE-PASSPHRASE
 *
 * A bespoke format needs a bespoke decrypter, and a bespoke decrypter lives in
 * the repository that may also be gone. So: the `Salted__` container, PBKDF2
 * over SHA-256 at 600,000 iterations, AES-256-CBC — byte for byte what
 * `openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt` produces, built out of
 * `crypto.subtle`, which Deno and Node both have.
 *
 * `tests/backup/vault-export.test.ts` decrypts its output with the real
 * `openssl` binary. Claiming compatibility without that test would be claiming
 * the one property the file exists for.
 */

/** openssl's magic prefix, then eight bytes of salt. */
const SALTED = new TextEncoder().encode('Salted__')

/** What openssl's `-pbkdf2` defaults to when `-md` is not given. */
const ITERATIONS = 600_000

export interface SealedVault {
  readonly filename: string
  readonly bytes: Uint8Array
  readonly passphrase: string
  readonly items: number
}

/**
 * Derive the key and IV exactly as openssl does.
 *
 * One PBKDF2 call for 48 bytes, split 32/16 — not two calls, which is the
 * mistake that produces a file openssl accepts the password for and then
 * garbles.
 */
const deriveKeyAndIv = async (
  passphrase: string,
  salt: Uint8Array,
  usage: 'encrypt' | 'decrypt' | 'both' = 'encrypt',
  // `Awaited<ReturnType<…>>` rather than `CryptoKey`: the DOM lib is not in
  // this tsconfig, and adding it to name one type would pull in a thousand
  // globals that do not exist in the worker either.
): Promise<{ key: Awaited<ReturnType<typeof crypto.subtle.importKey>>; iv: Uint8Array }> => {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase) as Uint8Array<ArrayBuffer>,
    'PBKDF2',
    false,
    ['deriveBits'],
  )
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: salt as Uint8Array<ArrayBuffer>,
        iterations: ITERATIONS,
        hash: 'SHA-256',
      },
      material,
      48 * 8,
    ),
  )
  const key = await crypto.subtle.importKey(
    'raw',
    bits.slice(0, 32) as Uint8Array<ArrayBuffer>,
    'AES-CBC',
    false,
    usage === 'both' ? ['encrypt', 'decrypt'] : [usage],
  )
  return { key, iv: bits.slice(32, 48) }
}

/** `openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt`, in Web Crypto. */
export async function sealWithOpenSslFormat(
  plaintext: string,
  passphrase: string,
  salt: Uint8Array = crypto.getRandomValues(new Uint8Array(8)),
): Promise<Uint8Array> {
  return sealBytesWithOpenSslFormat(new TextEncoder().encode(plaintext), passphrase, salt)
}

/**
 * The same container for bytes (#510, the off-project backup): decrypted with
 * `openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -in <file>` and
 * the passphrase, on any machine with openssl, without this repository.
 */
export async function sealBytesWithOpenSslFormat(
  plain: Uint8Array,
  passphrase: string,
  salt: Uint8Array = crypto.getRandomValues(new Uint8Array(8)),
): Promise<Uint8Array> {
  const { key, iv } = await deriveKeyAndIv(passphrase, salt)
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-CBC', iv: iv as Uint8Array<ArrayBuffer> },
      key,
      plain as Uint8Array<ArrayBuffer>,
    ),
  )
  const out = new Uint8Array(SALTED.length + salt.length + ciphertext.length)
  out.set(SALTED, 0)
  out.set(salt, SALTED.length)
  out.set(ciphertext, SALTED.length + salt.length)
  return out
}

/** The inverse of `sealBytesWithOpenSslFormat`: `openssl enc -d` in Web Crypto. A wrong passphrase throws. */
export async function openOpenSslFormat(
  sealed: Uint8Array,
  passphrase: string,
): Promise<Uint8Array> {
  if (sealed.length < 32 || !SALTED.every((b, i) => sealed[i] === b))
    throw new Error('not an openssl salted container')
  const salt = sealed.slice(SALTED.length, SALTED.length + 8)
  const { key, iv } = await deriveKeyAndIv(passphrase, salt, 'decrypt')
  return new Uint8Array(
    await crypto.subtle.decrypt(
      { name: 'AES-CBC', iv: iv as Uint8Array<ArrayBuffer> },
      key,
      sealed.slice(SALTED.length + 8) as Uint8Array<ArrayBuffer>,
    ),
  )
}

/*
  THE SAME CONTAINER, A CHUNK AT A TIME (#510).

  Web Crypto's AES-CBC takes the whole message in one call, so sealing a 53 MB backup that way holds the plaintext, the
  ciphertext and Web Crypto's own copy of each at once. CBC is a chain: the ciphertext of a chunk whose length is a
  multiple of 16 is exactly the first part of the ciphertext of the whole, and the next chunk continues from its last
  block as the IV. So a chunk is encrypted as a message of its own and Web Crypto's padding block (always a whole block
  for such a chunk) is dropped; only the final chunk keeps its padding. The output is byte for byte what one call, and
  openssl, would produce: `tests/backup/vault-export-chunks.test.ts` compares them and decrypts with the real openssl.

  Opening runs the chain the other way. Web Crypto checks the padding of every message it decrypts, so a middle chunk is
  given one forged final block that decrypts to a full block of padding (16 bytes of 0x10): the block E(0x10.. XOR the
  chunk's last ciphertext block), which is the first ciphertext block of encrypting 0x10.. under that IV. The real
  padding of the real last block is still checked, so a wrong passphrase or a damaged file still fails.
*/

const BLOCK = 16
const FULL_PAD = new Uint8Array(BLOCK).fill(BLOCK)

/** The size of the sealed container for a plaintext of `plainLength` bytes: header, then the padded ciphertext. */
export const sealedLength = (plainLength: number): number =>
  SALTED.length + 8 + (Math.floor(plainLength / BLOCK) + 1) * BLOCK

type AesKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>
const cbcEncrypt = async (key: AesKey, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-CBC', iv: iv as Uint8Array<ArrayBuffer> },
      key,
      data as Uint8Array<ArrayBuffer>,
    ),
  )
const cbcDecrypt = async (key: AesKey, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(
    await crypto.subtle.decrypt(
      { name: 'AES-CBC', iv: iv as Uint8Array<ArrayBuffer> },
      key,
      data as Uint8Array<ArrayBuffer>,
    ),
  )

/**
 * Seal a plaintext that arrives in pieces, into ONE buffer of exactly the sealed size. Every piece but the last must be a
 * whole number of 16-byte blocks; the pieces must add up to `plainLength`. The caller may reuse a piece's buffer as
 * soon as `next` has given the next one: nothing here keeps it.
 */
export async function sealChunksWithOpenSslFormat(
  pieces: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  plainLength: number,
  passphrase: string,
  salt: Uint8Array = crypto.getRandomValues(new Uint8Array(8)),
): Promise<Uint8Array> {
  if (salt.length !== 8) throw new Error('the salt is eight bytes')
  const { key, iv: first } = await deriveKeyAndIv(passphrase, salt)
  const out = new Uint8Array(sealedLength(plainLength))
  out.set(SALTED, 0)
  out.set(salt, SALTED.length)
  let at = SALTED.length + 8
  let iv = first
  let seen = 0
  let finished = false
  for await (const piece of pieces) {
    if (finished) {
      if (piece.length === 0) continue
      throw new Error('more bytes arrived than the plaintext length promised')
    }
    seen += piece.length
    if (seen > plainLength) throw new Error('more bytes arrived than the plaintext length promised')
    if (seen === plainLength) {
      const last = await cbcEncrypt(key, iv, piece)
      out.set(last, at)
      at += last.length
      finished = true
      continue
    }
    if (piece.length % BLOCK !== 0)
      throw new Error('a piece before the last must be a whole number of 16-byte blocks')
    if (piece.length === 0) continue
    const c = await cbcEncrypt(key, iv, piece)
    // the last block of `c` is Web Crypto's padding for this piece alone; the chain continues from the block before it
    out.set(c.subarray(0, piece.length), at)
    at += piece.length
    iv = c.slice(piece.length - BLOCK, piece.length)
  }
  if (!finished) {
    if (seen !== plainLength)
      throw new Error('fewer bytes arrived than the plaintext length promised')
    const last = await cbcEncrypt(key, iv, new Uint8Array(0))
    out.set(last, at)
    at += last.length
  }
  if (at !== out.length) throw new Error('the sealed container is not the size it should be')
  return out
}

/**
 * Open the container a chunk at a time, handing each piece of plaintext to `take` and keeping none of it. A wrong
 * passphrase or a damaged file throws (the real final padding is checked), possibly after some pieces were handed over:
 * a caller must treat what it was given as unproven until this resolves.
 */
export async function openChunksOfOpenSslFormat(
  sealed: Uint8Array,
  passphrase: string,
  take: (piece: Uint8Array) => void | Promise<void>,
  chunk = 1 << 20,
): Promise<void> {
  if (sealed.length < 32 || !SALTED.every((b, i) => sealed[i] === b))
    throw new Error('not an openssl salted container')
  if (chunk <= 0 || chunk % BLOCK !== 0) throw new Error('the chunk is a whole number of blocks')
  const body = sealed.subarray(SALTED.length + 8)
  if (body.length % BLOCK !== 0) throw new Error('the container is not a whole number of blocks')
  const { key, iv: first } = await deriveKeyAndIv(
    passphrase,
    sealed.slice(SALTED.length, SALTED.length + 8),
    'both',
  )
  let iv = first
  for (let at = 0; at < body.length; at += chunk) {
    const c = body.subarray(at, Math.min(at + chunk, body.length))
    if (at + c.length === body.length) {
      await take(await cbcDecrypt(key, iv, c))
      return
    }
    const lastBlock = c.slice(c.length - BLOCK)
    const forged = (await cbcEncrypt(key, lastBlock, FULL_PAD)).subarray(0, BLOCK)
    const withPad = new Uint8Array(c.length + BLOCK)
    withPad.set(c, 0)
    withPad.set(forged, c.length)
    await take(await cbcDecrypt(key, iv, withPad))
    iv = lastBlock
  }
}

/**
 * A passphrase long enough not to be the weak link and short enough to paste
 * from a phone. 24 bytes of urandom as base64url — 32 characters.
 */
export const newPassphrase = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

/**
 * Build the encrypted export.
 *
 * The plaintext shape is Bitwarden's import format, unchanged from the script:
 * one secure note per secret, in a folder. Grant can drop it into a password
 * manager rather than reading JSON at the worst possible moment.
 */
export async function buildVaultExport(
  rows: readonly { name: string; value: string; description: string }[],
): Promise<SealedVault> {
  if (rows.length === 0) throw new Error('the vault is empty; nothing to export')

  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')
  const payload = {
    encrypted: false,
    folders: [{ id: 'ai-team-hq', name: 'AI Team HQ' }],
    items: rows.map((s) => ({
      id: s.name,
      organizationId: null,
      folderId: 'ai-team-hq',
      type: 2, // secure note
      name: s.name,
      notes:
        `${s.description}\n\n---\nvalue:\n${s.value}\n\n` +
        `Exported from the AI Team HQ Supabase Vault on ${stamp}.\n` +
        'The vault is NOT in the nightly backup: a restore gives a working ' +
        'database with an empty vault, and this file is what refills it.',
      secureNote: { type: 0 },
      favorite: false,
    })),
  }

  const passphrase = newPassphrase()
  return {
    filename: `ai-team-hq-vault-${stamp}.json.enc`,
    bytes: await sealWithOpenSslFormat(JSON.stringify(payload, null, 1), passphrase),
    passphrase,
    items: rows.length,
  }
}

/**
 * Send it, as two messages.
 *
 * Grant's instruction, and it is not decoration: the file and the passphrase
 * travel separately so that one forwarded message, one screenshot or one
 * shoulder is not the whole vault. Neither is ever printed.
 *
 * The file goes first. If the passphrase arrived first and the upload then
 * failed, he would be holding a key to nothing and would have to be told to
 * ignore it.
 */
export async function sendSealedVault(
  botToken: string,
  chatId: string,
  sealed: SealedVault,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const form = new FormData()
  form.append('chat_id', chatId)
  form.append(
    'caption',
    `${String(sealed.items)} credentials, encrypted. The passphrase follows separately.`,
  )
  form.append(
    'document',
    new Blob([sealed.bytes as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' }),
    sealed.filename,
  )

  const sent = (await (
    await fetchImpl(`https://api.telegram.org/bot${botToken}/sendDocument`, {
      method: 'POST',
      body: form,
    })
  ).json()) as { ok?: boolean; description?: string }
  if (sent.ok !== true) {
    throw new Error(`the vault file did not send: ${String(sent.description)}`)
  }

  const openssl =
    `openssl enc -d -aes-256-cbc -pbkdf2 -iter ${String(ITERATIONS)} -salt ` +
    `-in ${sealed.filename} -out vault.json -pass pass:${sealed.passphrase}`

  // The passphrase and the command that uses it, in one message, because a
  // passphrase with no instructions is a string he will not recognise in six
  // months.
  const second = (await (
    await fetchImpl(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text:
          'Passphrase for the file above. To open it:\n\n' +
          `${openssl}\n\n` +
          'That gives a Bitwarden import file. Keep both, in different places.',
        disable_notification: true,
      }),
    })
  ).json()) as { ok?: boolean; description?: string }
  if (second.ok !== true) {
    throw new Error(`the passphrase did not send: ${String(second.description)}`)
  }
}
