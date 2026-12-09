/**
 * The MCP consent is a sign-in with an email and a PIN, never a pasted token (#511, ADR-0091).
 *
 * `src/mcp/consent.ts` is the code the mcp edge function runs for POST /authorize. These tests drive it with a stand-in
 * database (the real one is driven by scripts/isolated/mcp-consent-signin.ts) and hold three things:
 *   - a pasted token is refused before the database is asked anything;
 *   - nothing the edge function sends names an office: the office is the database's to resolve from the login;
 *   - the PIN never leaves the function, only its PBKDF2 hash with the login's salt does.
 * And the counter the database keeps (migration 1168) is held to the one src/auth/pin.ts defines.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { hashPin, LOCK_MS, MAX_WRONG_TRIES } from '../../src/auth/pin.ts'
import {
  CONSENT_LOCKED,
  CONSENT_OTHER_OFFICE,
  CONSENT_PASTED,
  CONSENT_REFUSED,
  CONSENT_UNAVAILABLE,
  type ConsentCode,
  carriedParams,
  consentForm,
  consentPage,
  consentRefusal,
  signInAndIssue,
} from '../../src/mcp/consent.ts'

const SALT = '0123456789abcdef0123456789abcdef'
const CODE: ConsentCode = {
  clientId: 'client-1',
  redirectUri: 'https://client.example/cb',
  codeSha256: 'c'.repeat(64),
  challenge: 'challenge',
  resource: null,
}
const SESSION = `${'h'.repeat(24)}.${'p'.repeat(40)}.${'s'.repeat(24)}`
const cheapHash = async (pin: string, salt: string) => `hash(${pin},${salt})`

/** A stand-in database that records every call and answers the consent with what the test says. */
const database = (consentAnswer: unknown = { ok: true }, salt: unknown = SALT) => {
  const calls: { fn: string; args: Record<string, unknown> }[] = []
  const rpc = (fn: string, args: Record<string, unknown>) => {
    calls.push({ fn, args })
    return Promise.resolve(fn === 'mcp_consent_pin_salt' ? salt : consentAnswer)
  }
  return { calls, rpc }
}
const form = (fields: Record<string, string>) =>
  new URLSearchParams({ client_id: 'client-1', redirect_uri: CODE.redirectUri, ...fields })

describe('R511 a pasted token is refused before the database is asked', () => {
  it.each([
    ['a session in the old field', { hq_password: SESSION }],
    ['the machine key in the old field', { hq_password: 'machine-key' }],
    ['an empty old field', { hq_password: '' }],
    [
      'a token beside a right email and PIN',
      { email: 'a@example.com', pin: '4821', hq_password: SESSION },
    ],
    ['an access_token field', { email: 'a@example.com', pin: '4821', access_token: SESSION }],
  ])('%s', async (_label, fields) => {
    const db = database()
    const out = await signInAndIssue(form(fields), CODE, db.rpc, cheapHash)
    expect(out).toEqual({ ok: false, status: 401, sentence: CONSENT_PASTED })
    expect(db.calls).toEqual([])
  })

  it('a token typed as the PIN is not a PIN, and the database is not asked', async () => {
    const db = database()
    const out = await signInAndIssue(
      form({ email: 'a@example.com', pin: SESSION }),
      CODE,
      db.rpc,
      cheapHash,
    )
    expect(out).toEqual({ ok: false, status: 401, sentence: CONSENT_REFUSED })
    expect(db.calls).toEqual([])
  })

  it.each([
    ['no email', { pin: '4821' }],
    ['not an email', { email: 'nobody', pin: '4821' }],
    ['no PIN', { email: 'a@example.com' }],
    ['a PIN too short', { email: 'a@example.com', pin: '123' }],
    ['a PIN with letters', { email: 'a@example.com', pin: '12ab' }],
  ])('%s is refused without asking the database', async (_label, fields) => {
    const db = database()
    expect(await signInAndIssue(form(fields), CODE, db.rpc, cheapHash)).toEqual({
      ok: false,
      status: 401,
      sentence: CONSENT_REFUSED,
    })
    expect(db.calls).toEqual([])
  })
})

describe('R511 a sign-in issues the code for the office the database resolves, never one named', () => {
  it('asks for the salt, then sends the hash of the PIN, and names no office', async () => {
    const db = database()
    const out = await signInAndIssue(
      form({
        email: '  A@Example.com ',
        pin: '482913',
        office_id: 'office-b',
        office: 'office-b',
        p_office: 'office-b',
      }),
      CODE,
      db.rpc,
      cheapHash,
    )
    expect(out).toEqual({ ok: true })
    expect(db.calls.map((c) => c.fn)).toEqual(['mcp_consent_pin_salt', 'mcp_consent_with_pin'])
    expect(db.calls[0]?.args).toEqual({ p_email: 'a@example.com' })
    expect(db.calls[1]?.args).toEqual({
      p_email: 'a@example.com',
      p_pin_hash: `hash(482913,${SALT})`,
      p_client_id: 'client-1',
      p_redirect_uri: CODE.redirectUri,
      p_code_sha256: CODE.codeSha256,
      p_code_challenge: 'challenge',
      p_resource: null,
    })
    const sent = JSON.stringify(db.calls)
    expect(sent).not.toContain('office')
    // The PIN itself is never sent: only its hash.
    expect(db.calls.some((c) => Object.values(c.args).includes('482913'))).toBe(false)
  })

  it('the hash sent is the PBKDF2 hash the signin function stores (src/auth/pin.ts)', async () => {
    const db = database()
    await signInAndIssue(form({ email: 'a@example.com', pin: '4821' }), CODE, db.rpc)
    expect(db.calls[1]?.args.p_pin_hash).toBe(await hashPin('4821', SALT))
    expect(db.calls[1]?.args.p_pin_hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it.each([
    [{ ok: false, reason: 'refused' }, 401, CONSENT_REFUSED],
    [{ ok: false, reason: 'not_a_member' }, 401, CONSENT_REFUSED],
    [{ ok: false, reason: 'no_office' }, 401, CONSENT_REFUSED],
    [{ ok: false, reason: 'locked' }, 429, CONSENT_LOCKED],
    [{ ok: false, reason: 'client_of_another_office' }, 400, CONSENT_OTHER_OFFICE],
    [
      { error: 'invalid_redirect_uri' },
      400,
      'That application asked to be sent back to an address it did not register.',
    ],
    [{ error: 'invalid_client' }, 400, 'That application is not registered here.'],
    [null, 401, CONSENT_REFUSED],
    ['something odd', 401, CONSENT_REFUSED],
  ])('the answer %j is shown as %i', async (answer, status, sentence) => {
    const db = database(answer)
    expect(
      await signInAndIssue(form({ email: 'a@example.com', pin: '4821' }), CODE, db.rpc, cheapHash),
    ).toEqual({
      ok: false,
      status,
      sentence,
    })
    expect(consentRefusal(answer)).toEqual({ ok: false, status, sentence })
  })

  it('a refusal never says whether the address has a PIN or is a member', () => {
    const sentences = ['refused', 'not_a_member', 'no_office'].map(
      (reason) => (consentRefusal({ ok: false, reason }) as { sentence: string }).sentence,
    )
    expect(new Set(sentences).size).toBe(1)
  })

  it('a salt that is not the shape of a salt, or a database that fails, is "could not check", and nothing is logged', async () => {
    const odd = database({ ok: true }, null)
    expect(
      await signInAndIssue(form({ email: 'a@example.com', pin: '4821' }), CODE, odd.rpc, cheapHash),
    ).toEqual({
      ok: false,
      status: 503,
      sentence: CONSENT_UNAVAILABLE,
    })
    expect(odd.calls.map((c) => c.fn)).toEqual(['mcp_consent_pin_salt'])
    const logged: unknown[] = []
    const original = console.error
    console.error = (...a: unknown[]) => logged.push(a)
    try {
      const out = await signInAndIssue(
        form({ email: 'a@example.com', pin: '4821' }),
        CODE,
        () => Promise.reject(new Error('upstream 500')),
        cheapHash,
      )
      expect(out).toEqual({ ok: false, status: 503, sentence: CONSENT_UNAVAILABLE })
    } finally {
      console.error = original
    }
    expect(logged).toEqual([])
  })
})

describe('R511 the consent page asks for an email and a PIN, and carries no secret', () => {
  const params = new URLSearchParams({
    client_id: 'client-1',
    redirect_uri: 'https://client.example/cb',
    state: 'st',
    email: 'typed@example.com',
    pin: '4821',
    hq_password: SESSION,
  })
  const page = consentPage('Claude <b>', params, 'That email and PIN were not accepted.')

  it('has an email field and a PIN field, and no token field', () => {
    expect(page).toContain('name="email"')
    expect(page).toContain('name="pin"')
    expect(page).toContain('inputmode="numeric"')
    expect(page).not.toContain('hq_password')
    expect(page).not.toMatch(/sign-in token/i)
  })

  it('carries the request through but never the typed email, the PIN or a pasted token', () => {
    expect(carriedParams(params).map(([k]) => k)).toEqual(['client_id', 'redirect_uri', 'state'])
    expect(page).not.toContain('typed@example.com')
    expect(page).not.toContain('value="4821"')
    expect(page).not.toContain(SESSION)
  })

  it('escapes the client name, shows the refusal, runs no script, and keeps inputs at 16px', () => {
    expect(page).toContain('Claude &lt;b&gt;')
    expect(page).toContain('role="alert"')
    expect(page).not.toMatch(/<script/i)
    expect(page).toMatch(/input \{[^}]*font-size: 16px/)
  })

  it('consentForm reads the sign-in and nothing else', () => {
    expect(consentForm(new URLSearchParams({ email: 'A@B.co', pin: '12345678' }))).toEqual({
      kind: 'sign-in',
      email: 'a@b.co',
      pin: '12345678',
    })
    expect(consentForm(new URLSearchParams({ token: 'x' }))).toEqual({ kind: 'pasted' })
  })
})

describe('R511 the edge function and the database keep the signin function rules', () => {
  const edge = readFileSync('supabase/functions/mcp/index.ts', 'utf8')
  const migration = readFileSync(
    'migrations/1168_an_mcp_consent_is_a_sign_in_and_binds_the_signed_in_office.sql',
    'utf8',
  )

  it('the edge function no longer reads a pasted secret or names an office for a code', () => {
    expect(edge).not.toContain('hq_password')
    expect(edge).not.toContain('resolveSpeaker')
    expect(edge).not.toContain('resolve_machine_office')
    expect(edge).not.toContain("'mcp_issue_code'")
    expect(edge).toContain('signInAndIssue(')
  })

  it('the database counter is the one src/auth/pin.ts defines', () => {
    expect(MAX_WRONG_TRIES).toBe(5)
    expect(LOCK_MS).toBe(15 * 60 * 1000)
    expect(migration).toContain(`v_fails >= ${String(MAX_WRONG_TRIES)}`)
    expect(migration).toContain(`interval '${String(LOCK_MS / 60_000)} minutes'`)
  })

  it('the door that took an office is dropped and the new doors take none', () => {
    expect(migration).toContain(
      'drop function public.mcp_issue_code(uuid, text, text, text, text, text);',
    )
    const doors = [...migration.matchAll(/create function public\.(mcp_consent_\w+)\(([^)]*)\)/g)]
    expect(doors.map((d) => d[1])).toEqual(['mcp_consent_pin_salt', 'mcp_consent_with_pin'])
    for (const d of doors) expect(d[2]).not.toMatch(/office/)
  })
})
