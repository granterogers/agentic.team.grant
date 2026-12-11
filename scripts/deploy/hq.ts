/**
 * Deploy Team HQ: the read endpoint to Supabase, the page to Vercel.
 *
 *   npm run deploy:hq
 *   npm run deploy:hq -- --force   # redeploy the page even if it is byte-identical to the live one
 *
 * The page is not redeployed when every input matches what the live deployment recorded (#427, see
 * `lib/page-fingerprint.ts`); the probes then run against the live deployment. The endpoint is always deployed.
 *
 * Two hosts for one feature, and not by choice: **Supabase forces
 * `content-type: text/plain` on everything it serves**, with `nosniff`, so it
 * cannot serve a web page at all (ADR-0011, measured five ways). JSON is fine,
 * which is why the split falls where it does — API on Supabase, HTML on Vercel.
 *
 * The access token is generated once and stored in the vault. On every deploy
 * after that the existing one is reused, because rotating a token nobody asked
 * to rotate would silently lock Grant's phone out of the dashboard. Rotation is
 * `npm run machine-key:rotate` (#512), with a grace window; not a flag here.
 */
import '../../src/safety/require-production-writes.ts'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { ManagementApiExecutor } from '../../src/db/executor.ts'
import { describeSecrets, setFunctionSecrets } from './lib/function-secrets.ts'
import { collectPageFiles, configIsCurrent, toUploadList } from './lib/page-files.ts'
import {
  checkPageSkip,
  deploymentMeta,
  envDigest,
  unpinnedRequirements,
  vercelGet,
} from './lib/page-fingerprint.ts'

const supabaseToken = process.env.SUPABASE_ACCESS_TOKEN
const vercelToken = process.env.VERCEL_TOKEN
if (supabaseToken === undefined || supabaseToken === '') {
  console.error('SUPABASE_ACCESS_TOKEN is required')
  process.exit(2)
}

const ref = process.env.SUPABASE_PROJECT_REF ?? 'baujwlzcziasnfhhkchg'
const api = `https://api.supabase.com/v1/projects/${ref}`
const db = new ManagementApiExecutor(ref, supabaseToken)
// A rotation is no longer a deploy flag (#512): it replaced the key with no grace window, set only HQ_API_TOKEN, and
// recorded nothing. `npm run machine-key:rotate` keeps the old key working for a window, writes the vault and every
// function secret together, and leaves the register (docs/ops/machine-key-holders.json) to say who must update.
if (process.argv.includes('--rotate-token')) {
  console.error(
    'deploy:hq no longer rotates the token. Run `npm run machine-key:rotate -- --dry-run`, then `npm run machine-key:rotate`.',
  )
  process.exit(2)
}
// Deploy the page even when its fingerprint matches the live deployment's (#427). The function deploy above it never skips.
const force = process.argv.includes('--force')

// --- the token -------------------------------------------------------------
const existing = (
  await db.execute(
    `select decrypted_secret as v from vault.decrypted_secrets where name = 'hq.api_token'`,
  )
).rows[0]

let token = existing?.v === undefined ? '' : String(existing.v)
if (token === '') {
  // First deploy of a project only. 32 bytes, base64url. Long enough that guessing is not a strategy, short
  // enough to paste on a phone once.
  token = randomBytes(32).toString('base64url')
  await db.execute(`
    select app.store_secret('hq.api_token', '${token.replace(/'/g, "''")}',
      'Bearer token for the Team HQ read endpoint. A capability, not a password: it grants exactly four read-only sections.')
  `)
  console.log('token generated')
} else {
  console.log('token: reusing the one in the vault')
}

// --- the endpoint ----------------------------------------------------------
// Written only when it differs (#370 items 5, 10): it is project-wide, so a re-post on every deploy rewrites what every
// function compares.
console.log(
  describeSecrets(
    await setFunctionSecrets(api, supabaseToken, [{ name: 'HQ_API_TOKEN', value: token }]),
  ),
)

const entrypoint = await readFile('supabase/functions/hq-api/index.ts', 'utf8')
const form = new FormData()
form.append(
  'metadata',
  JSON.stringify({ name: 'hq-api', entrypoint_path: 'index.ts', verify_jwt: false }),
)
form.append('file', new File([entrypoint], 'index.ts', { type: 'application/typescript' }))
// The file reader the upload action imports as ./file-text.ts (#419): one source, uploaded beside the entrypoint.
form.append(
  'file',
  new File([await readFile('src/text/file-text.ts', 'utf8')], 'file-text.ts', {
    type: 'application/typescript',
  }),
)

// And the Slack install helpers it imports as ./oauth.ts (ADR-0065).
form.append(
  'file',
  new File([await readFile('src/slack/oauth.ts', 'utf8')], 'oauth.ts', {
    type: 'application/typescript',
  }),
)

// The on-demand document preview (0990): one source in src/, uploaded beside the entrypoint as ./preview.ts.
form.append(
  'file',
  new File([await readFile('src/documents/preview.ts', 'utf8')], 'preview.ts', {
    type: 'application/typescript',
  }),
)

// A project's background picture, server side (#445, 1041): one source in src/, uploaded beside the entrypoint as ./background.ts.
form.append(
  'file',
  new File([await readFile('src/backgrounds/project-background.ts', 'utf8')], 'background.ts', {
    type: 'application/typescript',
  }),
)

// The standard-format export (#470): the serialisers and the route's choices, uploaded beside the entrypoint as
// ./formats.ts and ./export-route.ts. export-route.ts imports ./formats.ts, so both travel together.
form.append(
  'file',
  new File([await readFile('src/portability/formats.ts', 'utf8')], 'formats.ts', {
    type: 'application/typescript',
  }),
)
form.append(
  'file',
  new File([await readFile('src/portability/export-route.ts', 'utf8')], 'export-route.ts', {
    type: 'application/typescript',
  }),
)
// The project archive (#471, C2): the ZIP reader and writer, uploaded beside the entrypoint as ./archive.ts.
form.append(
  'file',
  new File([await readFile('src/portability/archive.ts', 'utf8')], 'archive.ts', {
    type: 'application/typescript',
  }),
)
// The original files of archived documents (#471, migration 1072): the object store and its helpers, beside the entrypoint.
// object-store.ts imports ./store.ts, so both travel together.
for (const [src, name] of [
  ['src/files/object-store.ts', 'object-store.ts'],
  ['src/files/store.ts', 'store.ts'],
  ['src/portability/originals.ts', 'originals.ts'],
  ['src/files/policy.ts', 'policy.ts'],
  ['src/files/links.ts', 'links.ts'],
  // The machine key's rule, with the grace window of a rotation (#512).
  ['src/auth/machine-key.ts', 'machine-key.ts'],
  // Project sets (#471, item 5): a project larger than one archive is carried in parts (set-store imports parts and originals).
  ['src/portability/parts.ts', 'parts.ts'],
  ['src/portability/set-store.ts', 'set-store.ts'],
  // Platform health's API half (1188, ADR-0102): what to ask Supabase and Vercel, and how an answer becomes a metric.
  ['src/ops/platform-health.ts', 'platform-health.ts'],
  // What a connection holds, as a list (21 October 2026): Notion's and NotebookLM's items, read with the office's own credentials.
  ['supabase/functions/hq-api/connection-items.ts', 'connection-items.ts'],
] as const) {
  form.append(
    'file',
    new File([await readFile(src, 'utf8')], name, { type: 'application/typescript' }),
  )
}

const deployed = await fetch(`${api}/functions/deploy?slug=hq-api`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${supabaseToken}` },
  body: form,
})
const result = (await deployed.json()) as { version?: number; status?: string }
if (!deployed.ok) {
  console.error(`endpoint deploy failed: http ${String(deployed.status)} ${JSON.stringify(result)}`)
  process.exit(1)
}
const endpoint = `https://${ref}.supabase.co/functions/v1/hq-api`
console.log(`endpoint v${String(result.version)} ${String(result.status)} — ${endpoint}`)

// --- verify the endpoint, by its answers rather than its status ------------
// A Vercel deploy in this project once returned 200 with 339,010 bytes of auth
// wall; the rule since then is that a status code is not a verification.
/*
  Given time to wake up before being believed (#189).

  A Supabase edge function is cold the instant it is deployed, and the first
  request to it can time out or come back without a body — so a good deploy
  failed its own probe and printed "the endpoint did not behave as required"
  about an endpoint that was fine two seconds later. A deploy that fails
  intermittently is worse than one that is slow: it teaches whoever is running
  it to re-run without reading, which is how a real failure gets through.

  Three attempts, a second apart, and the LAST answer is the one reported — so
  a genuine misbehaviour still fails, and only the cold start is forgiven. The
  unauthenticated probe is retried with it because a 401 that has not woken up
  yet is not a 401.
*/
const wait = async (ms: number) => {
  await new Promise((r) => setTimeout(r, ms))
}
let unauthorized = await fetch(`${endpoint}?section=overview`)
let authorized = await fetch(`${endpoint}?section=overview`, {
  headers: { Authorization: `Bearer ${token}` },
})
let body = (await authorized.json().catch(() => ({}))) as { data?: { counts?: unknown } }
for (
  let go = 0;
  go < 2 && (unauthorized.status !== 401 || body.data?.counts === undefined);
  go += 1
) {
  console.log('  (cold — waiting a second and asking again)')
  await wait(1200)
  unauthorized = await fetch(`${endpoint}?section=overview`)
  authorized = await fetch(`${endpoint}?section=overview`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  body = (await authorized.json().catch(() => ({}))) as { data?: { counts?: unknown } }
}
console.log(`  unauthenticated: http ${String(unauthorized.status)} (must be 401)`)
console.log(
  `  authenticated:   http ${String(authorized.status)} counts=${body.data?.counts !== undefined ? 'present' : 'MISSING'}`,
)
if (unauthorized.status !== 401 || body.data?.counts === undefined) {
  console.error('the endpoint did not behave as required')
  process.exit(1)
}

// --- the page --------------------------------------------------------------
if (vercelToken === undefined || vercelToken === '') {
  console.log('\nVERCEL_TOKEN not set; endpoint deployed, page skipped')
  process.exit(0)
}

// Vercel turns SSO protection ON for a new project by default, and it applies
// to the deployment URL. The symptom is a 302 to `vercel.com/sso-api` and a
// 15-byte "Redirecting..." body — a page that looks deployed and cannot be
// opened. Turned off here rather than by hand, because a manual step that is
// only needed on the first deploy is a manual step nobody remembers on the
// second project.
//
// Safe to disable: the HTML holds no data. It is a login gate, and the API
// behind it requires the bearer token whoever loads the page must already have.
const projects = (await (
  await fetch('https://api.vercel.com/v9/projects?limit=100', {
    headers: { Authorization: `Bearer ${vercelToken}` },
  })
).json()) as {
  projects?: {
    id: string
    name: string
    ssoProtection: unknown
    targets?: { production?: { id?: string } }
  }[]
}
const project = projects.projects?.find((p) => p.name === 'ai-team-hq')
if (project !== undefined && project.ssoProtection !== null) {
  const off = await fetch(`https://api.vercel.com/v9/projects/${project.id}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${vercelToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ssoProtection: null }),
  })
  console.log(`sso protection disabled: http ${String(off.status)}`)
}

// --- the notebook reader ----------------------------------------------------
//
// It ships in THIS deployment, not its own, because a Vercel deployment is an
// atomic file list: deploying `api/` alone would delete the page.
//
// Why it exists at all: every notebook read used to shell out to Python, which
// no longer has a runtime — Actions are off and the only worker is a Deno Edge
// Function (0137). The read path needs no browser, only `httpx`, so it fits
// here as a serverless function on the project already serving the page.
const readerSecretRow = (
  await db.execute(
    `select decrypted_secret as v from vault.decrypted_secrets where name = 'notebook.reader_secret'`,
  )
).rows[0]
let readerSecret = readerSecretRow?.v === undefined ? '' : String(readerSecretRow.v)
if (readerSecret === '') {
  readerSecret = crypto.randomUUID() + crypto.randomUUID().replace(/-/g, '')
  await db.execute(
    `select vault.create_secret(${`'${readerSecret.replace(/'/g, "''")}'`},
       'notebook.reader_secret',
       'Shared secret a worker presents to the Vercel notebook reader.')`,
  )
  console.log('reader secret: generated and stored in the vault')
} else {
  console.log('reader secret: already in the vault')
}

// Vercel keeps the SECRET and nothing else. The cookie jar stays in the vault
// and travels in the request body for the life of one call — §15 wants one home
// for a credential, and an environment variable at a third party is a second.
const envBody = JSON.stringify({
  key: 'NOTEBOOK_READER_SECRET',
  value: readerSecret,
  type: 'encrypted',
  target: ['production'],
})
if (project === undefined) {
  // First ever deploy: the project is created BY the deployment below, so
  // there is nothing to attach an environment variable to yet. Said out loud
  // rather than skipped silently, because the function answers 503 until a
  // second run and that would otherwise look like a broken reader.
  console.log(
    'reader secret on vercel: skipped — the project does not exist yet, re-run after this',
  )
} else {
  const envSet = await fetch(`https://api.vercel.com/v10/projects/${project.id}/env?upsert=true`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${vercelToken}`, 'Content-Type': 'application/json' },
    body: envBody,
  })
  console.log(`reader secret on vercel: http ${String(envSet.status)}`)
  if (!envSet.ok) {
    console.error(
      `${(await envSet.text()).slice(0, 200)}\n` +
        'the function answers 503 without it — refusing to deploy half of this',
    )
    process.exit(1)
  }
}

/*
  The studio is the page now (ADR-0019, #68).

  `web/hq/index.html` is deleted. It kept the root URL until every one of its
  fifteen write actions existed in the studio, which is the condition ADR-0019
  set — retiring it sooner would have removed capability in the name of a
  redesign, the failure 0119 named in a different context: *"a permission
  system's first job is to not change behaviour on the day it is installed."*

  Grant's bookmark is the root, so the studio serves there. `/studio/` keeps
  working, because a URL that has been handed out is a URL somebody has open.
*/
/*
  The studio prototype also serves at /studio/, beside the root.

  Grant, looking at the deployed dashboard: *"excuse me but where all the nice
  graphics that we spent so long trying to perfect?"* — and the honest answer
  was that they had never been deployed. Every studio file goes up twice (at the
  root and under `studio/`): a static deployment has no routing layer,
  `index.html` asks for `./app.js`, and a relative path from `/` and from
  `/studio/` are different files as far as the host is concerned.

  The file set is `lib/page-files.ts`, shared with `deploy:hq-page` so the two can
  no longer drift, and read as BYTES: the old UTF-8 read with a list of binary
  extensions corrupted every type the list forgot (`.webp`, `.zip`, `.wav` each
  did once). `textures/raw/` (14 MB of source photographs) is never uploaded.

  Uploaded by digest, as scripts/deploy/gallery-preview.ts does. The inline body
  carried every studio file twice, which passed Vercel's 10 MB request limit; a
  digest upload sends each distinct content once.
*/
const pageBytes = await collectPageFiles()
const entries = toUploadList(pageBytes)
console.log(`  page: ${String(entries.length)} paths`)
for (const line of unpinnedRequirements(String(pageBytes.get('requirements.txt') ?? '')))
  console.log(
    `  note: requirements.txt line '${line}' is not pinned exactly, so an identical page can rebuild differently`,
  )

/*
  Skip a byte-identical redeploy (#427, item 2).

  Every `deploy:hq` used to make a new page deployment, carrying two Python
  function bundles of ~17-21 MiB each, even when only hq-api had changed: 31 of
  203 production deployments on 5 October were byte-identical to an earlier one,
  against a 10 GB Hobby allowance that can block deploying once exceeded. The
  fingerprint covers every uploaded file (including the generated config.js,
  which carries the version: `npm run deploy:hq` runs config:site first), the
  request fields, the project's build settings and env names, and a digest of the
  reader secret set above. It is compared with what the LIVE deployment recorded
  in `meta.pageFingerprint`; anything unknown deploys. `--force` always deploys.
  The endpoint above was deployed regardless: this decides the page only.
*/
const deploymentFields = {
  name: 'ai-team-hq',
  target: 'production',
  projectSettings: { framework: null },
}
const check =
  project === undefined
    ? null
    : await checkPageSkip({
        get: vercelGet(vercelToken),
        projectId: project.id,
        liveId: project.targets?.production?.id ?? '',
        files: entries,
        deployment: deploymentFields,
        envDigests: { NOTEBOOK_READER_SECRET: envDigest(readerSecret) },
        configCurrent: configIsCurrent(
          pageBytes,
          String(JSON.parse(await readFile('package.json', 'utf8')).version ?? ''),
        ),
        force,
      })
const fingerprint = check?.fingerprint ?? null
console.log(
  `  fingerprint: ${fingerprint === null ? 'not computed' : `${fingerprint.slice(0, 12)}…`}; ` +
    `${check?.decision.skip === true ? 'SKIP' : 'deploy'} — ${check?.decision.reason ?? 'first deploy of the project'}`,
)

let pageUrl = ''
if (check?.decision.skip === true && check.live !== null) {
  pageUrl = check.live.url
  console.log(
    `  page: not redeployed; ${check.live.id} already serves exactly these inputs (npm run deploy:hq -- --force deploys anyway)`,
  )
} else {
  const uploaded = new Set<string>()
  for (const f of entries) {
    if (uploaded.has(f.sha)) continue
    const bytes = pageBytes.get(f.file) as Buffer
    const up = await fetch('https://api.vercel.com/v2/files', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${vercelToken}`,
        'Content-Type': 'application/octet-stream',
        'x-vercel-digest': f.sha,
        'Content-Length': String(bytes.length),
      },
      body: new Uint8Array(bytes),
    })
    if (!up.ok && up.status !== 409) {
      console.error(`page upload failed for ${f.file}: http ${String(up.status)}`)
      process.exit(1)
    }
    uploaded.add(f.sha)
  }
  console.log(`  page: ${String(uploaded.size)} distinct contents uploaded`)
  const deployment = await fetch('https://api.vercel.com/v13/deployments', {
    method: 'POST',
    headers: { Authorization: `Bearer ${vercelToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: deploymentFields.name,
      target: deploymentFields.target,
      files: entries,
      projectSettings: deploymentFields.projectSettings,
      // The fingerprint the next run compares with, and the commit this was built from (set by the provenance check in
      // require-production-writes.ts).
      meta: deploymentMeta(fingerprint, 'deploy:hq', process.env.DEPLOY_SOURCE_SHA),
    }),
  })
  const page = (await deployment.json()) as {
    id?: string
    url?: string
    error?: { message?: string }
  }
  if (!deployment.ok) {
    console.error(`page deploy failed: ${JSON.stringify(page.error ?? page).slice(0, 200)}`)
    process.exit(1)
  }
  pageUrl = String(page.url)
  // Wait for it to be READY before asking what it serves.
  //
  // This deployment has a build step now — the Python functions in `api/` — so
  // the URL answers before the build finishes, with a 19KB "deploying" page that
  // is a perfectly good 200. Two deploys in a row reported "NOT THE PAGE" and
  // exited 1 while the deployment was in fact fine, which is a check that cries
  // wolf: run it twice and you learn to ignore it.
  const deploymentId = String(page.id ?? '')
  if (deploymentId !== '') {
    const started = Date.now()
    let state = 'BUILDING'
    while (state !== 'READY' && state !== 'ERROR' && Date.now() - started < 240_000) {
      await new Promise((r) => setTimeout(r, 5_000))
      const poll = await fetch(`https://api.vercel.com/v13/deployments/${deploymentId}`, {
        headers: { Authorization: `Bearer ${vercelToken}` },
      })
      state = String(((await poll.json()) as { readyState?: string }).readyState ?? 'UNKNOWN')
    }
    console.log(`  build:  ${state} after ${String(Math.round((Date.now() - started) / 1000))}s`)
    if (state === 'ERROR') {
      console.error('the deployment failed to build')
      process.exit(1)
    }
  }
}

// The page, checked by what it serves rather than by its status. A 302 to an
// auth wall is a 200 as far as `deployment.ok` is concerned.
const served = await fetch(`https://${pageUrl}`, { redirect: 'follow' })
const servedBody = await served.text()
const looksRight =
  served.status === 200 &&
  (served.headers.get('content-type') ?? '').includes('text/html') &&
  servedBody.includes('Team HQ')
console.log(
  `\npage: https://ai-team-hq.vercel.app  (${check?.decision.skip === true ? 'unchanged, live' : 'this deploy'}: https://${pageUrl})`,
)
console.log(
  `  served: http ${String(served.status)} ${String(served.headers.get('content-type'))} ${String(servedBody.length)} bytes — ${looksRight ? 'ok' : 'NOT THE PAGE'}`,
)
if (!looksRight) {
  console.error('the page URL did not serve the page')
  process.exit(1)
}

/*
  And a DEEP LINK, which is the half no test on this machine can cover (#157).

  `verify:routes` runs against a server that performs the same rewrite by hand,
  so it proves the studio reads and writes its address correctly and proves
  nothing whatever about `vercel.json`. A rewrite that stops matching is
  invisible in every local check and turns every link Grant has saved into a
  404 — which is the one failure mode of this feature that matters, because the
  whole point of it is links that outlive the session.

  A project slug is not needed: an unknown one is a legitimate route and lands
  on the portfolio, so the assertion is that the HOST served the application
  rather than looked for a file.
*/
const deep = await fetch(`https://${pageUrl}/p/any-project/tasks`)
const deepBody = await deep.text()
const deepOk = deep.status === 200 && deepBody.includes('Team HQ')
console.log(
  `  deep link: http ${String(deep.status)} — ${deepOk ? 'the rewrite is live' : 'THE REWRITE IS NOT WORKING'}`,
)
if (!deepOk) {
  console.error('a saved link to a project would 404 — check the rewrite in vercel.json')
  process.exit(1)
}
// --- and prove the reader reads --------------------------------------------
//
// By behaviour, not by status. A Python function that failed to install its
// dependency still serves a 200 for the liveness route and fails only on the
// one call that matters.
const readerBase = `https://${pageUrl}/api/notebook`
const readerLive = await fetch(readerBase)
const readerLiveBody = (await readerLive.json().catch(() => ({}))) as {
  ok?: boolean
  configured?: boolean
}
console.log(
  `  reader: http ${String(readerLive.status)} configured=${String(readerLiveBody.configured)}`,
)

// The probe checks the reader the way the product reads it: with the durable master token, which mints a fresh cookie
// jar on each call. The stored jar is only a fallback, because a jar goes stale while the master token does not (issue
// #502: the probe used to report 502 for a jar that had expired, while the product could read notebooks).
const masterJson = String(
  (
    await db.execute(
      `select decrypted_secret as v from vault.decrypted_secrets
        where name = 'notebook.master_token_json'`,
    )
  ).rows[0]?.v ?? '',
)
const jar = String(
  (
    await db.execute(
      `select decrypted_secret as v from vault.decrypted_secrets
        where name = 'notebook.storage_state'`,
    )
  ).rows[0]?.v ?? '',
)
const credential: Record<string, unknown> | null = (() => {
  try {
    const m = JSON.parse(masterJson) as {
      email?: unknown
      android_id?: unknown
      master_token?: unknown
    }
    if (typeof m.master_token === 'string' && m.master_token.startsWith('aas_et/')) {
      return {
        master_token: {
          email: String(m.email ?? ''),
          android_id: String(m.android_id ?? ''),
          master_token: m.master_token,
        },
      }
    }
  } catch {
    // Not JSON: there is no master token, so the stored jar is the only credential left to try.
  }
  return jar === '' ? null : { storage_state: jar }
})()
if (credential === null) {
  console.log('  reader: no master token or cookie jar in the vault, so the read was not attempted')
} else {
  const read = await fetch(readerBase, {
    method: 'POST',
    headers: { Authorization: `Bearer ${readerSecret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ op: 'notebooks', ...credential }),
  })
  const list = (await read.json().catch(() => ({}))) as { error?: string } | { id: string }[]
  const count = Array.isArray(list) ? list.length : -1
  console.log(
    `  reader: http ${String(read.status)} ` +
      (count >= 0
        ? `${String(count)} notebook(s)`
        : `error=${String((list as { error?: string }).error).slice(0, 120)}`),
  )
  if (count < 0) {
    console.error('the notebook reader is deployed but cannot read — see the message above')
    process.exit(1)
  }
}

// The writer, proved with an action that changes nothing.
//
// `notebooks` goes through the same auth, the same spawn and the same JSON
// relay as `add_text` does — so it proves the transport without putting a
// deployment probe's leavings in Grant's notebook. A write is exercised when
// he asks for one, not by a deploy script.
const writerBase = `https://${pageUrl}/api/notebook-act`
const writerLive = await fetch(writerBase)
const writerLiveBody = (await writerLive.json().catch(() => ({}))) as { configured?: boolean }
console.log(
  `  writer: http ${String(writerLive.status)} configured=${String(writerLiveBody.configured)}`,
)
if (credential !== null) {
  const acted = await fetch(writerBase, {
    method: 'POST',
    headers: { Authorization: `Bearer ${readerSecret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'notebooks', args: { notebook_id: 'any' }, ...credential }),
  })
  const actedBody = (await acted.json().catch(() => ({}))) as {
    ok?: boolean
    error?: string
    notebooks?: unknown[]
  }
  console.log(
    `  writer: http ${String(acted.status)} ok=${String(actedBody.ok)} ` +
      (actedBody.ok === true
        ? `${String(actedBody.notebooks?.length ?? 0)} notebook(s) through the write path`
        : `error=${String(actedBody.error).slice(0, 140)}`),
  )
  if (actedBody.ok !== true) {
    console.error('the notebook writer is deployed but cannot act — see the message above')
    process.exit(1)
  }
}

// The token is deliberately NOT printed.
//
// This script printed it once, into a session transcript, which is the same
// mistake that put Google session cookies in one earlier in the week. A
// transcript is a durable, copied, searchable place; a token that reaches one
// has to be rotated.
//
// `npm run hq:token` sends it to Grant on Telegram instead — his own device,
// through the delivery path this system already owns.
console.log('\ntoken: in the vault as `hq.api_token`, deliberately not printed here.')
console.log('       `npm run hq:token` sends it to Grant on Telegram.')
