/**
 * PROOF (#511): an MCP consent is a sign-in with an email and a PIN, and the client it connects belongs to the office of
 * the person who signed in - never to an office anybody names, and never on a pasted token.
 *
 *   npx tsx scripts/isolated/mcp-consent-signin.ts <replica-db>
 *
 * Drives the REAL mcp edge function (the edge emulator answers only the replica and refuses every other URL) and the real
 * database functions of migration 1168 (`mcp_consent_pin_salt`, `mcp_consent_with_pin`). Two people, A and B, each own
 * an office and have chosen a PIN, stored as the signin function stores it (`src/auth/pin.ts`, `public.sign_in_pins`).
 *
 *   1. the page asks for an email and a PIN and has no field for a token;
 *   2. A signs in and consents: the code, and the client the token is minted for, are office A's, and the token reads
 *      only A's office;
 *   3. nothing makes it authorise office B: office fields in the form, B consenting to A's client, A's address with B's
 *      PIN, and the old door that took an office (`public.mcp_issue_code(p_office, ...)`) is gone;
 *   4. a pasted token is refused: A's own verified session, the machine key, a token typed as the PIN, and a token handed
 *      to the database function directly - none issues a code, and none counts as a PIN try;
 *   5. the consent keeps the signin function's wrong-try counter: five wrong PINs lock the login, and then even the right
 *      PIN is refused.
 *
 * Every refusal has a positive control (the same person's right PIN works). Prints `ok`/`FAIL` per assertion and exits
 * non-zero on any failure. No model is called; nothing leaves the replica.
 */
import { createHash } from 'node:crypto'
import { hashPin, newSalt } from '../../src/auth/pin.ts'
import { startEdge } from './edge-emulator.ts'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'mcp_consent_signin')
const run = Date.now().toString(36)
const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
type Row = Record<string, unknown>
const q = async (sql: string): Promise<Row[]> => (await db.execute(sql)).rows as Row[]
const one = async (sql: string): Promise<Row> => (await q(sql))[0] ?? {}
const asJson = (v: unknown): Record<string, unknown> =>
  (typeof v === 'string' ? JSON.parse(v) : (v ?? {})) as Record<string, unknown>
/** A database function's jsonb answer, or the error it raised (a missing function is an answer, not a crash). */
const answer = async (sql: string): Promise<Record<string, unknown>> => {
  try {
    return asJson((await one(sql)).r)
  } catch (error) {
    return { raised: String((error as Error).message).slice(0, 120) }
  }
}
const sha = (s: string): string => createHash('sha256').update(s).digest('hex')
const b64url = (b: ArrayBuffer): string =>
  Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

let failed = 0
let total = 0
const check = (what: string, ok: boolean, detail = ''): void => {
  total += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === '' ? '' : ` - ${detail}`}`)
}

let exit = 1
try {
  // ---- two people, each with an office and a PIN they chose ---------------------------------------------------------
  const person = async (tag: string, pin: string) => {
    const email = `consent.${tag}.${run}@example.com`
    const key = `consent-${tag}-${run}`
    await db.execute(`insert into auth.users (id, email) values (gen_random_uuid(), ${lit(email)})`)
    const office = String(
      asJson(
        (
          await one(
            `select app.provision_person_office(${lit(`Consent ${tag}`)}, ${lit(email)}, ${lit(key)}) as r`,
          )
        ).r,
      ).office_id,
    )
    const salt = newSalt()
    await db.execute(
      `insert into public.sign_in_pins (email, salt, hash) values (${lit(email)}, ${lit(salt)}, ${lit(await hashPin(pin, salt))})`,
    )
    const name = `Consent ${tag} ${run}`
    const project = String(
      asJson(
        (
          await one(
            `select app.hq_create_project(${lit(office)}::uuid, ${lit(name)}, 'upload', ${lit(`consent-${tag}-${run}`)}, ${lit(name)}, true, ${lit(key)}) as v`,
          )
        ).v,
      ).project_id,
    )
    return { tag, email, pin, office, salt, project }
  }
  const A = await person('a', '482913')
  const B = await person('b', '730564')
  check(
    'setup: A and B own different active offices',
    A.office !== B.office && /^[0-9a-f-]{36}$/.test(A.office) && /^[0-9a-f-]{36}$/.test(B.office),
  )

  // A stranger with a PIN but no office: signing in proves an address, not membership.
  const strangerEmail = `consent.stranger.${run}@example.com`
  const strangerSalt = newSalt()
  await db.execute(
    `insert into auth.users (id, email) values (gen_random_uuid(), ${lit(strangerEmail)})`,
  )
  await db.execute(
    `insert into public.sign_in_pins (email, salt, hash) values (${lit(strangerEmail)}, ${lit(strangerSalt)}, ${lit(await hashPin('112233', strangerSalt))})`,
  )

  const MACHINE = `machine-key-${run}`
  const sessA = `${'h'.repeat(24)}.${`a${run}`.padEnd(40, 'p')}.${'s'.repeat(24)}`
  const sessGhost = `${'h'.repeat(24)}.${`g${run}`.padEnd(40, 'p')}.${'s'.repeat(24)}`
  const ghostEmail = `consent.ghost.${run}@example.com`
  const edge = await startEdge({
    db,
    edgeFile: 'supabase/functions/mcp/index.ts',
    env: {
      HQ_API_TOKEN: MACHINE,
      SUPABASE_SERVICE_ROLE_KEY: 'isolated-service-key',
      SUPABASE_ANON_KEY: 'anon',
    },
    // The stand-in identity service vouches for A's session: if the consent still took pasted sessions, this one would work.
    authUsers: { [sessA]: A.email, [sessGhost]: ghostEmail },
  })
  const url = (p: string) => `https://door.invalid/functions/v1/mcp${p}`
  const REDIRECT = 'https://client.example/cb'

  const register = async (): Promise<string> => {
    const r = await edge.call(
      new Request(url('/register'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_name: `Consent client ${run}`, redirect_uris: [REDIRECT] }),
      }),
    )
    return String(((await r.json()) as { client_id?: string }).client_id)
  }
  const codesFor = async (clientId: string) =>
    (
      await q(
        `select office_id::text as o from public.mcp_auth_codes where client_id = ${lit(clientId)}`,
      )
    ).map((r) => String(r.o))
  const officeOfClient = async (clientId: string) =>
    (
      await q(
        `select office_id::text as o from public.mcp_clients where client_id = ${lit(clientId)}`,
      )
    )[0]?.o
  const fails = async (email: string) =>
    Number((await one(`select fails from public.sign_in_pins where email = ${lit(email)}`)).fails)

  /** POST the consent form with whatever fields are given; on a code, exchange it for a token. */
  const consent = async (
    clientId: string,
    fields: Record<string, string>,
  ): Promise<{
    status: number
    body: string
    token?: string | undefined
    tokenError?: string | undefined
  }> => {
    const verifier = `verifier-${run}-${clientId}`.padEnd(48, 'v')
    const challenge = b64url(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
    )
    const form = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'st',
      ...fields,
    })
    const a = await edge.call(
      new Request(url('/authorize'), {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      }),
    )
    if (a.status !== 302) return { status: a.status, body: await a.text() }
    const code = new URL(String(a.headers.get('location'))).searchParams.get('code') ?? ''
    const t = await edge.call(
      new Request(url('/token'), {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          code_verifier: verifier,
          client_id: clientId,
          redirect_uri: REDIRECT,
        }).toString(),
      }),
    )
    const tj = (await t.json()) as { access_token?: string; error?: string }
    return { status: 302, body: '', token: tj.access_token, tokenError: tj.error }
  }
  const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const r = await edge.call(
      new Request(url(''), {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      }),
    )
    const j = (await r.json()) as { result?: { content?: { text?: string }[] } }
    return { status: r.status, text: j.result?.content?.[0]?.text ?? '' }
  }

  // ---- 1. the page asks for an email and a PIN, and nothing else ------------------------------------------------------
  const probe = await register()
  const page = await edge.call(
    new Request(
      url(
        `/authorize?${new URLSearchParams({
          response_type: 'code',
          client_id: probe,
          redirect_uri: REDIRECT,
          code_challenge: 'c'.repeat(43),
          code_challenge_method: 'S256',
          hq_password: 'carried-from-the-query',
        }).toString()}`,
      ),
    ),
  )
  const pageText = await page.text()
  check(
    'the consent page asks for an email and a PIN and names the registered client',
    page.status === 200 &&
      pageText.includes('name="email"') &&
      pageText.includes('name="pin"') &&
      pageText.includes(`Consent client ${run}`),
    `http ${String(page.status)}`,
  )
  check(
    'the consent page has no field for a token, and does not carry one through from the query',
    !pageText.includes('hq_password') &&
      !/sign-in token/i.test(pageText) &&
      !pageText.includes('carried-from-the-query'),
  )
  check('the consent page runs no script (hand-written HTML)', !/<script/i.test(pageText))

  // ---- 2. A signs in: the client is A's, and reads only A's office -------------------------------------------------------
  const ca = await register()
  const ta = await consent(ca, { email: A.email, pin: A.pin })
  check(
    "A's email and PIN yield a code and a token",
    ta.status === 302 && typeof ta.token === 'string',
    `http ${String(ta.status)} ${ta.tokenError ?? ''}`,
  )
  const caCodes = await codesFor(ca)
  check(
    "the code was issued for A's office",
    caCodes.length === 1 && caCodes[0] === A.office,
    caCodes.join(','),
  )
  check(
    "the client the token belongs to is bound to A's office",
    (await officeOfClient(ca)) === A.office,
  )
  const resolved = await one(
    `select office_id::text as o from public.mcp_client_for(${lit(sha(String(ta.token)))})`,
  )
  check(
    "the token resolves to A's office and no other",
    resolved.o === A.office,
    String(resolved.o),
  )
  const listA = await tool(String(ta.token), 'list_projects')
  check(
    "the token lists A's project and not B's",
    listA.status === 200 && listA.text.includes(A.project) && !listA.text.includes(B.project),
  )
  const listNamed = await tool(String(ta.token), 'list_projects', {
    office_id: B.office,
    office: B.office,
  })
  check(
    "naming B's office in a tool call changes nothing: still A's project only",
    listNamed.text.includes(A.project) && !listNamed.text.includes(B.project),
  )
  check("a right PIN leaves A's wrong-try count at zero", (await fails(A.email)) === 0)
  const enqueueB = await answer(
    `select public.mcp_enqueue(${lit(B.office)}::uuid, ${lit(ca)}, 'x', 'notebook.ask', '{}'::jsonb) as r`,
  )
  check(
    "A's client cannot act in B's office even when the database is called with B's office",
    enqueueB.error === 'no such client',
    JSON.stringify(enqueueB),
  )

  // ---- 3. nothing makes A's consent authorise office B ----------------------------------------------------------------
  const cf = await register()
  const tf = await consent(cf, {
    email: A.email,
    pin: A.pin,
    office_id: B.office,
    office: B.office,
    p_office: B.office,
  })
  check(
    "office fields in the form are ignored: A's sign-in binds the client to A, not B",
    tf.status === 302 &&
      (await officeOfClient(cf)) === A.office &&
      !(await codesFor(cf)).includes(B.office),
    String(await officeOfClient(cf)),
  )
  const takeover = await consent(ca, { email: B.email, pin: B.pin })
  check(
    "B signing in to A's client is refused before a code exists, and the client stays A's",
    takeover.status === 400 &&
      takeover.body.includes('another office') &&
      (await officeOfClient(ca)) === A.office &&
      !(await codesFor(ca)).includes(B.office),
    `http ${String(takeover.status)}`,
  )
  const stillA = await tool(String(ta.token), 'list_projects')
  check("A's token still works after B's attempt", stillA.text.includes(A.project))
  const cx = await register()
  const crossed = await consent(cx, { email: A.email, pin: B.pin })
  check(
    "A's address with B's PIN issues nothing",
    crossed.status === 401 && (await codesFor(cx)).length === 0,
    `http ${String(crossed.status)}`,
  )
  await db.execute(`update public.sign_in_pins set fails = 0 where email = ${lit(A.email)}`)
  const crossedDb = await answer(
    `select public.mcp_consent_with_pin(${lit(A.email)}, ${lit(await hashPin(B.pin, A.salt))}, ${lit(cx)}, ${lit(REDIRECT)}, ${lit(sha(`x-${run}`))}, 'ch') as r`,
  )
  check(
    "the database refuses A's address with the hash of B's PIN",
    crossedDb.ok === false && crossedDb.reason === 'refused' && (await codesFor(cx)).length === 0,
    JSON.stringify(crossedDb),
  )
  const oldDoor = await q(
    `select to_regprocedure('public.mcp_issue_code(uuid,text,text,text,text,text)') is null as gone,
            has_function_privilege('service_role', 'app.mcp_issue_code(uuid,text,text,text,text,text)', 'execute') as reach`,
  )
  check(
    'no door is left through which a caller names the office a code is issued for',
    oldDoor[0]?.gone === true && oldDoor[0]?.reach === false,
  )
  const viaEdgeDoor = await edge.call(
    new Request(url('/token'), {
      method: 'POST',
      body: 'grant_type=authorization_code&code=&code_verifier=',
    }),
  )
  check(
    'positive control: the edge function is alive and answers the token endpoint',
    viaEdgeDoor.status === 400,
  )
  const doorsArgs = (
    await q(
      `select pg_get_function_arguments(p.oid) as a from pg_proc p
        where p.pronamespace = 'public'::regnamespace and p.proname in ('mcp_consent_with_pin', 'mcp_consent_pin_salt')`,
    )
  ).map((r) => String(r.a))
  check(
    'neither consent door takes an office',
    doorsArgs.length === 2 && doorsArgs.every((a) => !/office/i.test(a)),
    doorsArgs.join(' | '),
  )
  const stranger = await consent(await register(), { email: strangerEmail, pin: '112233' })
  check(
    'a login with a right PIN but no office of its own consents to nothing',
    stranger.status === 401,
    `http ${String(stranger.status)}`,
  )

  // ---- 4. a pasted token is refused ---------------------------------------------------------------------------------------
  const before = await fails(A.email)
  const cp = await register()
  const pasted = await consent(cp, { hq_password: sessA })
  check(
    "A's own verified session, pasted, is refused and issues nothing",
    pasted.status === 401 &&
      (await codesFor(cp)).length === 0 &&
      (await officeOfClient(cp)) === undefined,
    `http ${String(pasted.status)}`,
  )
  check(
    'the refusal says to sign in with an email and PIN',
    pasted.body.includes('Sign in with your email and PIN'),
  )
  const pastedMachine = await consent(cp, { hq_password: MACHINE })
  check(
    'the machine key, pasted, is refused and issues nothing (it no longer consents into the test office)',
    pastedMachine.status === 401 && (await codesFor(cp)).length === 0,
    `http ${String(pastedMachine.status)}`,
  )
  const pastedWithPin = await consent(cp, { email: A.email, pin: A.pin, hq_password: sessA })
  check(
    'a pasted token alongside a right email and PIN is still refused',
    pastedWithPin.status === 401 && (await codesFor(cp)).length === 0,
    `http ${String(pastedWithPin.status)}`,
  )
  const tokenAsPin = await consent(cp, { email: A.email, pin: sessA })
  check(
    'a session token typed into the PIN field is refused',
    tokenAsPin.status === 401 && (await codesFor(cp)).length === 0,
    `http ${String(tokenAsPin.status)}`,
  )
  const tokenToDb = await answer(
    `select public.mcp_consent_with_pin(${lit(A.email)}, ${lit(sessA)}, ${lit(cp)}, ${lit(REDIRECT)}, ${lit(sha(`p-${run}`))}, 'ch') as r`,
  )
  check(
    'the database refuses a token handed to it in place of a PIN hash',
    tokenToDb.ok === false && tokenToDb.reason === 'refused' && (await codesFor(cp)).length === 0,
    JSON.stringify(tokenToDb),
  )
  check(
    'no pasted token was counted as a PIN try',
    (await fails(A.email)) === before,
    `${before} -> ${await fails(A.email)}`,
  )
  // The stand-in identity service creates the auth user for any session it is asked about, so a ghost's session that was
  // looked up would leave a row behind.
  await consent(cp, { hq_password: sessGhost })
  const ghostRows = Number(
    (await one(`select count(*)::int as n from auth.users where email = ${lit(ghostEmail)}`)).n,
  )
  check(
    'no pasted session is even looked up with the identity service, and nothing left the replica',
    ghostRows === 0 && edge.linksMinted.length === 0 && edge.refusedUrls.length === 0,
    `ghost rows ${String(ghostRows)}`,
  )

  // ---- 5. the signin function's wrong-try counter -----------------------------------------------------------------------
  const cl = await register()
  for (let i = 1; i <= 4; i += 1) await consent(cl, { email: B.email, pin: '000000' })
  check(
    "four wrong PINs are counted on B's login",
    (await fails(B.email)) === 4,
    String(await fails(B.email)),
  )
  await consent(cl, { email: B.email, pin: '000000' })
  const lockRow = await one(
    `select fails, locked_until > now() + interval '14 minutes' as locked from public.sign_in_pins where email = ${lit(B.email)}`,
  )
  check(
    'the fifth wrong PIN locks the login for fifteen minutes',
    lockRow.locked === true && Number(lockRow.fails) === 0,
  )
  const whileLocked = await consent(cl, { email: B.email, pin: B.pin })
  check(
    'while locked, even the right PIN is refused and issues nothing',
    whileLocked.status === 429 &&
      whileLocked.body.includes('Too many wrong PINs') &&
      (await codesFor(cl)).length === 0,
    `http ${String(whileLocked.status)}`,
  )
  await db.execute(
    `update public.sign_in_pins set locked_until = null where email = ${lit(B.email)}`,
  )
  const afterLock = await consent(cl, { email: B.email, pin: B.pin })
  check(
    "positive control: once the lock has passed, B's right PIN connects the client to B's office",
    afterLock.status === 302 && (await officeOfClient(cl)) === B.office,
    `http ${String(afterLock.status)}`,
  )

  exit = failed === 0 ? 0 : 1
} catch (error) {
  console.log(`FAIL the proof crashed: ${(error as Error).message}`)
  exit = 1
} finally {
  console.log(`\n${String(total - failed)}/${String(total)} passed`)
  await db.end()
}
process.exit(exit)
