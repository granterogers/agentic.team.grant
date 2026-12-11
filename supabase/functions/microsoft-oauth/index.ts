/**
 * Connecting an office's own Microsoft To Do (1191, ADR-0103).
 *
 * Grant, 11 December 2026: *"I want the application to integrate with Microsoft To Do. That's very important."*
 *
 * ## One endpoint
 *
 *   /callback → consume the one-time state, exchange the code (with its PKCE verifier), store the refresh token, go back
 *
 * There is no /start here. Connecting begins in Settings, through hq-api's `microsoft_todo_connect`, which asks the
 * database (`hq_microsoft_connect_start`) for Microsoft's consent address: the state and the PKCE verifier are minted
 * there, for a verified person of the office, and the verifier never leaves the database until this callback consumes
 * the state. A callback is reachable by anybody with the URL, so nothing in the request is trusted to name an office:
 * the consumed state does.
 *
 * ## What is kept, and where
 *
 * Only the REFRESH token, in the vault, under a name that carries the office (`microsoft.todo.<office>.refresh_token`),
 * written by `microsoft_todo_store`, which accepts it only for the state this callback has just consumed. The access
 * token is used once, to ask Microsoft who the account is, and dropped. Nothing here logs a token, a code or a secret.
 *
 * ## Why a page in the app and not here
 *
 * The shared `*.supabase.co` functions domain serves no HTML (google-oauth records what that cost, 0486), so the person is
 * sent back to Team HQ with `?microsoft=connected|refused|failed`, and only when there is no app address to go to is a
 * sentence of plain text the answer.
 */

const DB_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token'
const SCOPES = 'offline_access Tasks.ReadWrite User.Read'

const rpc = async (fn: string, args: Record<string, unknown> = {}): Promise<unknown> => {
  const response = await fetch(`${DB_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  })
  if (!response.ok) throw new Error(`upstream ${String(response.status)}`)
  return await response.json()
}

const backToApp = async (
  outcome: string,
  extra: Record<string, string> = {},
): Promise<Response | null> => {
  const base = String(await rpc('app_base_url', {}).catch(() => ''))
  if (base === '' || !base.startsWith('https://')) return null
  const to = new URL(base)
  to.searchParams.set('microsoft', outcome)
  for (const [k, v] of Object.entries(extra)) if (v !== '') to.searchParams.set(k, v)
  return new Response(null, { status: 302, headers: { location: to.toString() } })
}

const plainly = (body: string, status = 200): Response =>
  new Response(`${body}\n`, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })

/** Microsoft's own words, cut to the first sentence: they carry an AADSTS code and a trace id, never a credential. */
const firstLine = (s: string): string => s.split(/\r?\n/)[0]?.slice(0, 160) ?? ''

Deno.serve(async (request: Request): Promise<Response> => {
  const url = new URL(request.url)
  const path = url.pathname.replace(/^.*?\/microsoft-oauth/, '')
  if (path !== '/callback')
    return plainly('Nothing here. Connect Microsoft To Do from Settings in Team HQ.', 404)

  const error = url.searchParams.get('error')
  if (error !== null) {
    // A person pressing Cancel on Microsoft's screen is "access_denied": nothing was changed, and that is the answer.
    const why = firstLine(url.searchParams.get('error_description') ?? error)
    return (await backToApp('refused', { why })) ?? plainly(`Microsoft said no: ${why}`, 400)
  }
  const code = url.searchParams.get('code') ?? ''
  if (code === '') return plainly('No code came back from Microsoft, so nothing was changed.', 400)
  const state = url.searchParams.get('state') ?? ''

  /*
    THE STATE IS CONSUMED BEFORE THE CODE IS EXCHANGED. Consuming marks it used in the statement that checks it, so a
    replayed callback is refused; an unknown, expired and used state all answer null alike.
  */
  const held = (await rpc('microsoft_oauth_consume', { p_state: state }).catch(() => null)) as {
    office?: string
    verifier?: string
    client_id?: string
    client_secret?: string
    redirect_uri?: string
  } | null
  if (held === null || typeof held.office !== 'string' || held.office === '') {
    return (
      (await backToApp('refused', {
        why: 'This connection was not started from Settings, or it took longer than ten minutes.',
      })) ??
      plainly(
        'This connection was not started from Settings (or took over ten minutes), so nothing was changed.',
        400,
      )
    )
  }
  if (!held.client_id || !held.client_secret || !held.verifier || !held.redirect_uri) {
    return (
      (await backToApp('failed', {
        why: 'The Microsoft app is not registered in Settings yet.',
      })) ??
      plainly('The Microsoft app is not registered in Settings yet, so nothing was changed.', 400)
    )
  }

  let exchange: Response
  try {
    exchange = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: held.client_id,
        client_secret: held.client_secret,
        code,
        code_verifier: held.verifier,
        redirect_uri: held.redirect_uri,
        grant_type: 'authorization_code',
        scope: SCOPES,
      }).toString(),
      signal: AbortSignal.timeout(20_000),
    })
  } catch {
    return (
      (await backToApp('failed', {
        why: 'Microsoft did not answer. Try Connect again in a minute.',
      })) ??
      plainly('Microsoft did not answer, so nothing was changed. Try again in a minute.', 502)
    )
  }
  const tokens = (await exchange.json().catch(() => ({}))) as {
    refresh_token?: string
    access_token?: string
    error?: string
    error_description?: string
  }
  if (!exchange.ok || typeof tokens.refresh_token !== 'string' || tokens.refresh_token === '') {
    // The common causes, named: a redirect URI that differs by a character (AADSTS50011), a secret that expired
    // (AADSTS7000222), or no offline_access granted, which is the "no refresh token" case.
    const why = firstLine(
      tokens.error_description ?? tokens.error ?? 'Microsoft returned no refresh token.',
    )
    return (
      (await backToApp('failed', { why })) ??
      plainly(`Could not finish connecting Microsoft To Do. ${why}`, 400)
    )
  }

  // Who the account is, so Settings can say "connected as ...". Optional: a failure here does not undo the consent.
  let account = ''
  if (typeof tokens.access_token === 'string' && tokens.access_token !== '') {
    const me = await fetch(
      'https://graph.microsoft.com/v1.0/me?$select=userPrincipalName,mail,displayName',
      {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
        signal: AbortSignal.timeout(10_000),
      },
    ).catch(() => null)
    if (me?.ok) {
      const who = (await me.json().catch(() => ({}))) as {
        mail?: string
        userPrincipalName?: string
      }
      account = String(who.mail ?? who.userPrincipalName ?? '').slice(0, 200)
    }
  }

  const stored = (await rpc('microsoft_todo_store', {
    p_state: state,
    p_refresh_token: tokens.refresh_token,
    p_account: account,
  }).catch(() => null)) as { stored?: boolean; error?: string } | null
  if (stored?.stored !== true) {
    const why = String(stored?.error ?? 'the connection could not be saved')
    return (
      (await backToApp('failed', { why })) ?? plainly(`Could not finish connecting: ${why}.`, 500)
    )
  }
  return (
    (await backToApp('connected', account === '' ? {} : { as: account })) ??
    plainly(
      'Microsoft To Do is connected. Your lists appear in Team HQ within a few minutes. You can close this tab.',
    )
  )
})
