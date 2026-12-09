/**
 * A plan step that posts in Slack (#515, ADR-0093): where it may post, and the post itself, through the delivery path.
 *
 * Two questions, each answered from rows the office already holds and never from anything a model wrote:
 *
 *   - WHERE: the dashboard project's own channel, in a workspace that belongs to the claimed job's office
 *     (`slack_channel_map` joined to `slack_workspaces.office_id`, the same ownership 1050 enforces at the door). One
 *     channel, or nothing: a project with two is asked about by name, never guessed between.
 *   - WITH WHAT: the workspace's own token. An office with an install is served by that install's token, the operator's
 *     office by the deployment's, and only when that token's workspace is the channel's (ADR-0065). Nobody else's.
 *
 * The post goes through `DeliveryService`, never `chat.postMessage` directly: `app.claim_delivery` asks the delivery
 * policy (`app.delivery_refusal`: harness containment, provenance, a destination another office holds) before anything
 * is sent, claims the dedupe key so a second attempt finds `already_sent`, and records how it ended. A token never
 * appears in a note, a log line or an error.
 */
import { type DeliveryResult, DeliveryService } from '../channels/delivery.ts'
import type { SqlExecutor } from '../db/executor.ts'
import { SlackClient } from './api.ts'
import { type SlackMessageBody, SlackTransport } from './transport.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`

/** The one channel a plan step may post in: the project's own, in its office's workspace. */
export interface ProjectChannel {
  readonly teamId: string
  readonly channelId: string
  readonly channelName: string
  readonly isPrivate: boolean
}

/**
 * The dashboard project's own Slack channel, or why there is none.
 *
 * Scoped by the claimed job's office twice: the project must be that office's, and so must the channel's workspace.
 * A channel the office does not hold is a channel that is not there.
 */
export const projectChannel = async (
  db: SqlExecutor,
  jobId: string,
  projectId: string,
): Promise<ProjectChannel | { readonly why: string }> => {
  const office = `app.job_office(${lit(jobId)}::uuid)`
  const { rows } = await db.execute(`
    select m.team_id, m.channel_id, m.channel_name, m.is_private
      from public.slack_channel_map m
      join public.slack_workspaces w on w.team_id = m.team_id
      join public.projects p on p.project_id = m.project_id
     where m.project_id = ${lit(projectId)}::uuid
       and p.office_id = ${office}
       and w.office_id = ${office}
       and w.installed
       and m.active and m.archived_at is null
       and m.purpose = 'project'
     order by m.created_at
     limit 2`)
  const found = rows as {
    team_id?: string
    channel_id?: string
    channel_name?: string
    is_private?: boolean
  }[]
  if (found.length === 0) {
    return {
      why: 'this dashboard project has no Slack channel of its own, so there is nowhere to post it',
    }
  }
  if (found.length > 1) {
    return {
      why: `this dashboard project has more than one Slack channel (${found
        .map((r) => `#${String(r.channel_name ?? '')}`)
        .join(', ')}), so which one to post in could not be told`,
    }
  }
  const r = found[0] ?? {}
  if (typeof r.channel_id !== 'string' || typeof r.team_id !== 'string') {
    return { why: 'the project’s Slack channel could not be read' }
  }
  return {
    teamId: r.team_id,
    channelId: r.channel_id,
    channelName: String(r.channel_name ?? r.channel_id),
    isPrivate: r.is_private === true,
  }
}

/**
 * The bot token for exactly this workspace, chosen by the claimed job's office (ADR-0065's rule, asked of one team).
 * The deployment's token is read only for the operator's own office; a person's office never borrows it.
 */
const tokenFor = async (
  db: SqlExecutor,
  jobId: string,
  teamId: string,
): Promise<string | { readonly why: string }> => {
  const office = `app.job_office(${lit(jobId)}::uuid)`
  const { rows } = await db.execute(`
    select i.team_id as install_team,
           case when i.install_id is null or i.bot_token_ref is null then null
                else app.resolve_secret(i.bot_token_ref) end as install_token,
           (${office} = app.operator_office()) as operator,
           case when ${office} = app.operator_office() then
             (select c.team_id from public.slack_app_credentials c
               where c.enabled and c.revoked_at is null and c.team_id = ${lit(teamId)} limit 1) end as deploy_team,
           case when ${office} = app.operator_office() then
             (select app.resolve_secret(c.bot_token_ref) from public.slack_app_credentials c
               where c.enabled and c.revoked_at is null and c.team_id = ${lit(teamId)} limit 1) end as deploy_token
      from (select 1) x
      left join public.slack_installs i on i.office_id = ${office} and i.state = 'active'
     limit 1`)
  const row = (rows[0] ?? {}) as {
    install_team?: string | null
    install_token?: string | null
    operator?: boolean
    deploy_team?: string | null
    deploy_token?: string | null
  }
  if (typeof row.install_team === 'string' && row.install_team !== '') {
    if (row.install_team !== teamId) {
      return {
        why: 'the project’s channel is not in the Slack workspace this office has connected',
      }
    }
    return typeof row.install_token === 'string' && row.install_token !== ''
      ? row.install_token
      : { why: 'this office’s Slack workspace is connected but its token cannot be read' }
  }
  if (row.operator === true && row.deploy_team === teamId) {
    return typeof row.deploy_token === 'string' && row.deploy_token !== ''
      ? row.deploy_token
      : { why: 'the Slack workspace is connected but its token cannot be read' }
  }
  return { why: 'this office has no Slack workspace connected that holds the project’s channel' }
}

export interface PlanPost {
  readonly jobId: string
  readonly channel: ProjectChannel
  readonly text: string
  /** The step's own key: the same step with the same words claims the same delivery and is never posted twice. */
  readonly dedupeKey: string
}

export type PlanPostResult =
  | { readonly ok: true; readonly delivery: DeliveryResult }
  | { readonly ok: false; readonly note: string }

/**
 * The message as Slack is handed it. Plain text, not mrkdwn, so what he approved is what people see: no formatting,
 * no link unfurling into somebody else's words, and no mention syntax (the words are refused for that before this).
 */
export const planPostBody = (text: string): SlackMessageBody => ({
  text,
  blocks: [{ type: 'section', text: { type: 'plain_text', text, emoji: false } }],
  username: null,
  iconUrl: null,
  iconEmoji: null,
  broadcast: false,
})

/** Post the approved words in the project's channel, once, through the delivery path. */
export const postInProjectChannel = async (
  db: SqlExecutor,
  post: PlanPost,
): Promise<PlanPostResult> => {
  let token: string | { readonly why: string }
  try {
    token = await tokenFor(db, post.jobId, post.channel.teamId)
  } catch {
    return { ok: false, note: 'which Slack workspace this belongs to could not be told' }
  }
  if (typeof token !== 'string') return { ok: false, note: token.why }
  const delivery = await new DeliveryService(
    db,
    new SlackTransport(new SlackClient(token)),
  ).deliver({
    dedupeKey: post.dedupeKey,
    accountRef: post.channel.teamId,
    targetRef: post.channel.channelId,
    threadRef: null,
    purpose: 'notice',
    jobId: post.jobId,
    body: planPostBody(post.text),
  })
  return { ok: true, delivery }
}
