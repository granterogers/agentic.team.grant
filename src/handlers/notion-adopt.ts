/**
 * Wiring a project up to the Notion it already has.
 *
 * The office side of `connectRequest`. Grant said *"there is only one current
 * notion teamspace you have access to already… just work with what you have for
 * now"*, and nothing could act on it, because attaching a data source to a
 * project was a configuration change only a terminal could make.
 *
 * This is `scripts/notion/adopt.ts` as a job. The script stays — it is how a
 * person does it deliberately, and how this got debugged — but the office no
 * longer needs one.
 *
 * ## What it will and will not decide
 *
 * It matches the shared data sources by name against the roles a project needs:
 * Projects, Tasks, Docs. Where exactly one matches, it attaches. Where two
 * match — which is what happens with two teamspaces each holding a "Tasks" — it
 * attaches neither and says which ones it could not choose between, because
 * writing a curriculum into the wrong teamspace is silent and tedious to undo.
 *
 * It never creates anything in Notion. Adopting is pointing at what is already
 * there; if nothing is shared, the answer is a sentence about sharing it.
 */

import { credentialSql } from '../credentials/deployment.ts'
import type { SqlExecutor } from '../db/executor.ts'
import type { Handler, HandlerOutput, Job } from '../jobs/worker.ts'
import { NotionClient } from '../notion/api.ts'
import { listDataSources, schemaOf } from '../notion/structure.ts'
import { count } from '../text/plain.ts'
import { governEffect } from './approval-gate.ts'
import {
  ATTACH_NO,
  ATTACH_YES,
  type AttachTarget,
  attachEffect,
  attachWriteTool,
  heldClause,
} from './attach-gate.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`

/** Which shared database plays which role for a project. */
const WANTED = [
  { names: ['Projects'], kind: 'artifact' },
  { names: ['Tasks'], kind: 'task' },
  { names: ['Docs', 'Documents'], kind: 'document' },
] as const

export interface NotionAdoptDeps {
  readonly db: SqlExecutor
}

export function notionAdoptHandler(deps: NotionAdoptDeps): Handler {
  const { db } = deps
  return {
    kind: 'office.notion_adopt',
    handle: async (job: Job): Promise<HandlerOutput> => {
      const base = {
        confidence: 'high' as const,
        evidence: 'verified' as const,
        sources: [`job:${job.jobId}`],
        contradictions: null,
        path: 'deterministic_retrieval' as const,
        model: null,
      }

      if (job.projectId === null || job.projectId === undefined) {
        return {
          ...base,
          body: 'I do not know which project to wire up. Say which one and I will do it.',
          announce: true,
        } satisfies HandlerOutput
      }

      const setup = (
        await db.execute(`
          select
            ${credentialSql('notion.integration_token')} as token,
            (select name from public.projects
              where office_id = app.job_office(${lit(job.jobId)}::uuid)
                and project_id = ${lit(job.projectId)}::uuid) as project_name
        `)
      ).rows[0] as { token?: string | null; project_name?: string | null }

      const token = String(setup.token ?? '')
      if (token === '') {
        return {
          ...base,
          body: 'There is no Notion token in the vault, so there is nothing to attach to.',
          announce: true,
          severity: 'important',
        } satisfies HandlerOutput
      }

      const client = new NotionClient(token)
      const shared = await listDataSources(client)
      if (shared.length === 0) {
        return {
          ...base,
          body:
            'Nothing is shared with the Notion integration yet, so there is nowhere to ' +
            'attach. In Notion, open the database you want us to use, then Share → ' +
            'invite the Agentic integration.',
          announce: true,
        } satisfies HandlerOutput
      }

      const attached: string[] = []
      const unclear: string[] = []
      const absent: string[] = []
      /** Matched, and not attached: the boundary asked first or said no (#393). One clause each. */
      const held: string[] = []
      const heldTitles: string[] = []
      let asked = false
      const projectName = String(setup.project_name ?? 'this project')

      for (const want of WANTED) {
        const matches = shared.filter((s) =>
          want.names.some((n) => s.title.toLowerCase() === n.toLowerCase()),
        )
        if (matches.length === 0) {
          absent.push(want.names[0])
          continue
        }
        if (matches.length > 1) {
          // Two teamspaces, two databases called Tasks, nothing to tell them
          // apart. Naming them is more use than picking one.
          unclear.push(`${String(matches.length)} called "${String(matches[0]?.title)}"`)
          continue
        }
        const only = matches[0]
        if (only === undefined) continue
        /*
          A HOME DATABASE IS WHERE THE OFFICE WRITES, SO ATTACHING ONE IS ASKED ABOUT (#393).

          `office.notion_import` writes into exactly the `home` databases a project is attached to, so this insert is a
          decision about future reach, and it goes through the one boundary with the fingerprint {project, connector,
          ref}. A person's own "wire this up" proceeds; adopt run by anything else asks, naming the database, and the
          yes starts this same kind again as a child, which finds the answer on its parent. A No stands.
        */
        const target: AttachTarget = {
          projectId: job.projectId,
          projectName,
          connector: 'notion',
          ref: only.id,
          role: 'home',
          label: `the Notion database “${only.title}”`,
        }
        const tool = attachWriteTool(target.connector, target.role) ?? 'notion.write'
        const decision = await governEffect(db, job, {
          ...attachEffect(target, tool),
          agent: 'operations-director',
          onYes: { yes: ATTACH_YES, no: ATTACH_NO },
        })
        if (!decision.ok) {
          held.push(heldClause(target, decision))
          heldTitles.push(only.title)
          if (decision.blocker !== null && !decision.quiet) asked = true
          continue
        }
        await db.execute(`
          insert into public.project_attachments
            (project_id, connector, external_ref, display_name, role, artifact_kind, ref_kind)
          select op.project_id, 'notion', ${lit(only.id)},
                 ${lit(only.title)}, 'home', ${lit(want.kind)}, 'data_source'
            from public.projects op
           where op.office_id = app.job_office(${lit(job.jobId)}::uuid)
             and op.project_id = ${lit(job.projectId)}::uuid
          on conflict (project_id, connector, external_ref, role) do update
            set enabled = true, disabled_reason = null, updated_at = app.now_utc()
        `)
        /*
          This mints NO authority. Adopt picks a database by its title among whatever is shared with the integration,
          which is not Grant deliberately connecting that destination; pressing Connect on it (a person's attach,
          0641) is what gives the standing yes for that one database. An independent review found the earlier mint
          here made any shared database called "Tasks" a standing-write target.
        */
        attached.push(only.title)
      }

      if (attached.length > 0) {
        // The prompt asked for exactly this, so it stops asking.
        await db.execute(`
          delete from public.project_connector_choices
           where project_id = ${lit(job.projectId)}::uuid and connector = 'notion'
             and project_id in (select op.project_id from public.projects op
                                 where op.office_id = app.job_office(${lit(job.jobId)}::uuid))
        `)
      }

      // The schemas, in the answer. Whoever writes next needs the real property
      // names and the real select options, and finding them out by being
      // rejected is the slow way.
      const described: string[] = []
      for (const title of attached) {
        const source = shared.find((s) => s.title === title)
        if (source === undefined) continue
        const schema = await schemaOf(client, source.id)
        const options = schema.properties
          .filter((p) => p.type === 'select' || p.type === 'status')
          .map((p) => `${p.name}: ${p.options.join(' / ')}`)
        described.push(`${title} — ${options.join('; ') || 'no status field'}`)
      }

      const project = projectName
      const parts: string[] = []
      if (attached.length > 0) {
        parts.push(
          `${project} is now wired to ${count(attached.length, 'Notion database', 'Notion databases')}: ` +
            `${attached.join(', ')}.`,
        )
        parts.push(described.join('\n'))
      }
      for (const clause of held) {
        parts.push(`${clause}.`)
      }
      if (unclear.length > 0) {
        parts.push(
          `I could not choose between ${unclear.join(' and ')} — same name, different ` +
            'teamspaces. Tell me which and I will attach it.',
        )
      }
      if (absent.length > 0) {
        parts.push(
          `Nothing is shared called ${absent.join(' or ')}, so ${project} has nowhere to ` +
            'put those. Share it in Notion and say the word.',
        )
      }
      if (parts.length === 0) parts.push('Nothing to attach — it is already wired up.')

      /*
        Grant: *"can't it list the available teamspaces and ask me which one to
        use?"*

        Not teamspaces — Notion's API has no such object, on any version. A
        database inside a teamspace reports its parent as `workspace` and the
        words `teamspace`, `space_id` and `section` appear nowhere in the
        payload, so there is nothing to enumerate and I will not invent a list
        that looks authoritative and is guesswork.

        What IS enumerable is every database shared with the integration, which
        is the thing a write actually needs. So the answer to his question is
        yes, one level down: here is the real list, and if the right one is not
        on it the reason is that it has not been shared, which is the sentence
        that follows.
      */
      // A database waiting on his answer is not "everything else": it is named above with its question.
      const placed = new Set([...attached, ...heldTitles])
      const rest = shared.filter((s) => !placed.has(s.title))
      if (rest.length > 0) {
        parts.push(
          `Everything else shared with us: ${rest.map((s) => s.title).join(', ')}. Say the ` +
            'word if one of those should be the Projects, Tasks or Docs database instead — ' +
            'Notion has no teamspace in its API, so these databases are as far as I can see.',
        )
      }

      return {
        ...base,
        body: parts.join('\n\n'),
        announce: attached.length > 0 || unclear.length > 0 || asked,
      } satisfies HandlerOutput
    },
  }
}
