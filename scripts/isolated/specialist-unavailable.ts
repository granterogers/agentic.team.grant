/**
 * REG-018 / COS-006 / COS-098 — a hand-off to a specialist who is not available is the Chief of Staff's, BEFORE any
 * attempt, and nobody else is convened from inside it.
 *
 *   npx tsx scripts/isolated/specialist-unavailable.ts <replica-db>
 *
 * `specialist-reassign` and `specialist-reassign-worker` prove the case where the specialist's attempt FAILED. This is
 * the case before any attempt: the hand-off was made, then the specialist left the active roster (`staff.active` false)
 * before the worker took the child. Drives the REAL `instructionHandler` on a real hand-off child (`enqueue_child_once`
 * under a real Telegram turn). The only stand-in is the model: every prompt it is shown is recorded.
 *
 * Asserts:
 *   1. CONTROL: while the specialist is on the roster, the hand-off is answered in the specialist's name (the job's
 *      `recipient_agent`, and the answering prompt's "You are <name>, <title>").
 *   2. With the specialist off the roster, the hand-off is answered by the Chief of Staff (`recipient_agent` and prompt).
 *   3. ...and nothing is convened from inside it: the hand-off has no child jobs of its own.
 *   4. ...and it is never put on Grant: no job of this hand-off is addressed or answered as Grant.
 *
 * Shown able to fail: with the fix in `speaker` switched off, assertion 2 went red (the hand-off was routed again and
 * answered by another specialist, `strategy-director`, chosen by subject), while the control stayed green.
 *
 * Replica only; the guard refuses anything else. The roster change is undone before the proof ends.
 */
import { instructionHandler } from '../../src/handlers/instruction.ts'
import type { Job } from '../../src/jobs/worker.ts'
import type { ProviderRouter } from '../../src/providers/router.ts'
import { isolated } from './guard.ts'
import { realParent } from './real-telegram.ts'

const db = await isolated(process.argv[2] ?? 'post')
const results: { what: string; ok: boolean; detail: string }[] = []
const check = (what: string, ok: boolean, detail: string) => {
  results.push({ what, ok, detail })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} — ${detail}`)
}
const one = async (sql: string) => (await db.execute(sql)).rows[0] as Record<string, unknown>
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`

const tag = Date.now().toString(36)
const SPECIALIST = 'research-director'
const person = async (slug: string) => {
  const r = await one(`select name, title from public.staff where slug = ${lit(slug)}`)
  return `You are ${String(r.name)}, ${String(r.title)} on a small team.`
}
const specialistVoice = await person(SPECIALIST)
const chiefVoice = await person('chief-of-staff')

const shown: string[] = []
const stub = {
  complete: async (req: { messages: { role: string; content: string }[] }) => {
    const system = req.messages[0]?.content ?? ''
    shown.push(system)
    if (system.startsWith('You route one request')) return { content: 'none', model: 'una/stub' }
    if (system.startsWith('You are the chief of staff of a small office'))
      return { content: '{}', model: 'una/stub' }
    return { content: 'STUB HAND-OFF ANSWER', model: 'una/stub' }
  },
}
const handler = instructionHandler({ db, router: stub as unknown as ProviderRouter })

const made: string[] = []
/** A real hand-off: a child of a real Telegram turn, addressed to the specialist, handed off by the chief. */
async function handOff(label: string): Promise<{ child: string; job: Job }> {
  const parent = await realParent(db)
  made.push(parent)
  const office = String((await one(`select app.job_office('${parent}'::uuid)::text as o`)).o)
  /*
    Worded as a request for the team, naming a colleague, so that a hand-off which ROUTED again would convene somebody
    (the selective-delegation reader calls it "team"). A routine wording would stay with the chief by that reader alone
    and could not tell the fixed path from the old fall-through.
  */
  const colleague = String(
    (
      await one(
        `select split_part(name, ' ', 1) as n from public.staff where slug = 'finance-director'`,
      )
    ).n,
  )
  const instruction = `Ask ${colleague} and the team to investigate the venue options ${label} ${tag} and recommend one`
  const child = String(
    (
      await one(`select app.enqueue_child_once('${office}'::uuid, '${parent}'::uuid, 'office.instruction',
        ${lit(`${SPECIALIST}: ${instruction}`)},
        jsonb_build_object('instruction', ${lit(instruction)}, 'addressed_to', ${lit(SPECIALIST)},
                           'origin_channel', 'telegram', 'command_id', '', 'handed_off_by', 'chief-of-staff'),
        false, null, null, null, null) ->> 'job_id' as j`)
    ).j,
  )
  made.push(child)
  const row = await one(
    `select correlation_id::text as c, project_id::text as p from public.jobs where job_id = '${child}'::uuid`,
  )
  return {
    child,
    job: {
      jobId: child,
      kind: 'office.instruction',
      correlationId: String(row.c),
      projectId: row.p === null ? null : String(row.p),
      idempotencyKey: `una-${child}`,
      attempt: 1,
      officeId: office,
    } as Job,
  }
}
const recipient = async (job: string) =>
  String(
    (
      await one(
        `select coalesce(recipient_agent, '') as r from public.jobs where job_id = '${job}'::uuid`,
      )
    ).r,
  )
const childrenOf = async (job: string) =>
  Number(
    (await one(`select count(*)::int as n from public.jobs where parent_job_id = '${job}'::uuid`))
      .n,
  )

try {
  // 1. CONTROL: the specialist is on the roster.
  await db.execute(`update public.staff set active = true where slug = ${lit(SPECIALIST)}`)
  const on = await handOff('on-roster')
  shown.length = 0
  await handler.handle(on.job, db)
  const onPrompt = shown.join('\n')
  check(
    'CONTROL: a hand-off to a specialist on the roster is answered in the specialist’s name',
    (await recipient(on.child)) === SPECIALIST && onPrompt.includes(specialistVoice),
    `recipient=${await recipient(on.child)}; voiced as specialist=${String(onPrompt.includes(specialistVoice))}`,
  )

  // 2-4. The specialist left the roster after the hand-off was made, before the worker took it.
  const off = await handOff('off-roster')
  await db.execute(`update public.staff set active = false where slug = ${lit(SPECIALIST)}`)
  shown.length = 0
  await handler.handle(off.job, db)
  const offPrompt = shown.join('\n')
  check(
    'with the specialist off the roster, the Chief of Staff answers the hand-off herself',
    (await recipient(off.child)) === 'chief-of-staff' &&
      offPrompt.includes(chiefVoice) &&
      !offPrompt.includes(specialistVoice),
    `recipient=${await recipient(off.child)}; voiced as chief=${String(offPrompt.includes(chiefVoice))}; as specialist=${String(offPrompt.includes(specialistVoice))}`,
  )
  check(
    'nothing is convened from inside the hand-off (it has no child jobs of its own)',
    (await childrenOf(off.child)) === 0,
    `children=${String(await childrenOf(off.child))}`,
  )
  const onGrant = Number(
    (
      await one(`select count(*)::int as n from public.jobs
        where (job_id = '${off.child}'::uuid or parent_job_id = '${off.child}'::uuid)
          and (coalesce(recipient_agent, '') = 'grant' or pinned_config ->> 'addressed_to' = 'grant')`)
    ).n,
  )
  check('it is never put on Grant', onGrant === 0, `jobs on Grant=${String(onGrant)}`)
} finally {
  await db.execute(`update public.staff set active = true where slug = ${lit(SPECIALIST)}`)
  await db.execute(
    `update public.jobs set state = 'cancelled', state_reason = 'proof: cleared'
      where job_id in (${made.map((j) => `'${j}'::uuid`).join(', ') || 'null'}) and state in ('queued', 'paused', 'retrying')`,
  )
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${String(results.length - failed.length)}/${String(results.length)} ok`)
await db.end()
process.exitCode = failed.length === 0 ? 0 : 1
