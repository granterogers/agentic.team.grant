/**
 * Migration 1130, the case one session cannot show: three posts of the same words landing AT ONCE (B4-28's triple press,
 * from a second tab or an old page the browser guard does not cover) are one command. Three connections to a LOCAL replica
 * clone insert together; the advisory lock serialises them, and the second and third see the first still going out.
 * Then the control: the same words posted one after another, each acknowledged before the next, are separate commands (the
 * rule e2e-convergence H1 proves end to end).
 *
 *   env -u SUPABASE_ACCESS_TOKEN -u SUPABASE_PROJECT_REF -u SUPABASE_SERVICE_ROLE_KEY -u SUPABASE_DB_URL \
 *     npx tsx scripts/isolated/ux-be/09-echo-concurrent.ts <replica-db>
 */
import { isolated } from '../guard.ts'

const name = process.argv[2] ?? 'cand_echo'
const conns = [await isolated(name), await isolated(name), await isolated(name)]
const [db] = conns
if (db === undefined) throw new Error('no connection')
type Row = Record<string, unknown>
let failed = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failed += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail === '' ? '' : ` - ${detail}`}`)
}
for (const c of conns) await c.execute(`set application_name = 'PostgREST proof'`)

const first = async (sql: string): Promise<Row | undefined> =>
  ((await db.execute(sql)).rows as Row[])[0]
const office = String(
  (await first(`select office_id from public.offices where kind = 'person' limit 1`))?.office_id,
)
const actor = String((await first(`select app.office_actor('${office}') as a`))?.a)
// Paused: an active project must have an attachment, and what is proven here does not depend on routing.
const project = String(
  (
    await first(
      `insert into public.projects (office_id, slug, name, status) values ('${office}', 'zz-echo-c', 'Echo concurrent', 'paused') returning project_id`,
    )
  )?.project_id,
)
const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
const post = (c: (typeof conns)[number], words: string, key: string): Promise<string | null> =>
  c
    .execute(
      `insert into public.inbound_commands (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key, project_id)
       values ('${office}', 'teamhq', ${lit(`h:${key}`)}, ${lit(actor)}, ${lit(words)}, ${lit(`voice:turn:s.${key}`)}, '${project}')
       returning command_id`,
    )
    .then((r) => String((r.rows as Row[])[0]?.command_id ?? '') || null)
const count = async (words: string): Promise<number> =>
  Number(
    (
      await first(
        `select count(*) as n from public.inbound_commands where instruction = ${lit(words)}`,
      )
    )?.n,
  )

/*
  1. Three at once, each a SLOW request: it inserts, then holds its transaction open for 300 ms before committing. Fast
  autocommit inserts rarely overlap, so without this the proof stayed green with the lock removed. Held open, the three
  overlap every time: with the lock the second and third wait for the first to commit and then see it; without it, none
  sees an uncommitted row and all three are filed.
*/
const slowPost = async (
  c: (typeof conns)[number],
  words: string,
  key: string,
): Promise<string | null> => {
  await c.execute('begin')
  try {
    const id = await post(c, words, key)
    await c.execute('select pg_sleep(0.3)')
    await c.execute('commit')
    return id
  } catch (e) {
    await c.execute('rollback')
    throw e
  }
}
const w = 'Add a to-do: book the photographer'
const got = await Promise.all(conns.map((c, i) => slowPost(c, w, `c${String(i)}`)))
check(
  'three identical posts landing together are ONE command',
  (await count(w)) === 1 && got.filter((g) => g !== null).length === 1,
  `${String(await count(w))} command(s), returned ${JSON.stringify(got)}`,
)
const filed = got.find((g) => g !== null) ?? ''
const echoed = String(
  (
    await first(
      `select public.echoed_command('${office}', ${lit(actor)}, 'teamhq', '${project}', ${lit(w)}) as c`,
    )
  )?.c ?? '',
)
check(
  'and each absorbed post is answered with that command',
  echoed === filed,
  `${echoed} vs ${filed}`,
)

// 2. Control: one after another, each acknowledged (its job made) before the next is sent.
const s = 'Add a to-do: email the printer'
for (const k of ['s1', 's2']) {
  const id = await post(db, s, k)
  if (id !== null) await db.execute(`select app.enqueue_inbound('${id}')`)
  await new Promise((r) => setTimeout(r, 30))
}
check(
  'the same words sent again AFTER the office acknowledged the first are two commands',
  (await count(s)) === 2,
  String(await count(s)),
)

// 3. Control: three at once in three different projects are three commands.
const others: string[] = []
for (const slug of ['zz-echo-c1', 'zz-echo-c2', 'zz-echo-c3']) {
  others.push(
    String(
      (
        await first(
          `insert into public.projects (office_id, slug, name, status) values ('${office}', '${slug}', '${slug}', 'paused') returning project_id`,
        )
      )?.project_id,
    ),
  )
}
const x = 'Add a to-do: same words, three projects'
await Promise.all(
  conns.map((c, i) =>
    c.execute(
      `insert into public.inbound_commands (office_id, origin_channel, origin_ref, actor, instruction, dedupe_key, project_id)
       values ('${office}', 'teamhq', 'h:x${String(i)}', ${lit(actor)}, ${lit(x)}, 'voice:turn:s.x${String(i)}', '${others[i] ?? ''}')`,
    ),
  ),
)
check(
  'three at once into three projects are three commands',
  (await count(x)) === 3,
  String(await count(x)),
)

for (const c of conns) await c.end()
if (failed === 0) console.log('PASS 09-echo-concurrent')
process.exit(failed === 0 ? 0 : 1)
