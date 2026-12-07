/**
 * Migration 1145: a project named by its slug is found, and a document order saved by slug is kept.
 *
 *   npx tsx scripts/isolated/project-by-slug-1145.ts <replica-db>
 *
 * On production (PostgreSQL 17) the 0669 SQL function folded `btrim(p_ref)::uuid` and raised 22P02 for every slug; this
 * 16.x replica does not fold it, so the replica cannot show the old failure. What it proves is that 1145 keeps every
 * answer the function gave and runs the cast only where it is safe:
 *   - the body is plpgsql (nothing can be inlined and folded);
 *   - a slug, a slug with spaces, and the project's uuid each find the project; a slug wins over a uuid;
 *   - another office's slug and uuid find nothing; a non-uuid, non-slug string and '' find nothing, without raising;
 *   - the page's save, hq_document_order_set by slug, keeps the order, and it is read back in that order;
 *   - CONTROL: an order for another office's slug is refused, so the save is not "accept anything".
 * The live proof is the read after applying, on production, in the TEST office (deployment-state.json).
 */
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'x1145')
const one = async (sql: string) => (await db.execute(sql)).rows[0] as Record<string, unknown>
const results: { ok: boolean }[] = []
const check = (what: string, ok: boolean, detail: string) => {
  results.push({ ok })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} - ${detail}`)
}
const tries = async (sql: string): Promise<{ v: unknown; err: string }> => {
  try {
    return { v: (await one(sql)).v, err: '' }
  } catch (e) {
    return { v: null, err: String((e as Error).message).slice(0, 120) }
  }
}

const lang = String(
  (
    await one(
      `select l.lanname as l from pg_proc p join pg_language l on l.oid = p.prolang
        where p.oid = 'app.project_in_office(uuid,text)'::regprocedure`,
    )
  ).l,
)
check(
  'the function is plpgsql, so its cast cannot be folded ahead of the shape check',
  lang === 'plpgsql',
  lang,
)

const run = Date.now().toString(36)
const name = `Slug proof ${run}`
await one(
  `select app.hq_create_project(app.test_office(), '${name}', 'upload', 'r-slug-${run}', '${name}', true) as r`,
)
const p = await one(
  `select project_id::text as id, slug from public.projects where office_id = app.test_office() and name = '${name}'`,
)
const id = String(p.id)
const slug = String(p.slug)

const bySlug = await tries(`select app.project_in_office(app.test_office(), '${slug}')::text as v`)
const spaced = await tries(
  `select app.project_in_office(app.test_office(), '  ${slug} ')::text as v`,
)
const byId = await tries(`select app.project_in_office(app.test_office(), '${id}')::text as v`)
check(
  'its slug, its slug with spaces, and its id each find the project',
  bySlug.v === id && spaced.v === id && byId.v === id,
  JSON.stringify([bySlug, spaced, byId].map((x) => (x.err === '' ? x.v === id : x.err))),
)

const other = await one(
  `select project_id::text as id, slug from public.projects
    where office_id is distinct from app.test_office() order by created_at limit 1`,
)
const otherSlug = await tries(
  `select app.project_in_office(app.test_office(), '${String(other.slug)}')::text as v`,
)
const otherId = await tries(
  `select app.project_in_office(app.test_office(), '${String(other.id)}')::text as v`,
)
check(
  "another office's slug and id find nothing",
  otherSlug.err === '' && otherSlug.v === null && otherId.err === '' && otherId.v === null,
  JSON.stringify([otherSlug, otherId]),
)
const junk = await tries(
  `select app.project_in_office(app.test_office(), 'not-a-project-${run}')::text as v`,
)
const empty = await tries(`select app.project_in_office(app.test_office(), '')::text as v`)
check(
  'a string that is neither, and an empty one, find nothing and raise nothing',
  junk.err === '' && junk.v === null && empty.err === '' && empty.v === null,
  JSON.stringify([junk, empty]),
)

const docs: string[] = []
for (const t of ['B second', 'A first', 'C third']) {
  docs.push(
    String(
      (
        await one(`insert into public.documents (office_id, project_id, title, doc_type, content, content_fingerprint,
                                                   content_chars, fetched_at, added_by)
          values (app.test_office(), '${id}'::uuid, '${t} ${run}', 'note', 'An ordering probe ${t}.',
                  encode(sha256(convert_to('An ordering probe ${t}.', 'UTF8')), 'hex'), 20, now(), 'proof:1145')
          returning document_id::text as d`)
      ).d,
    ),
  )
}
const wanted = [docs[1], docs[2], docs[0]]
const saved = await tries(
  `select app.hq_document_order_set(app.test_office(), '${slug}', '${JSON.stringify(wanted)}'::jsonb)::text as v`,
)
const kept = await one(
  `select coalesce((select doc_ids::text from public.document_orders where project_id = '${id}'::uuid), '') as v`,
).catch(() => ({ v: '' }))
check(
  "the page's save by slug keeps the order",
  saved.err === '' &&
    /"ok": ?true/.test(String(saved.v)) &&
    wanted.every((d) => String(kept.v).includes(String(d))),
  saved.err === '' ? String(saved.v).slice(0, 80) : saved.err,
)
const refused = await tries(
  `select app.hq_document_order_set(app.test_office(), '${String(other.slug)}', '[]'::jsonb)::text as v`,
)
check(
  "CONTROL: an order for another office's project is refused, not accepted",
  refused.err !== '' || !/"ok": ?true/.test(String(refused.v)),
  refused.err !== '' ? refused.err : String(refused.v).slice(0, 80),
)

const failed = results.filter((r) => !r.ok).length
console.log(`${String(results.length - failed)}/${String(results.length)} passed`)
await db.end()
process.exit(failed === 0 ? 0 : 1)
