/**
 * #508 (migration 1140): a new project's Activity says once that you created it.
 *
 *   npx tsx scripts/isolated/created-once-508.ts <replica-db>
 *
 * Cowork session, 7 December 2026, F08: a project made in Team HQ showed "Team HQ created a project" AND "You created
 * this project" in the same second. The first is the project.created row 1105's trigger writes (actor 'Team HQ',
 * actor_kind 'user'), which app.studio_activity passed through as `who`; the second is the line it has always drawn
 * from projects.created_at.
 *
 * Asserts canonical rows from the REAL reader (app.studio_activity) on projects made by the REAL writer
 * (app.hq_create_project): exactly one creation line, credited to "you"; a rename made in the studio credited to "you";
 * a project with no project.created event (made before 1105) still says it once; a specialist's own row keeps the
 * specialist's name (control). And the check is shown able to fail: with 0920's body restored on this clone the two
 * lines come back, and with 1140's restored they go.
 *
 * Run on a disposable clone (`create database x template gate_cand`).
 */
import { readFileSync } from 'node:fs'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'x508')
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string) => (await db.execute(sql)).rows[0] as Record<string, unknown>
const results: { ok: boolean }[] = []
const check = (what: string, ok: boolean, detail: string) => {
  results.push({ ok })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} - ${detail}`)
}
type Line = { who: string; verb: string; what: string }
const activity = async (projectId: string): Promise<Line[]> =>
  ((await one(`select app.studio_activity(${lit(projectId)}::uuid, 40) as a`)).a ?? []) as Line[]
const creations = (lines: Line[]) => lines.filter((l) => l.verb === 'created')
const said = (lines: Line[]) => lines.map((l) => `${l.who} ${l.verb} ${l.what}`).join(' | ')

/* The function's body as a migration file defines it, so the sabotage restores exactly what shipped. */
const bodyFrom = (file: string): string => {
  const text = readFileSync(new URL(`../../migrations/${file}`, import.meta.url), 'utf8')
  const m = /CREATE OR REPLACE FUNCTION app\.studio_activity[\s\S]*?\n\$function\$;/.exec(text)
  if (m === null) throw new Error(`no app.studio_activity in ${file}`)
  return m[0]
}

const office = String(
  (await one('select office_id from public.offices order by created_at limit 1')).office_id,
)
const make = async (name: string): Promise<string> => {
  const r = (
    await one(`select app.hq_create_project(${lit(office)}::uuid, ${lit(name)}, 'notion',
                          ${lit(`ref${Date.now().toString(36)}${name.length}`)}, null, true, null) as r`)
  ).r as {
    project_id?: string
  }
  if (typeof r?.project_id !== 'string')
    throw new Error(`hq_create_project refused: ${JSON.stringify(r)}`)
  return r.project_id
}

// ---- a project made the way Team HQ makes one ---------------------------------------------------------------------
const made = await make('Wedding of the century')
const fresh = await activity(made)
check(
  'a new project says once that it was created',
  creations(fresh).length === 1,
  `${String(creations(fresh).length)} creation line(s): ${said(creations(fresh))}`,
)
check(
  'and it is credited to you, in the project’s own words',
  creations(fresh)[0]?.who === 'you' && creations(fresh)[0]?.what === 'this project',
  said(creations(fresh)),
)
check('no line is credited to "Team HQ"', !fresh.some((l) => l.who === 'Team HQ'), said(fresh))
const event = Number(
  (
    await one(
      `select count(*)::int as n from public.events where project_id = ${lit(made)}::uuid and action_type = 'project.created'`,
    )
  ).n,
)
check(
  'the office still keeps its project.created row (nothing rewritten)',
  event === 1,
  `${String(event)} row(s)`,
)

// ---- a rename made in the studio ------------------------------------------------------------------------------------
await db.execute(
  `update public.projects set name = 'Wedding of the decade' where project_id = ${lit(made)}::uuid`,
)
const renamed = (await activity(made)).filter((l) => l.verb !== 'created')
check(
  'a rename made in the studio is credited to you',
  renamed.length >= 1 && renamed.every((l) => l.who === 'you'),
  said(renamed),
)

// ---- a project made before 1105, which has no project.created event ---------------------------------------------------
// public.events is append-only, so the pre-1105 shape is made by switching 1105's trigger off for this one insert, on this
// disposable clone only, and back on at once.
await db.execute('alter table public.projects disable trigger projects_record_activity')
let older: string
try {
  older = await make('Garden makeover')
} finally {
  await db.execute('alter table public.projects enable trigger projects_record_activity')
}
const none = Number(
  (
    await one(
      `select count(*)::int as n from public.events where project_id = ${lit(older)}::uuid and action_type = 'project.created'`,
    )
  ).n,
)
check(
  '(setup) the older project has no creation event, as before 1105',
  none === 0,
  `${String(none)} row(s)`,
)
const old = await activity(older)
check(
  'a project with no creation event still says once that you created it',
  creations(old).length === 1 && creations(old)[0]?.who === 'you',
  said(creations(old)),
)

// ---- control: a specialist's own row keeps the specialist's name ------------------------------------------------------
const staff = String((await one('select slug from public.staff order by slug limit 1')).slug)
await db.execute(`
  insert into public.events (office_id, correlation_id, project_id, actor_kind, actor, trigger, action_type, reversible,
                             rationale_summary)
  values (${lit(office)}::uuid, gen_random_uuid(), ${lit(made)}::uuid, 'agent', ${lit(staff)}, 'studio', 'project.renamed', false,
          'isolated proof: a specialist acting')`)
const withAgent = await activity(made)
check(
  'a specialist’s row is still credited to that specialist',
  withAgent.some((l) => l.who === staff),
  said(withAgent),
)

// ---- the check can fail: 0920's body brings the two lines back --------------------------------------------------------
await db.execute(bodyFrom('0920_an_activity_row_says_which_door_it_came_through.sql'))
const sabotaged = await activity(made)
check(
  'sabotage control: with 0920’s reader restored, the creation is said twice and once by "Team HQ"',
  creations(sabotaged).length === 2 && sabotaged.some((l) => l.who === 'Team HQ'),
  said(creations(sabotaged)),
)
await db.execute(bodyFrom('1140_a_new_project_says_once_that_you_created_it.sql'))
const restored = await activity(made)
check(
  'and with 1140’s restored it is said once again',
  creations(restored).length === 1 && !restored.some((l) => l.who === 'Team HQ'),
  said(creations(restored)),
)

const failed = results.filter((r) => !r.ok).length
console.log(`\n${String(results.length - failed)}/${String(results.length)} passed`)
await db.end()
process.exitCode = failed > 0 ? 1 : 0
