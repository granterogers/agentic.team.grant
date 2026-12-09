/**
 * Reading recent mail into the cache the team answers from.
 *
 * Grant asked for Gmail, and 0123 gave it a Connect button. A button that
 * connects to nothing is worse than no button: it reports success and changes
 * nothing, which is the failure shape this project keeps finding. This is the
 * half that makes it mean something.
 *
 * Deliberately shaped like `calendar.ts`, down to the outcome type and the page
 * bound. That pattern is proven here — cache what was seen, answer from the
 * cache, keep answering when Google is unreachable (§18 case 3) — and two
 * different shapes for two Google readers would be two sets of bugs.
 *
 * ## Two requests per message, and what the second one now asks for
 *
 * `messages.list` returns ids only, so each message needs a `messages.get`.
 *
 * That call used to ask for `format=metadata`, so the body was never
 * transferred at all — ADR-0037's decision, made unasked, and the right one to
 * make that way. **#172 and ADR-0038 reverse it on Grant's explicit written
 * authorisation**, because every attempt at "what decisions have been made by
 * email" and "are there outstanding commitments I have forgotten" had ended at
 * the same wall: a subject line and a hundred-character snippet cannot support
 * either without a model guessing about his own business.
 *
 * The reversal is narrow rather than total, and `body.ts` holds all of it:
 * bulk mail is refused BEFORE it is decoded, the quoted reply chain is
 * stripped so a ten-message thread is not stored ten times, a letter over
 * 30,000 characters is refused, and a body is forgotten at 90 days while the
 * fact that the message existed survives to 180. What is stored is fenced as
 * untrusted at every reader, because a message body is the cheapest injection
 * surface in the product: anybody can send Grant an email.
 *
 * ## Why the cap is low
 *
 * Fifty messages. Not a rate limit — Gmail's quota is generous — but a
 * usefulness one: the question the team gets asked is "what has come in", and
 * the answer to that is the last day or two. An inbox mirror would be a
 * liability that grows every hour whether or not anyone reads it.
 */
import type { SqlExecutor } from '../db/executor.ts'
import type { OfficeId } from '../office/context.ts'
import { count } from '../text/plain.ts'
import { type GoogleAccess, type GoogleProblem, googleAccess, recordGoogleHealth } from './auth.ts'
import { heldBody, type Part } from './body.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
const nullable = (v: string | null | undefined): string =>
  v === null || v === undefined || v === '' ? 'null' : lit(v)

/** Matches `CalendarOutcome` so the two handlers can report identically. */
export interface MailOutcome {
  readonly ok: boolean
  /** Set when `ok` is false: what kind of problem, for the incident layer (#413). */
  readonly problem?: GoogleProblem
  readonly note: string
  readonly seen: number
  readonly stored: number
  readonly removed: number
}

interface GmailMessage {
  id?: string
  threadId?: string
  labelIds?: string[]
  snippet?: string
  internalDate?: string
  payload?: Part & { headers?: { name?: string; value?: string }[] }
}

/** `"Jane Smith" <jane@example.com>` → name and address, separately. */
export const parseFrom = (raw: string): { name: string | null; address: string | null } => {
  const angled = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(raw)
  if (angled !== null) {
    const name = (angled[1] ?? '').replace(/^"|"$/g, '').trim()
    return { name: name === '' ? null : name, address: (angled[2] ?? '').trim().toLowerCase() }
  }
  const bare = raw.trim()
  // A bare address is an address, not a name. Storing it as a name would make
  // "who emailed about this" return a display name nobody chose.
  return bare === '' ? { name: null, address: null } : { name: null, address: bare.toLowerCase() }
}

const header = (m: GmailMessage, name: string): string => {
  const found = (m.payload?.headers ?? []).find(
    (h) => (h.name ?? '').toLowerCase() === name.toLowerCase(),
  )
  return (found?.value ?? '').trim()
}

/** How many addresses a header lists, without keeping any of them. */
const countAddresses = (raw: string): number =>
  raw.trim() === '' ? 0 : raw.split(',').filter((p) => p.trim() !== '').length

export async function refreshMail(
  db: SqlExecutor,
  options: {
    readonly hours?: number
    readonly max?: number
    readonly fetchImpl?: typeof fetch
    /**
     * The office this refresh caches mail for: the claimed job's. Required (#423): there is no "the only office"
     * fallback, so a caller that forgets it is a type error, not a guess.
     */
    readonly officeId: OfficeId
  },
): Promise<MailOutcome> {
  const fetchImpl = options.fetchImpl ?? fetch
  const office = options.officeId
  const hours = options.hours ?? 48
  const max = Math.max(1, Math.min(100, options.max ?? 50))

  const enabled = (
    await db.execute(`
      select coalesce((select value::text::boolean from public.system_config
                        where key = 'gmail.enabled'), false) as on
    `)
  ).rows[0] as { on: boolean }
  if (!enabled.on) {
    // §17: an integration turned off stays off and says so, rather than being
    // quietly skipped. What is already cached stays readable.
    return { ok: true, note: 'gmail is switched off in Settings', seen: 0, stored: 0, removed: 0 }
  }

  const access = await googleAccess(db, fetchImpl)
  await recordGoogleHealth(db, access, office)
  if (!access.ok) {
    return { ok: false, problem: access.code, note: access.reason, seen: 0, stored: 0, removed: 0 }
  }

  const granted = access as GoogleAccess
  if (!granted.scopes.some((s) => s.includes('gmail.readonly') || s.includes('gmail.modify'))) {
    return {
      ok: false,
      problem: 'missing_scope',
      // A scope unchecked on the consent screen. Named, because the alternative
      // symptom is a 403 from an endpoint that looks fine.
      note: `the connection has no Gmail read scope — granted: ${granted.scopes.join(' ') || 'none'}`,
      seen: 0,
      stored: 0,
      removed: 0,
    }
  }

  // --- which messages -------------------------------------------------------
  const ids: string[] = []
  let pageToken: string | undefined
  for (let page = 0; page < 3 && ids.length < max; page += 1) {
    const url = new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages')
    // Gmail's own query language. `newer_than` is in days and takes whole
    // numbers, so the hours are rounded UP: asking for 36 hours and getting
    // one day would silently miss half the window.
    url.searchParams.set('q', `newer_than:${String(Math.ceil(hours / 24))}d -in:chats`)
    url.searchParams.set('maxResults', String(Math.min(100, max - ids.length)))
    if (pageToken !== undefined) url.searchParams.set('pageToken', pageToken)

    const response = await fetchImpl(url.toString(), {
      headers: { Authorization: `Bearer ${granted.accessToken}` },
    })
    const body = (await response.json().catch(() => ({}))) as {
      messages?: { id?: string }[]
      nextPageToken?: string
      error?: { message?: string; code?: number }
    }
    if (body.error !== undefined) {
      return {
        ok: false,
        problem: 'api_error',
        note: `Google refused: ${String(body.error.code ?? '')} ${String(body.error.message ?? '')}`.trim(),
        seen: ids.length,
        stored: 0,
        removed: 0,
      }
    }
    for (const m of body.messages ?? []) if (m.id !== undefined) ids.push(m.id)
    pageToken = body.nextPageToken
    if (pageToken === undefined) break
  }

  // --- and what is in their headers ----------------------------------------
  const seenIds: string[] = []
  let stored = 0
  for (const id of ids) {
    const url = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}`)
    /*
      `full`, not `metadata` — changed by #172 and ADR-0038, on Grant's explicit
      authorisation. The body comes back as a MIME tree of base64url leaves and
      `heldBody` decides, in this order, whether any of it is stored: bulk mail
      is refused before it is decoded, the quoted reply chain is stripped, and
      a letter over 30,000 characters is refused as too large.

      `metadataHeaders` is deliberately NOT sent with it: `full` returns every
      header anyway, and a narrowing parameter Gmail ignores is a comment that
      looks like a control.
    */
    url.searchParams.set('format', 'full')
    const response = await fetchImpl(url.toString(), {
      headers: { Authorization: `Bearer ${granted.accessToken}` },
    })
    const m = (await response.json().catch(() => ({}))) as GmailMessage & {
      error?: { message?: string }
    }
    if (m.error !== undefined || m.id === undefined) continue

    const from = parseFrom(header(m, 'From'))
    const labels = m.labelIds ?? []
    const held = heldBody(m.payload, labels, m.payload?.headers ?? [])
    const sentAt =
      m.internalDate === undefined || m.internalDate === ''
        ? null
        : new Date(Number(m.internalDate)).toISOString()

    await db.execute(`
      insert into public.mail_messages
        (message_id, thread_id, subject, from_name, from_address, to_count,
         sent_at, excerpt, labels, has_attachments, unread, last_seen_at, vanished_at,
         body, body_at, body_withheld, office_id)
      values (
        ${lit(m.id)}, ${lit(String(m.threadId ?? m.id))},
        ${nullable(header(m, 'Subject').slice(0, 400))},
        ${nullable(from.name?.slice(0, 200))}, ${nullable(from.address?.slice(0, 320))},
        ${String(countAddresses(header(m, 'To')) + countAddresses(header(m, 'Cc')))},
        ${sentAt === null ? 'null' : `${lit(sentAt)}::timestamptz`},
        ${nullable((m.snippet ?? '').slice(0, 400))},
        array[${labels.map((l) => lit(l)).join(', ')}]::text[],
        ${labels.includes('HAS_ATTACHMENT') ? 'true' : 'false'},
        ${labels.includes('UNREAD') ? 'true' : 'false'},
        app.now_utc(), null,
        ${held.body === null ? 'null' : lit(held.body)},
        ${held.body === null ? 'null' : 'app.now_utc()'},
        ${held.withheld === null ? 'null' : lit(held.withheld)},
        ${lit(office)}::uuid
      )
      on conflict (message_id) do update
        set subject = excluded.subject,
            labels = excluded.labels,
            unread = excluded.unread,
            last_seen_at = app.now_utc(),
            -- A message that came back was not deleted after all.
            vanished_at = null,
            /*
              A re-read REPLACES the body rather than merging with it, because
              a message is immutable and a second read of the same id is the
              same letter. The one case that matters is a body the office aged
              out at 90 days seeing its message again inside the 48-hour
              window, which cannot happen — and if the window were ever widened
              past the retention, restoring the body is the honest answer
              anyway.
            */
            body = excluded.body,
            body_at = excluded.body_at,
            body_withheld = excluded.body_withheld
        -- The key is still global (message_id): a message another office holds is never overwritten.
        where public.mail_messages.office_id = excluded.office_id
    `)
    seenIds.push(m.id)
    stored += 1
  }

  // --- what has gone ---------------------------------------------------------
  //
  // Only within the window we just asked about: a message older than the window
  // is not missing, it is simply not something we looked for. Marking those as
  // vanished would flag the whole cache every run.
  let removed = 0
  if (seenIds.length > 0) {
    const kept = seenIds.map((i) => lit(i)).join(', ')
    const gone = await db.execute(`
      update public.mail_messages
         set vanished_at = app.now_utc()
       where office_id = ${lit(office)}::uuid
         and vanished_at is null
         and sent_at > app.now_utc() - make_interval(hours => ${String(hours)})
         and message_id not in (${kept})
      returning message_id
    `)
    removed = gone.rows.length
  }

  return {
    ok: true,
    note:
      stored === 0 && removed === 0
        ? 'nothing new in the inbox'
        : `${count(stored, 'message', 'messages')}${
            removed === 0 ? '' : `, and ${count(removed, 'one', 'ones')} no longer there`
          }`,
    seen: ids.length,
    stored,
    removed,
  }
}

/*
  ---------------------------------------------------------------------------------------------------------------------
  A REPLY, PUT IN HIS DRAFTS AND NEVER SENT (#172, #285, ADR-0087).

  The one write this module makes, and the narrowest one Gmail has: `users.drafts.create`. A draft sits in his own
  mailbox until HE sends it, so nobody outside the office reads a word of it unless he chooses to. `gmail.send` stays
  level 3 and off (§11), and that is structural here as well as a flag: the only addresses this file ever calls are the
  token exchange and the three below, and none of them is `messages/send` or `drafts/send`. A test asserts that against
  every request a run makes, not against this comment.

  Called only by the `gmail.draft` plan step, after he has said yes to exactly these words (`perform.ts`).

  A draft may carry files (#516). This module never chooses or fetches one: it is handed bytes the caller read from the
  dashboard project's own storage, after his yes to each file by name and size, and only encodes them. It refuses more
  than the caps below before it asks Google anything, and measures the whole message against Gmail's limit again.
  ---------------------------------------------------------------------------------------------------------------------
*/

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me'

/** Every Gmail address `createDraft` may call. Nothing that sends is in it. */
export const DRAFT_ENDPOINTS = {
  /** Reading the one message being replied to: who it was from, its subject and its Message-ID. */
  message: (id: string): string => `${GMAIL}/messages/${encodeURIComponent(id)}`,
  /** Putting the reply in Drafts. */
  drafts: `${GMAIL}/drafts`,
  /**
   * Putting a reply that carries files in Drafts, when the message is too big for a plain request (#516). The same
   * `drafts.create`, through Gmail's media upload address: the message travels as `message/rfc822` beside its metadata.
   */
  upload: 'https://gmail.googleapis.com/upload/gmail/v1/users/me/drafts?uploadType=multipart',
} as const

/*
  HOW MUCH A DRAFT MAY CARRY (#516). Judgements, not facts, so each is named here with its reason and nowhere else.

  Gmail refuses a message over 25 MB, and that limit counts the message as it travels: every attached byte becomes 4/3
  of a byte in base64, plus a line break every 76 characters (x 1.37 in all). 18 MiB of files is about 24.6 MiB on the
  wire, under the limit with room for the reply and its headers. The whole message is measured again before anything is
  sent to Google, against the limit itself.
*/

/** The most file bytes one draft carries, all attachments together. */
export const DRAFT_ATTACHMENTS_MOST_BYTES = 18 * 1024 * 1024

/** The most files one draft carries: each is named in the question he answers, and a list he cannot take in at a glance is one he did not check. */
export const DRAFT_ATTACHMENTS_MOST_FILES = 5

/** Gmail's own ceiling for a message, as it travels (base64 included). Never raised: it is Google's, not ours. */
export const GMAIL_MESSAGE_MOST_BYTES = 25 * 1024 * 1024

/**
 * Above this many bytes of message, the draft goes up through the upload address rather than as JSON. Google's
 * guidance for a "simple" request is about 5 MB, and the JSON form inflates the message by a further 4/3.
 */
export const DRAFT_SIMPLE_UPLOAD_MOST_BYTES = 5 * 1024 * 1024

/** A file to attach: what it is called, what it is, and its bytes. Chosen by the caller; this module only encodes it. */
export interface DraftAttachment {
  readonly filename: string
  readonly mime: string
  readonly bytes: Uint8Array
}

export type DraftOutcome =
  | {
      readonly ok: true
      readonly draftId: string
      readonly threadId: string
      readonly subject: string
    }
  | {
      readonly ok: false
      readonly problem:
        | GoogleProblem
        | 'switched_off'
        | 'not_found'
        | 'too_large'
        | 'bad_attachment'
      readonly note: string
    }

/** A header value as it may go into a new message: one line, so a value can never start a header of its own. */
const oneLine = (v: string): string => v.replace(/[\r\n]+/g, ' ').trim()

const base64 = (bytes: Uint8Array): string => {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}

/** RFC 2047: a header with anything beyond printable ASCII is sent as an encoded word. */
const encodedWord = (v: string): string =>
  /^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${base64(new TextEncoder().encode(v))}?=`

/** Base64 in lines of 76 characters (RFC 2045 §6.8), the only body encoding this module writes. */
const base64Lines = (bytes: Uint8Array): string[] => base64(bytes).match(/.{1,76}/g) ?? ['']

/** A MIME type as it may go into a header: a plain `type/subtype` token, or the neutral one when it is anything else. */
export const safeMime = (mime: string): string =>
  /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i.test(mime.trim())
    ? mime.trim().toLowerCase()
    : 'application/octet-stream'

/** A filename with nothing that could end a header line or a quoted string: control characters go, and so do / and \. */
const cleanFilename = (name: string): string => {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a control character in a filename is the thing being removed
  const said = name.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
  const plain = said
    .replace(/[\\/]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 150)
  return plain === '' ? 'attachment' : plain
}

/** RFC 2231 §7 `attr-char`: what a parameter value may hold unencoded. Everything else is %XX of its UTF-8 bytes. */
const ATTR_CHAR = /[A-Za-z0-9!#$&+\-.^_`|~]/

const percentEncoded = (v: string): string[] => {
  const out: string[] = []
  for (const b of new TextEncoder().encode(v)) {
    const c = String.fromCharCode(b)
    out.push(
      b < 0x80 && ATTR_CHAR.test(c) ? c : `%${b.toString(16).toUpperCase().padStart(2, '0')}`,
    )
  }
  return out
}

/**
 * The `Content-Disposition` of one attachment, with its filename said twice: once as a quoted ASCII stand-in for old
 * clients, and once exactly, as RFC 2231 / RFC 5987 `filename*` (UTF-8, percent-encoded), cut into numbered
 * continuations so no line runs long. Each parameter sits on its own folded line.
 */
export const attachmentHeaders = (filename: string, mime: string): string[] => {
  const name = cleanFilename(filename)
  const exact = /^[\x20-\x7e]*$/.test(name) && !/["\\]/.test(name)
  const standIn = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  // When `filename*` carries the exact name, the stand-in is only for old clients: kept short, its extension kept.
  const ext = /\.[A-Za-z0-9]{1,5}$/.exec(standIn)?.[0] ?? ''
  const ascii =
    exact || standIn.length <= 50 ? standIn : `${standIn.slice(0, 50 - ext.length).trimEnd()}${ext}`
  const encoded = percentEncoded(name)
  const chunks: string[] = []
  let chunk = ''
  for (const piece of encoded) {
    // 50 encoded characters a piece keeps each folded line under RFC 5322's 78 (§2.1.1).
    if (chunk.length + piece.length > 50) {
      chunks.push(chunk)
      chunk = ''
    }
    chunk += piece
  }
  if (chunk !== '') chunks.push(chunk)
  const star =
    chunks.length === 1
      ? [`filename*=UTF-8''${chunks[0] ?? ''}`]
      : chunks.map((c, i) => `filename*${String(i)}*=${i === 0 ? "UTF-8''" : ''}${c}`)
  return [
    `Content-Type: ${safeMime(mime)};\r\n\tname="${ascii}"`,
    `Content-Disposition: attachment;\r\n\tfilename="${ascii}"${exact ? '' : star.map((s) => `;\r\n\t${s}`).join('')}`,
    'Content-Transfer-Encoding: base64',
  ]
}

/** A boundary no base64 line can contain (`_` is not in base64's alphabet), unique per message. */
const newBoundary = (): string => {
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  return `=_ga_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`
}

/**
 * The reply as an RFC 2822 message: to whoever the original asks replies to go to, in the same conversation
 * (`In-Reply-To` and `References`, which is how every mail client threads it), with exactly the words he approved.
 * Exported so a test can read the message that would be stored, word for word.
 *
 * With files (#516) it is `multipart/mixed`: the words first, as the same base64 text part, then each file in its own
 * base64 part, named exactly (`attachmentHeaders`). Without files it is the single text part it has always been.
 */
export const replyMessage = (
  original: {
    readonly from: string
    readonly replyTo: string
    readonly subject: string
    readonly messageId: string
    readonly references: string
    readonly body: string
  },
  attachments: readonly DraftAttachment[] = [],
  boundary: string = newBoundary(),
): string => {
  const to = oneLine(original.replyTo === '' ? original.from : original.replyTo)
  const subject = oneLine(original.subject)
  const re = /^re:/i.test(subject) ? subject : `Re: ${subject}`.trim()
  const id = oneLine(original.messageId)
  const references = oneLine(`${oneLine(original.references)} ${id}`)
  const text = base64Lines(new TextEncoder().encode(original.body))
  const head = [
    `To: ${to}`,
    `Subject: ${encodedWord(re)}`,
    ...(id === '' ? [] : [`In-Reply-To: ${id}`, `References: ${references}`]),
    'MIME-Version: 1.0',
  ]
  const textPart = [
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
  ]
  if (attachments.length === 0) return [...head, ...textPart, '', ...text].join('\r\n')

  // A boundary is a token the parts must never contain; this one is checked, not assumed.
  if (!/^[A-Za-z0-9'()+_,\-./:=?]{1,70}$/.test(boundary)) throw new Error('unsafe MIME boundary')
  const parts = [
    [...textPart, '', ...text],
    ...attachments.map((a) => [
      ...attachmentHeaders(a.filename, a.mime),
      '',
      ...base64Lines(a.bytes),
    ]),
  ].map((p) => p.join('\r\n'))
  if (parts.some((p) => p.includes(`--${boundary}`)))
    throw new Error('the MIME boundary occurs in a part')
  return [
    ...head,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    ...parts.flatMap((p) => [`--${boundary}`, p]),
    `--${boundary}--`,
    '',
  ].join('\r\n')
}

const base64url = (text: string): string =>
  base64(new TextEncoder().encode(text)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const megabytes = (n: number): string => `${(n / (1024 * 1024)).toFixed(1)} MB`

/**
 * A `drafts.create` through the upload address (#516): `multipart/related`, the draft's metadata as JSON first and the
 * message itself as `message/rfc822`. Exported so a test can read what would go up.
 */
export const uploadRequest = (
  raw: string,
  threadId: string,
  boundary: string = `ga_upload_${newBoundary().slice(5)}`,
): { readonly contentType: string; readonly body: string } => {
  if (raw.includes(`--${boundary}`)) throw new Error('the upload boundary occurs in the message')
  return {
    contentType: `multipart/related; boundary="${boundary}"`,
    body: [
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      JSON.stringify({ message: { threadId } }),
      `--${boundary}`,
      'Content-Type: message/rfc822',
      '',
      raw,
      `--${boundary}--`,
      '',
    ].join('\r\n'),
  }
}

/**
 * Put a reply to one message in Gmail's Drafts. Never sends.
 *
 * `replyTo` is a Gmail message id the office already holds (`mail_messages.message_id`). The original's headers are
 * read from Gmail at the moment of drafting rather than from the cache, because the cache deliberately keeps no
 * recipients (ADR-0037) and no Message-ID, and a reply addressed from a guess would be worse than none.
 */
export async function createDraft(
  db: SqlExecutor,
  options: {
    readonly replyTo: string
    readonly body: string
    /** Files to attach (#516), already chosen and approved by the caller. Encoded here; never fetched from a URL here. */
    readonly attachments?: readonly DraftAttachment[]
    readonly fetchImpl?: typeof fetch
  },
): Promise<DraftOutcome> {
  const fetchImpl = options.fetchImpl ?? fetch
  const attachments = options.attachments ?? []
  /*
    The caps are checked FIRST, before Google is asked anything: a draft that cannot be made should not cost a token
    exchange, and the caller's own check (`perform.ts`) is a first lock, not the only one.
  */
  const fileBytes = attachments.reduce((n, a) => n + a.bytes.byteLength, 0)
  if (attachments.length > DRAFT_ATTACHMENTS_MOST_FILES) {
    return {
      ok: false,
      problem: 'too_large',
      note: `a draft carries at most ${String(DRAFT_ATTACHMENTS_MOST_FILES)} files, and ${String(attachments.length)} were given`,
    }
  }
  if (fileBytes > DRAFT_ATTACHMENTS_MOST_BYTES) {
    return {
      ok: false,
      problem: 'too_large',
      note: `the files come to ${megabytes(fileBytes)}, more than the ${megabytes(DRAFT_ATTACHMENTS_MOST_BYTES)} a draft can carry`,
    }
  }
  if (attachments.some((a) => a.bytes.byteLength === 0)) {
    return { ok: false, problem: 'bad_attachment', note: 'one of the files to attach is empty' }
  }

  const enabled = (
    await db.execute(`
      select coalesce((select value::text::boolean from public.system_config
                        where key = 'gmail.enabled'), false) as on
    `)
  ).rows[0] as { on?: boolean } | undefined
  if (enabled?.on !== true) {
    return { ok: false, problem: 'switched_off', note: 'Gmail is switched off in Settings' }
  }

  const access = await googleAccess(db, fetchImpl)
  if (!access.ok) return { ok: false, problem: access.code, note: access.reason }
  const granted = access as GoogleAccess
  const has = (...names: string[]): boolean =>
    granted.scopes.some(
      (s) => s === 'https://mail.google.com/' || names.some((n) => s.endsWith(`/auth/${n}`)),
    )
  if (!has('gmail.compose', 'gmail.modify')) {
    return {
      ok: false,
      problem: 'missing_scope',
      // Named, because the alternative symptom is a 403 from an endpoint that looks fine.
      note: 'the Google connection was not given permission to write drafts (gmail.compose): reconnect Gmail in Settings and leave that box ticked',
    }
  }
  if (!has('gmail.readonly', 'gmail.modify', 'gmail.metadata')) {
    return {
      ok: false,
      problem: 'missing_scope',
      note: 'the Google connection cannot read the message being replied to: reconnect Gmail in Settings',
    }
  }
  const auth = { Authorization: `Bearer ${granted.accessToken}` }

  const url = new URL(DRAFT_ENDPOINTS.message(options.replyTo))
  url.searchParams.set('format', 'metadata')
  for (const h of ['From', 'Reply-To', 'Subject', 'Message-ID', 'References']) {
    url.searchParams.append('metadataHeaders', h)
  }
  const got = await fetchImpl(url.toString(), { headers: auth })
  const original = (await got.json().catch(() => ({}))) as GmailMessage & {
    error?: { message?: string; code?: number }
  }
  if (original.error !== undefined || original.id === undefined) {
    return {
      ok: false,
      problem: original.error?.code === 404 ? 'not_found' : 'api_error',
      note:
        original.error?.code === 404
          ? 'the message being replied to is no longer in the mailbox'
          : `Google refused to show the message being replied to: ${String(original.error?.message ?? got.status)}`,
    }
  }
  const from = header(original, 'From')
  if (from === '') {
    return {
      ok: false,
      problem: 'api_error',
      note: 'the message being replied to says nobody sent it',
    }
  }

  const raw = replyMessage(
    {
      from,
      replyTo: header(original, 'Reply-To'),
      subject: header(original, 'Subject'),
      messageId: header(original, 'Message-ID'),
      references: header(original, 'References'),
      body: options.body,
    },
    attachments,
  )
  const size = new TextEncoder().encode(raw).byteLength
  if (size > GMAIL_MESSAGE_MOST_BYTES) {
    return {
      ok: false,
      problem: 'too_large',
      note: `the message with its files would be ${megabytes(size)}, over Gmail's ${megabytes(GMAIL_MESSAGE_MOST_BYTES)}`,
    }
  }
  const threadId = String(original.threadId ?? original.id)
  const upload = size > DRAFT_SIMPLE_UPLOAD_MOST_BYTES ? uploadRequest(raw, threadId) : null
  const made =
    upload !== null
      ? await fetchImpl(DRAFT_ENDPOINTS.upload, {
          method: 'POST',
          headers: { ...auth, 'Content-Type': upload.contentType },
          body: upload.body,
        })
      : await fetchImpl(DRAFT_ENDPOINTS.drafts, {
          method: 'POST',
          headers: { ...auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: { raw: base64url(raw), threadId } }),
        })
  const draft = (await made.json().catch(() => ({}))) as {
    id?: string
    message?: { threadId?: string }
    error?: { message?: string; code?: number }
  }
  if (draft.error !== undefined || typeof draft.id !== 'string' || draft.id === '') {
    return {
      ok: false,
      problem: 'api_error',
      note: `Gmail did not take the draft: ${String(draft.error?.code ?? made.status)} ${String(draft.error?.message ?? '')}`.trim(),
    }
  }
  return {
    ok: true,
    draftId: draft.id,
    threadId: String(draft.message?.threadId ?? threadId),
    subject: header(original, 'Subject'),
  }
}
