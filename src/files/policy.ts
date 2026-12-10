/**
 * The rules a stored file must pass, and the rule for who may read one (#469, B2).
 *
 * Pure: no provider, no network, no database. Each rule is checked by the caller before a byte is stored or a link is
 * issued, and tests/files/policy.test.ts proves each one refuses what it should and accepts what it should.
 *
 *   - Size: no object is stored above 100 MiB, the bucket limit recorded in migration 0205. An empty file is refused. A file
 *     sent inline to the gateway is also held to 8 MiB, and each refusal is a sentence with the real size (ADR-0098).
 *   - Name: kept as the person wrote it, as a title, without the characters that cannot be stored or that disguise it, and
 *     never used to build a stored path beyond a scrubbed extension (ADR-0098).
 *   - Type: any type is accepted. The owner decided this on 15 October 2026 ("people can upload whatever they want"). The
 *     declared type is stored as the browser sent it (the name as the rule above says), and nothing refuses a file by
 *     what it is. Opening a file from a signed link in a browser is a risk the owner has accepted; it is not something
 *     this module prevents.
 *   - Checksum: SHA-256 over the stored bytes, recorded with the object and checked on every read-back.
 *   - Link lifetime: a signed link lives between one minute and ten, and ten by default.
 *   - Read rule: an object is readable only by a person who is a member of its own office AND of its own project. Being in
 *     the office is not enough, because projects are the unit a person is given.
 *
 * Plain words in this file's comments; no backticks, because this file is read by the template check.
 */

export const MAX_OBJECT_BYTES = 100 * 1024 * 1024
export const LINK_TTL_MIN_SECONDS = 60
export const LINK_TTL_MAX_SECONDS = 600

export type UploadVerdict = { ok: true } | { ok: false; reason: string }

/**
 * Check a file before it is stored. Returns the first reason it is refused, named, or ok. The only refusals are an empty file
 * and one above the object limit: the file is otherwise stored as it arrived, whatever its type or contents.
 */
export function checkUpload(file: {
  name: string
  mime: string
  bytes: Uint8Array
}): UploadVerdict {
  if (file.bytes.byteLength === 0) return { ok: false, reason: 'empty' }
  if (file.bytes.byteLength > MAX_OBJECT_BYTES) return { ok: false, reason: 'too large' }
  return { ok: true }
}

/**
 * THE GATEWAY'S OWN LIMIT for a file sent inline (the document upload action): 8 MiB of decoded bytes. Smaller than the
 * object limit because the file arrives as base64 inside one JSON request, a third larger than the file, and is held in
 * the gateway's memory while it is checked and read for search. A larger file is attached from a source the office can
 * read (Drive, Notion) instead, and the refusal says so.
 */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024
/** A stored title is at most this many characters (code points, so a character is never cut in half). */
export const MAX_TITLE_CHARS = 200

const MIB = 1024 * 1024
/** Megabytes with one decimal, rounded UP, so a file just over a limit never reads as exactly the limit. */
const megabytes = (bytes: number): string => String(Math.ceil((bytes / MIB) * 10) / 10)

/**
 * Why a file of this size is refused, as a sentence a person can act on, or null when the size is fine. Empty and over
 * the limit are the only two answers; the size is the decoded one, never the length of the base64 text.
 */
export function uploadSizeRefusal(byteLength: number, limit = MAX_UPLOAD_BYTES): string | null {
  if (byteLength <= 0) return 'that file is empty'
  if (byteLength > limit) {
    return (
      `that file is ${megabytes(byteLength)} MB and the limit here is ${megabytes(limit)} MB. ` +
      'Attach it to a source the office can read instead (Drive or Notion).'
    )
  }
  return null
}

/**
 * The bytes of a file sent as base64, with or without the data URL prefix a browser's reader puts in front, or null when
 * the text is not base64 at all. An empty payload is zero bytes, not an error: the size rule names it.
 */
export function decodeUpload(base64: string): Uint8Array | null {
  const comma = base64.indexOf(',')
  const payload = base64.startsWith('data:') && comma >= 0 ? base64.slice(comma + 1) : base64
  try {
    const raw = atob(payload)
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i)
    return bytes
  } catch {
    return null
  }
}

/*
  Characters a file name may not carry into a title. Control characters (C0, DEL, C1): a NUL cannot be stored in a text
  value at all, so a name holding one used to fail AFTER the bytes were stored. Direction controls (the left to right and
  right to left marks, embeddings, overrides and isolates): a name such as "invoice" + RIGHT-TO-LEFT OVERRIDE + "fdp.exe"
  displays as a PDF while being something else. A byte order mark: invisible, and two names that look the same differ.
*/
const HIDDEN_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x001f], // C0 controls, NUL among them
  [0x007f, 0x009f], // DEL and the C1 controls
  [0x061c, 0x061c], // Arabic letter mark
  [0x200e, 0x200f], // left to right and right to left marks
  [0x202a, 0x202e], // embeddings and overrides
  [0x2066, 0x2069], // isolates
  [0xfeff, 0xfeff], // byte order mark
]
const u = (n: number): string => `\\u${n.toString(16).padStart(4, '0')}`
const HIDDEN = new RegExp(
  `[${HIDDEN_RANGES.map(([a, b]) => (a === b ? u(a) : `${u(a)}-${u(b)}`)).join('')}]`,
  'g',
)
// Half of a surrogate pair with no other half: not a character, and not storable as one.
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g
// The character that stands for one that could not be read (U+FFFD), written by its number so it is visible here.
const REPLACEMENT = String.fromCharCode(0xfffd)

export type UploadName = { ok: true; title: string; ext: string } | { ok: false; reason: string }

/**
 * The title a dropped file is stored under, and the extension its stored object keeps. The name is a person's words and is
 * kept as they wrote it, path separators and dots included: it is a title, and the stored path is built from a fresh id,
 * never from the name. Only what cannot be stored or would disguise the name is taken out, and the title is cut at
 * MAX_TITLE_CHARS whole characters. The extension is the last dotted part of the last path segment, lower case, letters
 * and digits only, at most eight, so nothing in it can climb out of the project's folder. A name with nothing left is
 * refused.
 */
export function uploadName(raw: string): UploadName {
  const clean = raw.replace(LONE_SURROGATE, REPLACEMENT).replace(HIDDEN, '').trim()
  if (clean === '') return { ok: false, reason: 'the file needs a name' }
  const title = Array.from(clean).slice(0, MAX_TITLE_CHARS).join('').trim()
  const base = clean.split(/[\\/]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  const ext = (dot > 0 ? base.slice(dot + 1) : '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 8)
  return { ok: true, title, ext }
}

/** SHA-256 of the bytes, lower-case hex. Uses the platform's Web Crypto in both Deno and Node. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** The lifetime of a signed link: clamped to the allowed range, and ten minutes when not asked for. */
export function linkTtlSeconds(requested: number | null | undefined): number {
  if (requested === undefined || requested === null || !Number.isFinite(requested))
    return LINK_TTL_MAX_SECONDS
  return Math.min(LINK_TTL_MAX_SECONDS, Math.max(LINK_TTL_MIN_SECONDS, Math.floor(requested)))
}

/**
 * May this person read this object? Both the office and the project must match. An object with no office or no project
 * is refused rather than shared, because a missing owner is the failure to prevent.
 */
export function canReadObject(
  object: { office: string | null; project: string | null },
  person: { office: string | null; projects: Iterable<string> },
): boolean {
  if (!object.office || !object.project || !person.office) return false
  if (object.office !== person.office) return false
  return new Set(person.projects).has(object.project)
}
