/**
 * A fingerprint of everything that decides what a Team HQ page deployment serves and how its functions run, so a redeploy
 * that would change nothing is skipped (#427, item 2), and one that would change something never is.
 *
 * Why: every `deploy:hq` used to redeploy the page even when only `hq-api` changed. Each page deployment on Vercel carries
 * two ~17-21 MiB Python function bundles, and the 5 October audit found 31 of 203 function-bearing production deployments
 * byte-identical to an earlier one (1.16 GiB of a 10 GB Hobby allowance that, once exceeded, can block deploying).
 *
 * Skipping is the dangerous direction: a missed input is a deployment that was needed and did not happen. So the rule fails
 * toward deploying. Anything unknown (no recorded fingerprint, a live deployment that is not READY, a different algorithm
 * version, a `config.js` not generated from this version, a Vercel read that failed) means deploy. The fingerprint is stored
 * on the deployment itself (`meta.pageFingerprint`), so the comparison reads what is live, not a local file that can go
 * stale; after an instant rollback it compares with what the rollback put live, which is the right answer.
 *
 * What it covers, and why each is an input (every row has a mutation in `tests/deploy/page-fingerprint.test.ts`):
 *   - every uploaded file, by path and content digest (`page-files.ts`): page code, assets, the two Python functions,
 *     `act.py`, `requirements.txt`, `vercel.json` (so the function configuration is covered), and the generated, gitignored
 *     `web/studio/config.js` that `npm run config:site` writes, which carries the version. FINGERPRINT AFTER `config:site`
 *     RUNS: both npm scripts run it first, and `configIsCurrent` refuses the skip when it did not;
 *   - the deployment request fields that are not files: name, target, projectSettings;
 *   - the project's build settings and its environment variable names with their targets (a variable added or removed
 *     needs a redeploy to reach the functions);
 *   - a digest of each environment value the deploy script itself supplies (`deploy:hq` sets the notebook reader secret: a
 *     rotation changes what the functions accept, and nothing in the files shows it). `deploy:hq-page` supplies none, so its
 *     fingerprint never equals `deploy:hq`'s: a page deploy after a full deploy (or the reverse) always deploys, which is the
 *     safe direction; repeats of the same command are what skip;
 *   - the algorithm version, so changing this file forces one redeploy.
 *
 * What it cannot cover: Vercel's own build image, and a dependency release behind a range pin (`requirements.txt` pins
 * exactly today; `unpinnedRequirements` lets the deploy say so out loud if that changes).
 */
import { createHash } from 'node:crypto'
import type { UploadFile } from './page-files.ts'

/** Bump when the set of inputs or the encoding changes; the next run then deploys once. */
export const FINGERPRINT_SCHEMA = 1

/** The key the fingerprint is stored under in the deployment's `meta`. */
export const FINGERPRINT_META_KEY = 'pageFingerprint'

/**
 * The keys of the deployment request body, split by whether they decide what is deployed. A key in neither list is an input
 * this fingerprint does not know about; `tests/deploy/page-fingerprint.test.ts` fails when a deploy script sends one.
 */
export const COVERED_BODY_KEYS = ['name', 'target', 'files', 'projectSettings'] as const
/** Sent with the deployment but not an input: the fingerprint itself is stored here. */
export const OUTPUT_ONLY_BODY_KEYS = ['meta'] as const

/** Project settings that can change what a build produces. */
export const BUILD_AFFECTING_PROJECT_FIELDS = [
  'framework',
  'buildCommand',
  'devCommand',
  'installCommand',
  'outputDirectory',
  'rootDirectory',
  'nodeVersion',
  'serverlessFunctionRegion',
  'sourceFilesOutsideRootDirectory',
  'commandForIgnoringBuildStep',
  'autoExposeSystemEnvs',
] as const

export interface PageInputs {
  files: readonly UploadFile[]
  /** The non-file fields of the deployment request. */
  deployment: { name: string; target: string; projectSettings: unknown }
  /** The project's build-affecting settings (see BUILD_AFFECTING_PROJECT_FIELDS) and environment variable names. */
  project: { settings: Record<string, unknown>; envNames: readonly string[] }
  /** Digest of each environment value the deploy supplies, by variable name. Never the value. */
  envDigests: Readonly<Record<string, string>>
}

/** A digest that is not the bare hash of a secret: it is salted with a fixed label, and it is never printed. */
export const envDigest = (value: string): string =>
  createHash('sha256').update(`page-fingerprint:v${FINGERPRINT_SCHEMA}:env:${value}`).digest('hex')

export const pickProjectSettings = (project: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    BUILD_AFFECTING_PROJECT_FIELDS.map((k) => [k, project[k] === undefined ? null : project[k]]),
  )

/** `NAME:production+preview`, sorted and de-duplicated: a name, and where it applies. Never a value. */
export const envNamesOf = (envs: readonly { key?: unknown; target?: unknown }[]): string[] =>
  [
    ...new Set(
      envs.map((e) => {
        const targets = Array.isArray(e.target)
          ? e.target.map(String)
          : e.target == null
            ? []
            : [String(e.target)]
        return `${String(e.key)}:${[...targets].sort().join('+')}`
      }),
    ),
  ].sort()

/** JSON with every object's keys sorted, so the same inputs always encode to the same bytes. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const o = value as Record<string, unknown>
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export function pageFingerprint(inputs: PageInputs, schema: number = FINGERPRINT_SCHEMA): string {
  const files = [...inputs.files]
    .map((f) => ({ file: f.file, sha: f.sha, size: f.size }))
    .sort((a, b) => a.file.localeCompare(b.file))
  const names = [...inputs.project.envNames].sort()
  return createHash('sha256')
    .update(
      canonicalJson({
        schema,
        files,
        deployment: inputs.deployment,
        project: { settings: inputs.project.settings, envNames: names },
        envDigests: inputs.envDigests,
      }),
    )
    .digest('hex')
}

export interface SkipDecision {
  skip: boolean
  reason: string
}

export interface LiveDeployment {
  id: string
  url: string
  state: string
  meta?: Record<string, string> | null
}

/**
 * Skip only when the live production deployment is READY and recorded exactly this fingerprint, and the generated config
 * was made from this version. Every other case deploys. `force` exists because a person can always know something the
 * inputs do not (a platform incident, a suspect deployment).
 */
export function decideSkip(
  live: Pick<LiveDeployment, 'state' | 'meta'> | null,
  fingerprint: string | null,
  options: { force?: boolean; configCurrent?: boolean } = {},
): SkipDecision {
  if (options.force === true) return { skip: false, reason: 'forced (--force)' }
  if (fingerprint === null)
    return { skip: false, reason: 'the fingerprint could not be computed (a Vercel read failed)' }
  if (options.configCurrent !== true)
    return {
      skip: false,
      reason:
        'web/studio/config.js is missing or not generated from this version (run npm run config:site first)',
    }
  if (live === null) return { skip: false, reason: 'no live deployment to compare with' }
  if (live.state !== 'READY')
    return { skip: false, reason: `live deployment is ${live.state}, not READY` }
  const recorded = live.meta?.[FINGERPRINT_META_KEY]
  if (recorded === undefined || recorded === '') {
    return {
      skip: false,
      reason: 'the live deployment recorded no fingerprint (made before this check)',
    }
  }
  if (recorded !== fingerprint)
    return { skip: false, reason: 'an input changed since the live deployment' }
  return { skip: true, reason: 'every input matches the live deployment' }
}

/** Requirement lines with no exact version pin. An unpinned line means identical inputs can build to different output. */
export function unpinnedRequirements(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.replace(/#.*$/, '').trim())
    .filter((l) => l !== '' && !l.startsWith('-') && !/==[^=]/.test(l))
}

/** What a deployment carries in `meta`: the fingerprint (when one was computed) and the commit it was built from. */
export function deploymentMeta(
  fingerprint: string | null,
  deployedBy: string,
  sourceSha: string | undefined,
): Record<string, string> {
  return {
    deployedBy,
    ...(sourceSha === undefined || sourceSha === '' ? {} : { gitCommitSha: sourceSha }),
    ...(fingerprint === null ? {} : { [FINGERPRINT_META_KEY]: fingerprint }),
  }
}

/** A GET against Vercel's API that answers with parsed JSON, or null for anything that is not a 2xx. */
export type VercelGet = (path: string) => Promise<unknown>

export interface SkipCheck {
  fingerprint: string | null
  live: LiveDeployment | null
  decision: SkipDecision
}

/**
 * Read what the fingerprint needs from Vercel (the project's build settings and environment variable names, and the live
 * deployment's state and meta), compute it, and decide. Read-only: GET requests only. Any read that fails makes the
 * fingerprint `null` or the live deployment unknown, and both mean deploy.
 */
export async function checkPageSkip(args: {
  get: VercelGet
  projectId: string
  liveId: string
  files: readonly UploadFile[]
  deployment: PageInputs['deployment']
  envDigests: PageInputs['envDigests']
  configCurrent: boolean
  force: boolean
}): Promise<SkipCheck> {
  const project = (await args.get(`/v9/projects/${args.projectId}`)) as Record<
    string,
    unknown
  > | null
  const env = (await args.get(`/v10/projects/${args.projectId}/env`)) as {
    envs?: { key?: unknown; target?: unknown }[]
  } | null
  const fingerprint =
    project === null || env === null || !Array.isArray(env.envs)
      ? null
      : pageFingerprint({
          files: args.files,
          deployment: args.deployment,
          project: { settings: pickProjectSettings(project), envNames: envNamesOf(env.envs) },
          envDigests: args.envDigests,
        })
  let live: LiveDeployment | null = null
  if (args.liveId !== '') {
    const d = (await args.get(`/v13/deployments/${args.liveId}`)) as {
      id?: string
      url?: string
      readyState?: string
      meta?: Record<string, string> | null
    } | null
    if (d !== null)
      live = {
        id: String(d.id ?? args.liveId),
        url: String(d.url ?? ''),
        state: String(d.readyState ?? 'UNKNOWN'),
        meta: d.meta ?? null,
      }
  }
  let decision = decideSkip(live, fingerprint, {
    force: args.force,
    configCurrent: args.configCurrent,
  })
  // A skipped deploy still proves the live page with the deploy's own probes, which need its address.
  if (decision.skip && live?.url === '')
    decision = { skip: false, reason: 'the live deployment has no URL to verify' }
  return { fingerprint, live, decision }
}

/** A `VercelGet` over the real API with a bearer token. Non-2xx answers are null, which every caller treats as unknown. */
export const vercelGet =
  (token: string): VercelGet =>
  async (path) => {
    const res = await fetch(`https://api.vercel.com${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!res.ok) return null
    return (await res.json().catch(() => null)) as unknown
  }
