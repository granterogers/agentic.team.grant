/**
 * Read a Vercel project's deployments as `DeploymentRow`s (#427, item 4). GET requests only: listing deployments, aliases
 * and each deployment's builds. Shared by the read-only `check:vercel-storage` and the delete command, so the list a person
 * reviews and the list the delete command re-checks are built the same way.
 *
 * Function bundle sizes are not in the deployment object; they are `output[].size` on the deployment's builds, which is why
 * this makes one extra request per deployment (four at a time, retried on a transport cut-off).
 */
import { execFileSync } from 'node:child_process'
import type { DeploymentRow } from './vercel-retention.ts'

export interface Inventory {
  teamId: string
  projectId: string
  liveId: string
  rows: DeploymentRow[]
}

export const vercelApiGet =
  (token: string) =>
  async <T>(path: string): Promise<T> => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const res = await fetch(`https://api.vercel.com${path}`, {
          headers: { Authorization: `Bearer ${token}` },
        })
        if (!res.ok) {
          const said = ((await res.text()).match(/"message":"([^"]{0,160})/) ?? [])[1] ?? ''
          throw new Error(`GET ${path.split('?')[0]} -> http ${String(res.status)} ${said}`)
        }
        return (await res.json()) as T
      } catch (error) {
        // A cut-off transfer is not an answer; an HTTP refusal is, and is thrown above on the same path.
        if (attempt >= 5 || String(error).includes('-> http')) throw error
        await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt))
      }
    }
  }

/** Tracked documents that name each deployment id (informational: a column in the review list). */
const docReferences = (): Map<string, Set<string>> => {
  const refs = new Map<string, Set<string>>()
  try {
    const out = execFileSync(
      'git',
      ['grep', '-n', '-o', '-E', 'dpl_[A-Za-z0-9]{20,}', '--', 'docs', 'CLAUDE.md', 'README.md'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    )
    for (const line of out.split('\n')) {
      const [file, , id] = line.split(':')
      if (file !== undefined && id !== undefined)
        refs.set(id, (refs.get(id) ?? new Set()).add(file))
    }
  } catch {
    // git grep exits 1 when there is nothing to find; the column is then simply empty
  }
  return refs
}

export async function readInventory(args: {
  token: string
  teamSlug: string
  projectName: string
}): Promise<Inventory> {
  const get = vercelApiGet(args.token)
  const teams = await get<{ teams: { id: string; slug: string }[] }>('/v2/teams')
  const team = teams.teams.find((t) => t.slug === args.teamSlug)
  if (team === undefined) throw new Error(`no team ${args.teamSlug}`)
  const q = `teamId=${team.id}`

  const projects = await get<{
    projects: { id: string; name: string; targets?: { production?: { id?: string } } }[]
  }>(`/v9/projects?${q}&limit=100`)
  const project = projects.projects.find((p) => p.name === args.projectName)
  if (project === undefined) throw new Error(`no project ${args.projectName}`)
  const liveId = project.targets?.production?.id ?? ''
  if (liveId === '')
    throw new Error(`project ${args.projectName} names no live production deployment`)

  type Listed = {
    uid: string
    url: string
    created: number
    target?: string | null
    state?: string
    meta?: Record<string, string>
  }
  const listed: Listed[] = []
  for (let until: string | undefined; ; ) {
    const page = await get<{ deployments: Listed[]; pagination?: { next?: number | null } }>(
      `/v6/deployments?${q}&projectId=${project.id}&limit=100${until === undefined ? '' : `&until=${until}`}`,
    )
    listed.push(...page.deployments)
    // The last page says `next: null`, which is a number-shaped absence and not a cursor.
    const next = page.pagination?.next
    if (typeof next !== 'number' || page.deployments.length === 0) break
    until = String(next)
  }

  const aliases = new Map<string, string[]>()
  for (let until: string | undefined; ; ) {
    const page = await get<{
      aliases: { alias: string; deploymentId: string }[]
      pagination?: { next?: number | null }
    }>(`/v4/aliases?${q}&limit=100${until === undefined ? '' : `&until=${until}`}`)
    for (const a of page.aliases)
      aliases.set(a.deploymentId, [...(aliases.get(a.deploymentId) ?? []), a.alias])
    const next = page.pagination?.next
    if (typeof next !== 'number' || page.aliases.length === 0) break
    until = String(next)
  }

  const refs = docReferences()
  const sizes = async (id: string) => {
    const b = await get<{ builds: { output?: { type?: string; size?: number }[] }[] }>(
      `/v13/deployments/${id}/builds?${q}`,
    )
    const lambdas = b.builds.flatMap((x) => (x.output ?? []).filter((o) => o.type === 'lambda'))
    const each = lambdas.map((o) => o.size ?? 0)
    return {
      bundles: each.length,
      bytes: each.reduce((n, s) => n + s, 0),
      largestBundle: each.length === 0 ? 0 : Math.max(...each),
    }
  }
  const rows: DeploymentRow[] = []
  for (let i = 0; i < listed.length; i += 4) {
    const batch = listed.slice(i, i + 4)
    const done = await Promise.all(batch.map((d) => sizes(d.uid)))
    batch.forEach((d, k) => {
      rows.push({
        id: d.uid,
        url: `https://${d.url}`,
        created: d.created,
        target: d.target === 'production' ? 'production' : 'preview',
        state: d.state ?? 'UNKNOWN',
        bundles: done[k]?.bundles ?? 0,
        bytes: done[k]?.bytes ?? 0,
        largestBundle: done[k]?.largestBundle ?? 0,
        aliases: aliases.get(d.uid) ?? [],
        docRefs: [...(refs.get(d.uid) ?? [])].sort(),
        experiment: d.meta?.experiment ?? null,
      })
    })
  }
  return { teamId: team.id, projectId: project.id, liveId, rows }
}
