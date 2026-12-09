/**
 * The MCP consent: a sign-in with an email and a PIN, never a pasted token (#511, ADR-0091).
 *
 * The consent page used to ask for a pasted secret: a Supabase session (bound to its login's office) or the machine key
 * (bound to the TEST office). Now it asks for what the page asks for - the email and the PIN the person chose - and the
 * office the code is issued for is the one THEIR LOGIN resolves to, inside the database (migration 1168,
 * `app.mcp_consent_with_pin`). Nothing in the form names an office, and nothing the edge function sends does either.
 *
 * How the PIN is checked, and why here and there:
 *   - the PIN is hashed HERE with the login's salt (PBKDF2-SHA256, `src/auth/pin.ts`, the code the signin function runs),
 *     so the PIN itself never leaves the edge function and never reaches a SQL statement;
 *   - the HASH is compared in the database under a row lock, with the same wrong-try counter the signin function keeps
 *     (five wrong PINs lock the login for fifteen minutes), so the consent page is not a second, uncounted place to guess.
 *
 * A pasted token is refused before anything is asked of the database. The PIN and the email are never logged.
 *
 * Plain TypeScript with no Deno or DOM dependency, so vitest drives the very code the function runs.
 */

import { normaliseEmail } from '../auth/password.ts'
import { hashPin, PIN_PATTERN } from '../auth/pin.ts'

/** Every refusal that could say whether an address has a PIN, or is a member, is this one sentence. */
export const CONSENT_REFUSED = 'That email and PIN were not accepted. Check them and try again.'
export const CONSENT_LOCKED = 'Too many wrong PINs. Try again in fifteen minutes.'
export const CONSENT_PASTED =
  'Sign in with your email and PIN. A pasted token is not accepted here any more.'
export const CONSENT_UNAVAILABLE =
  'The office could not check that just now. Try again in a minute.'
export const CONSENT_OTHER_OFFICE =
  'This application is already connected to another office, so it cannot be connected to yours.'

/** The fields the old page took a pasted secret in. Their presence alone is a refusal. */
export const PASTED_FIELDS: readonly string[] = ['hq_password', 'token', 'session', 'access_token']

/** The fields this page asks for, which are never carried back into the form as hidden values. */
const ASKED_FIELDS: readonly string[] = ['email', 'pin']

export type ConsentRpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>

export interface ConsentCode {
  readonly clientId: string
  readonly redirectUri: string
  readonly codeSha256: string
  readonly challenge: string
  readonly resource: string | null
}

export type ConsentOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: number; readonly sentence: string }

/** What the form offered: a pasted token, something that cannot be an email and PIN, or an email and PIN to check. */
export type ConsentForm =
  | { readonly kind: 'pasted' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'sign-in'; readonly email: string; readonly pin: string }

export const consentForm = (form: URLSearchParams): ConsentForm => {
  if (PASTED_FIELDS.some((f) => form.has(f))) return { kind: 'pasted' }
  const email = normaliseEmail(form.get('email') ?? '')
  const pin = form.get('pin') ?? ''
  if (email === null || !PIN_PATTERN.test(pin)) return { kind: 'invalid' }
  return { kind: 'sign-in', email, pin }
}

/** The database's answer as an outcome: issued, or a refusal with the sentence and status the page shows. */
export const consentRefusal = (answer: unknown): ConsentOutcome => {
  const a = (answer ?? {}) as { ok?: unknown; reason?: unknown; error?: unknown }
  if (a.ok === true) return { ok: true }
  if (typeof a.error === 'string' && a.error !== '')
    return { ok: false, status: 400, sentence: consentSentence(a.error) }
  if (a.reason === 'locked') return { ok: false, status: 429, sentence: CONSENT_LOCKED }
  if (a.reason === 'client_of_another_office')
    return { ok: false, status: 400, sentence: CONSENT_OTHER_OFFICE }
  return { ok: false, status: 401, sentence: CONSENT_REFUSED }
}

/** The sentence for an OAuth error the issuing step returned. */
export const consentSentence = (error: string): string =>
  error === 'invalid_redirect_uri'
    ? 'That application asked to be sent back to an address it did not register.'
    : error === 'invalid_client'
      ? 'That application is not registered here.'
      : 'That request could not be completed.'

/**
 * Sign the person in with their email and PIN and, if it is right, issue the code for THEIR office. The office is never
 * an argument: `mcp_consent_with_pin` resolves it from the login.
 */
export async function signInAndIssue(
  form: URLSearchParams,
  code: ConsentCode,
  rpc: ConsentRpc,
  hash: (pin: string, salt: string) => Promise<string> = hashPin,
): Promise<ConsentOutcome> {
  const offered = consentForm(form)
  if (offered.kind === 'pasted') return { ok: false, status: 401, sentence: CONSENT_PASTED }
  if (offered.kind === 'invalid') return { ok: false, status: 401, sentence: CONSENT_REFUSED }
  try {
    const salt = await rpc('mcp_consent_pin_salt', { p_email: offered.email })
    if (typeof salt !== 'string' || !/^[0-9a-f]{32}$/.test(salt))
      return { ok: false, status: 503, sentence: CONSENT_UNAVAILABLE }
    const answer = await rpc('mcp_consent_with_pin', {
      p_email: offered.email,
      p_pin_hash: await hash(offered.pin, salt),
      p_client_id: code.clientId,
      p_redirect_uri: code.redirectUri,
      p_code_sha256: code.codeSha256,
      p_code_challenge: code.challenge,
      p_resource: code.resource,
    })
    return consentRefusal(answer)
  } catch {
    // Nothing about the failure is logged: the request carried an email and a PIN.
    return { ok: false, status: 503, sentence: CONSENT_UNAVAILABLE }
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** The request the client made, to carry through the sign-in as hidden fields: never a typed or pasted secret. */
export const carriedParams = (params: URLSearchParams): [string, string][] =>
  [...params.entries()].filter(([k]) => !ASKED_FIELDS.includes(k) && !PASTED_FIELDS.includes(k))

/**
 * The consent page. Names the client asking, because "some application wants access" is not consent - and this is the
 * only moment the person can notice that something they did not install is asking for their office. Hand-written HTML,
 * no script. Inputs are 16px so iOS Safari does not zoom on focus.
 */
export const consentPage = (
  clientName: string,
  params: URLSearchParams,
  error?: string,
): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Authorise ${escapeHtml(clientName)}</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    margin: 0; min-height: 100vh; display: grid; place-items: center;
    background: #0f1115; color: #e8eaed; padding: 24px; box-sizing: border-box; }
  .card { width: 100%; max-width: 380px; background: #171a21; border: 1px solid #262a33;
    border-radius: 14px; padding: 26px; box-sizing: border-box; }
  h1 { font-size: 17px; margin: 0 0 4px; }
  p { color: #9aa3b2; margin: 0 0 18px; font-size: 13px; }
  b { color: #e8eaed; }
  ul { color: #9aa3b2; font-size: 13px; padding-left: 18px; margin: 0 0 18px; }
  label { display: block; font-size: 13px; color: #9aa3b2; margin: 12px 0 6px; }
  input { width: 100%; box-sizing: border-box; min-height: 44px; padding: 11px 12px; font: inherit; font-size: 16px;
    border: 1px solid #2c313b; border-radius: 9px; background: #0f1115; color: #e8eaed; }
  button { width: 100%; min-height: 44px; margin-top: 16px; padding: 11px; font: inherit; font-weight: 600;
    border: 0; border-radius: 9px; background: #4f7cff; color: #fff; cursor: pointer; }
  .err { color: #ff8a8a; font-size: 13px; margin-top: 12px; }
</style></head><body>
<form class="card" method="POST">
  <h1>Authorise <b>${escapeHtml(clientName)}</b></h1>
  <p>It is asking to connect to your office. If you did not just start this, close the page.</p>
  <ul>
    <li>Read your projects, documents and staff</li>
    <li>Add documents and ask the team for work</li>
  </ul>
  ${carriedParams(params)
    .map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`)
    .join('')}
  <p>Sign in with the email and PIN you use for Team HQ. It connects to the office you sign in to.</p>
  <label for="email">Email</label>
  <input id="email" type="email" name="email" required autofocus autocomplete="username"
    inputmode="email" autocapitalize="off" spellcheck="false">
  <label for="pin">PIN</label>
  <input id="pin" type="password" name="pin" required autocomplete="current-password"
    inputmode="numeric" pattern="[0-9]{4,8}" minlength="4" maxlength="8">
  <button type="submit">Sign in and allow</button>
  ${error === undefined ? '' : `<div class="err" role="alert">${escapeHtml(error)}</div>`}
</form></body></html>`
