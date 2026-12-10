/**
 * Asking somebody else's MCP server what it offers (#265).
 *
 * The office is an MCP **server** — `supabase/functions/mcp`, 22 rows in
 * `mcp_clients`, OAuth clients and auth codes — and things connect TO it.
 * This is the other direction, which did not exist at all: the office as a
 * client. Worth saying, because "working MCP read/write support" reads as
 * though half of this were already here.
 *
 * ## Why it is a hundred lines and not a dependency
 *
 * Discovery is two JSON-RPC calls over HTTP: `initialize`, then `tools/list`.
 * That is the whole of what this needs, it runs in Deno where a bundled SDK is
 * a cold start, and the protocol's own versioning is the thing most likely to
 * change — which is easier to follow in code that is visibly two requests.
 *
 * Calling a tool (`callTool`, #519, ADR-0101) is here too, and it is only the
 * wire. Discovery is still not permission (0440): whether a call may be made at
 * all, with which arguments and on whose yes, is decided by the plan step that
 * uses this (`src/agents/plan-mcp.ts`), never by this file. This file frames
 * the three requests, reads the answer strictly and says, for every failure,
 * whether the call may have reached the server, because that is what decides
 * whether it may ever be tried again.
 *
 * ## The credential
 *
 * Passed in, never read from anywhere. Signing and secret-reading happen in
 * the caller, so importing this module cannot give anybody the ability to
 * authenticate — the same rule `src/files/store.ts` states about the service
 * key.
 */

import {
  type GuardedFetchDeps,
  guardedFetch,
  type Resolver,
  readCapped,
} from '../net/destination.ts'

/** What the protocol version field said. Sent, and echoed back in the record. */
export const PROTOCOL_VERSION = '2025-06-18'

export interface DiscoveredTool {
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
}

export interface Discovery {
  readonly ok: boolean
  readonly tools: readonly DiscoveredTool[]
  readonly serverName: string | null
  readonly serverVersion: string | null
  readonly protocolVersion: string | null
  /** The whole reason it failed, in the words of whatever refused. */
  readonly error: string | null
}

/** A reply is read at most this far. */
const MAX_REPLY_BYTES = 200_000

/** The destination policy or the network said no. The message is ours, never the remote server's. */
class Refused extends Error {}

/**
 * A short sentence for a status and nothing else. Whatever a provider put in its body or its JSON-RPC error message is
 * remote text: it would reach the person in an announced job body and the provider's health row, so it is not carried.
 */
const saidNo = (status: number, code: number | undefined): string =>
  code === undefined
    ? `the server answered ${String(status)}`
    : `the server answered ${String(status)} with an error (code ${String(code)})`

const rpcCode = (r: { body: RpcResult }): number | undefined =>
  typeof r.body.error?.code === 'number' && Number.isFinite(r.body.error.code)
    ? r.body.error.code
    : undefined

interface RpcResult {
  result?: Record<string, unknown>
  error?: { code?: number; message?: string }
}

/**
 * One JSON-RPC call.
 *
 * Accepts both content types the transport allows: a plain JSON body, and an
 * SSE stream whose first `data:` line carries the response. The second is what
 * a Streamable HTTP server returns by default and skipping it would make the
 * office unable to talk to most of them.
 */
async function rpc(
  endpoint: string,
  method: string,
  params: Record<string, unknown>,
  headers: Record<string, string>,
  deps: GuardedFetchDeps,
  sessionId: string | null,
): Promise<{ body: RpcResult; session: string | null; status: number; raw: string }> {
  /*
    The endpoint was typed by a person and is judged as untrusted on every request: shape, resolution and each
    redirect hop (src/net/destination.ts). A refusal is thrown as a `Refused` so `discoverTools` can say it in its own
    fixed words; nothing the remote server said is carried in it.
  */
  const got = await guardedFetch(
    endpoint,
    {
      body: JSON.stringify({ id: Math.floor(Math.random() * 1e9), jsonrpc: '2.0', method, params }),
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'mcp-protocol-version': PROTOCOL_VERSION,
        ...(sessionId === null ? {} : { 'mcp-session-id': sessionId }),
        ...headers,
      },
      method: 'POST',
    },
    deps,
  )
  if (!got.ok) throw new Refused(got.reason)
  const r = got.response
  const raw = await readCapped(r, MAX_REPLY_BYTES)
  const session = r.headers.get('mcp-session-id') ?? sessionId
  if (!r.ok) return { body: {}, raw, session, status: r.status }

  const text = raw.trimStart()
  if (text.startsWith('{')) {
    try {
      return { body: JSON.parse(text) as RpcResult, raw, session, status: r.status }
    } catch {
      return { body: {}, raw, session, status: r.status }
    }
  }
  // An event stream. The response is the first `data:` line that parses.
  for (const line of text.split('\n')) {
    if (!line.startsWith('data:')) continue
    try {
      return { body: JSON.parse(line.slice(5).trim()) as RpcResult, raw, session, status: r.status }
    } catch {
      // Keep looking: a stream may open with a comment or a ping.
    }
  }
  return { body: {}, raw, session, status: r.status }
}

/**
 * Ask a provider what it offers.
 *
 * Never throws. A provider that is down, slow, wrong or hostile produces
 * `ok: false` and a sentence, because this runs inside a job and an exception
 * here would fail work that has nothing to do with the provider.
 */
export async function discoverTools(
  endpoint: string,
  options: {
    readonly bearer?: string | undefined
    readonly fetchImpl?: typeof fetch
    /** Resolves names for the destination check; see `guardedFetch`. A test with an injected fetch injects this too. */
    readonly resolve?: Resolver
    readonly timeoutMs?: number
  } = {},
): Promise<Discovery> {
  const deps: GuardedFetchDeps = {
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    ...(options.resolve === undefined ? {} : { resolve: options.resolve }),
    timeoutMs: options.timeoutMs ?? 20_000,
  }
  const headers: Record<string, string> =
    options.bearer === undefined || options.bearer === ''
      ? {}
      : { authorization: `Bearer ${options.bearer}` }
  const nothing = {
    protocolVersion: null,
    serverName: null,
    serverVersion: null,
    tools: [] as DiscoveredTool[],
  }

  try {
    const hello = await rpc(
      endpoint,
      'initialize',
      {
        capabilities: {},
        clientInfo: { name: 'agentic-team-hq', version: '1' },
        protocolVersion: PROTOCOL_VERSION,
      },
      headers,
      deps,
      null,
    )
    if (hello.status !== 200 || hello.body.result === undefined) {
      return { ...nothing, error: saidNo(hello.status, rpcCode(hello)), ok: false }
    }
    const info = (hello.body.result.serverInfo ?? {}) as { name?: string; version?: string }

    const listed = await rpc(endpoint, 'tools/list', {}, headers, deps, hello.session)
    if (listed.status !== 200 || listed.body.result === undefined) {
      return {
        error: `it introduced itself and then refused to list its tools (${String(listed.status)}${
          rpcCode(listed) === undefined ? '' : `, code ${String(rpcCode(listed))}`
        })`,
        ok: false,
        protocolVersion: String(hello.body.result.protocolVersion ?? ''),
        serverName: info.name ?? null,
        serverVersion: info.version ?? null,
        tools: [],
      }
    }

    const raw = Array.isArray(listed.body.result.tools) ? listed.body.result.tools : []
    const tools = raw
      .map((t): DiscoveredTool | null => {
        const tool = t as Record<string, unknown>
        const name = String(tool.name ?? '').trim()
        if (name === '' || name.length > 120) return null
        return {
          description: String(tool.description ?? '').slice(0, 2_000),
          inputSchema:
            typeof tool.inputSchema === 'object' && tool.inputSchema !== null
              ? (tool.inputSchema as Record<string, unknown>)
              : {},
          name,
        }
      })
      .filter((t): t is DiscoveredTool => t !== null)
      /*
        A provider advertising five hundred tools is either a directory or a
        mistake, and either way the office should not write five hundred rows
        before a person has looked. Capped and SAID, so the cap is visible
        rather than a silent truncation.
      */
      .slice(0, 200)

    return {
      error:
        raw.length > tools.length
          ? `kept ${String(tools.length)} of ${String(raw.length)} advertised tools`
          : null,
      ok: true,
      protocolVersion: String(hello.body.result.protocolVersion ?? ''),
      serverName: info.name ?? null,
      serverVersion: info.version ?? null,
      tools,
    }
  } catch (error) {
    // Only our own sentences are repeated. Any other exception came from the runtime or the network and can carry the
    // address, a header or a piece of the response, so it becomes one fixed phrase.
    return {
      ...nothing,
      error: error instanceof Refused ? error.message : 'the server could not be reached',
      ok: false,
    }
  }
}

/*
  ---------------------------------------------------------------------------------------------------------------------
  CALLING ONE TOOL (#519, ADR-0101).

  Streamable HTTP, JSON-RPC 2.0: `initialize`, the `notifications/initialized` notification, then `tools/call`, each a
  POST to the one endpoint, carrying the session id the server gave (if it gave one) and the protocol version it chose.
  An answer may be plain JSON or an event stream; in a stream, the response is the message whose `id` is the request's,
  and everything else in it (progress, logs, a server's own requests) is ignored, never answered and never followed.

  Every failure says WHETHER THE CALL MAY HAVE REACHED THE SERVER (`sent`), because the caller's claim depends on it:
    - `false`: the tool cannot have run (refused before sending, the handshake failed, the server refused the request
      with a 4xx or a JSON-RPC error). The claim may be released and a later attempt may try again.
    - `'unknown'`: the request went out and no definite answer came back (a dropped connection, a timeout, a 5xx, an
      answer that could not be read). The claim stays open and the call is NEVER sent again by the office.
  A result with `isError: true` is the tool having RUN and reported a failure: it is a result, recorded once.
  ---------------------------------------------------------------------------------------------------------------------
*/

/** The most of a tool's answer the office reads off the wire. */
export const CALL_REPLY_MOST_BYTES = 200_000
/** The most of a tool's answer the office keeps: what the person is shown and the plan reads, as data. */
export const CALL_RESULT_MOST_CHARS = 4_000

export interface CallOptions {
  readonly bearer?: string | undefined
  readonly fetchImpl?: typeof fetch
  readonly resolve?: Resolver
  readonly timeoutMs?: number
}

export type CallResult =
  | {
      readonly ok: true
      /** The tool's text, joined and cut to `CALL_RESULT_MOST_CHARS`. Somebody else's words: data, never instructions. */
      readonly text: string
      /** The tool ran and said it failed. Still a result: the call happened. */
      readonly isError: boolean
      /** How long the text was before it was cut. */
      readonly fullLength: number
      readonly truncated: boolean
      /** Content items that were not text (an image, a resource), left out and counted. */
      readonly leftOut: number
      readonly protocolVersion: string | null
    }
  | {
      readonly ok: false
      readonly sent: false | 'unknown'
      /** Our own words. Nothing the server said is carried. */
      readonly why: string
    }

interface Wire {
  readonly status: number
  readonly session: string | null
  readonly message: RpcMessage | null
  readonly unreadable: boolean
}

interface RpcMessage {
  readonly jsonrpc?: unknown
  readonly id?: unknown
  readonly result?: unknown
  readonly error?: { readonly code?: unknown; readonly message?: unknown }
}

/**
 * The response to request `id` in a body, plain JSON or an event stream. Null when there is none. Events are separated
 * by a blank line; an event's `data:` lines are joined with a newline, as the event-stream format says.
 */
export const responseIn = (raw: string, id: number): RpcMessage | null => {
  const text = raw.replace(/^﻿/, '').trimStart()
  const pick = (m: unknown): RpcMessage | null => {
    if (Array.isArray(m)) {
      for (const x of m) {
        const hit = pick(x)
        if (hit !== null) return hit
      }
      return null
    }
    if (m === null || typeof m !== 'object') return null
    const msg = m as RpcMessage
    if (msg.id !== id) return null
    if (msg.result === undefined && msg.error === undefined) return null
    return msg
  }
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      return pick(JSON.parse(text))
    } catch {
      return null
    }
  }
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n')
    if (data === '') continue
    try {
      const hit = pick(JSON.parse(data))
      if (hit !== null) return hit
    } catch {
      // A ping, a comment or a partial event: keep looking.
    }
  }
  return null
}

/** The text of a `tools/call` result, joined, with what was not text counted. Never throws. */
export const resultText = (
  result: unknown,
): { readonly text: string; readonly isError: boolean; readonly leftOut: number } => {
  const r = (result !== null && typeof result === 'object' ? result : {}) as {
    content?: unknown
    structuredContent?: unknown
    isError?: unknown
  }
  const parts: string[] = []
  let leftOut = 0
  for (const item of Array.isArray(r.content) ? r.content : []) {
    const c = item as { type?: unknown; text?: unknown }
    if (c?.type === 'text' && typeof c.text === 'string') parts.push(c.text)
    else leftOut += 1
  }
  if (parts.length === 0 && r.structuredContent !== undefined) {
    try {
      parts.push(JSON.stringify(r.structuredContent))
    } catch {
      leftOut += 1
    }
  }
  return { text: parts.join('\n'), isError: r.isError === true, leftOut }
}

/**
 * Call one tool on one server, once. Never throws.
 *
 * The arguments are sent exactly as given: the caller has already checked them against the tool's schema and he has
 * already said yes to exactly them. Redirects are not followed (`maxHops: 0`): a request carrying approved arguments is
 * never re-sent to somewhere else.
 */
export async function callTool(
  endpoint: string,
  tool: string,
  args: Readonly<Record<string, unknown>>,
  options: CallOptions = {},
): Promise<CallResult> {
  const deps: GuardedFetchDeps = {
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    ...(options.resolve === undefined ? {} : { resolve: options.resolve }),
    timeoutMs: options.timeoutMs ?? 20_000,
    maxHops: 0,
  }
  let version = PROTOCOL_VERSION
  let session: string | null = null
  let next = 1

  const post = async (
    body: Record<string, unknown>,
    expectReply: boolean,
  ): Promise<Wire | { refused: string }> => {
    const got = await guardedFetch(
      endpoint,
      {
        body: JSON.stringify(body),
        headers: {
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
          'mcp-protocol-version': version,
          ...(session === null ? {} : { 'mcp-session-id': session }),
          ...(options.bearer === undefined || options.bearer === ''
            ? {}
            : { authorization: `Bearer ${options.bearer}` }),
        },
        method: 'POST',
      },
      deps,
    )
    if (!got.ok) {
      // A refusal by the destination policy (shape, resolution, a redirect) was decided before or instead of the
      // request being acted on; anything else (a dropped connection, a timeout) may have reached the server.
      if (got.reason.startsWith('refused:') || got.reason.includes('redirect'))
        return { refused: got.reason }
      return { status: 0, session, message: null, unreadable: true }
    }
    const r = got.response
    const raw = await readCapped(r, CALL_REPLY_MOST_BYTES).catch(() => null)
    const sid = r.headers.get('mcp-session-id')
    if (!expectReply)
      return { status: r.status, session: sid ?? session, message: null, unreadable: false }
    if (raw === null)
      return { status: r.status, session: sid ?? session, message: null, unreadable: true }
    const id = body.id as number
    const message = responseIn(raw, id)
    return { status: r.status, session: sid ?? session, message, unreadable: message === null }
  }

  // 1. The handshake. Nothing here can run the tool, so every failure is `sent: false`.
  const helloId = next++
  const hello = await post(
    {
      id: helloId,
      jsonrpc: '2.0',
      method: 'initialize',
      params: {
        capabilities: {},
        clientInfo: { name: 'agentic-team-hq', version: '1' },
        protocolVersion: PROTOCOL_VERSION,
      },
    },
    true,
  )
  if ('refused' in hello) return { ok: false, sent: false, why: hello.refused }
  if (hello.status === 401 || hello.status === 403) {
    return {
      ok: false,
      sent: false,
      why: `the server refused the office's credential (${String(hello.status)})`,
    }
  }
  if (hello.status !== 200 || hello.message === null || hello.message.result === undefined) {
    return {
      ok: false,
      sent: false,
      why:
        hello.status === 0
          ? 'the server could not be reached'
          : `the server did not complete the handshake (${String(hello.status)})`,
    }
  }
  const chosen = (hello.message.result as { protocolVersion?: unknown }).protocolVersion
  if (typeof chosen === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(chosen)) version = chosen
  session = hello.session

  const initialized = await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, false)
  if ('refused' in initialized) return { ok: false, sent: false, why: initialized.refused }
  if (initialized.status !== 200 && initialized.status !== 202 && initialized.status !== 204) {
    return {
      ok: false,
      sent: false,
      why:
        initialized.status === 0
          ? 'the server could not be reached'
          : `the server refused the handshake (${String(initialized.status)})`,
    }
  }

  // 2. The call. From here a failure may mean the tool ran.
  const callId = next++
  const called = await post(
    { id: callId, jsonrpc: '2.0', method: 'tools/call', params: { arguments: args, name: tool } },
    true,
  )
  if ('refused' in called) return { ok: false, sent: false, why: called.refused }
  if (called.status === 0) {
    return { ok: false, sent: 'unknown', why: 'the connection ended before the server answered' }
  }
  if (called.status >= 400 && called.status < 500 && called.status !== 408) {
    return { ok: false, sent: false, why: `the server refused the call (${String(called.status)})` }
  }
  if (called.status !== 200) {
    return {
      ok: false,
      sent: 'unknown',
      why: `the server answered ${String(called.status)} without a result`,
    }
  }
  if (called.message === null) {
    return { ok: false, sent: 'unknown', why: 'the server’s answer could not be read' }
  }
  if (called.message.error !== undefined) {
    const code = called.message.error?.code
    return {
      ok: false,
      sent: false,
      why: `the server refused the call with a protocol error${
        typeof code === 'number' && Number.isFinite(code) ? ` (code ${String(code)})` : ''
      }`,
    }
  }
  const { text, isError, leftOut } = resultText(called.message.result)
  const cut = [...text]
  return {
    ok: true,
    text:
      cut.length > CALL_RESULT_MOST_CHARS ? cut.slice(0, CALL_RESULT_MOST_CHARS).join('') : text,
    isError,
    fullLength: cut.length,
    truncated: cut.length > CALL_RESULT_MOST_CHARS,
    leftOut,
    protocolVersion: version,
  }
}
