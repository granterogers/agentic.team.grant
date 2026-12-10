// biome-ignore-all lint/suspicious/noExplicitAny: SQL results are untyped rows
/**
 * The database side of a dropped file at its edges: empty, malformed, very large, and hostile names (capability coverage,
 * Documents gap; ADR-0098).
 *
 *   npx tsx scripts/isolated/file-edges.ts <replica-db>
 *
 * The gateway half (decode, size, name, taking an object back when its row is not written) is proved through the real
 * handler in tests/gateway/document-upload-edges.test.ts. This half drives the REAL functions the gateway calls after it,
 * `hq_upload_target`, `record_file_document` and `index_file_text`, and the reader the Docs screen draws from,
 * `hq_project_documents`, inside one transaction that is rolled back. Replica only; the guard refuses anything else.
 *
 * Asserts:
 *   1. the target is judged inside the office: a missing project and another office's answer the same refusal;
 *   2. an empty file is refused with a sentence and writes no row; so is a file for another office's project;
 *   3. the database itself refuses half a file row (a path with no size or type), so a half-written row cannot exist;
 *   4. hostile names are stored exactly as the gateway passes them and come back exactly on the Docs screen;
 *   5. a malformed file (a PDF that is not one, a type that disagrees with its name) is filed and shown, not indexed;
 *      the declared type decides whether the Docs screen can preview it;
 *   6. very large: 8 MiB is filed with its size; the bucket limit is the policy object limit and above the gateway limit;
 *      a million characters of text is indexed, bounded at 400,000, and found by search;
 *   7. a file sent twice is one row; indexing another office's document is the same answer as a missing one.
 */
import { MAX_OBJECT_BYTES, MAX_UPLOAD_BYTES } from '../../src/files/policy.ts'
import { isolated } from './guard.ts'

const db = await isolated(process.argv[2] ?? 'post')
const results: boolean[] = []
const check = (what: string, ok: boolean, detail = ''): void => {
  results.push(ok)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === '' ? '' : ` - ${detail}`}`)
}
const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
const one = async (sql: string): Promise<any> => (await db.execute(sql)).rows[0] as any
const val = async (sql: string): Promise<any> => {
  const r = await one(sql)
  return r === undefined ? undefined : Object.values(r)[0]
}
const json = (v: unknown): any => (typeof v === 'string' ? JSON.parse(v) : v)

const offices = (
  await db.execute(`select office_id::text as o from public.offices order by created_at limit 2`)
).rows as { o: string }[]
const office = String(offices[0]?.o)
const other = String(offices[1]?.o)
const O = `${lit(office)}::uuid`
const run = Date.now().toString(36)

await db.execute('begin')
try {
  const mk = async (o: string, name: string): Promise<{ id: string; slug: string }> => {
    const r = json(
      await val(
        `select app.hq_create_project(${lit(o)}::uuid, ${lit(name)}, 'upload', ${lit(`files-${run}-${name.toLowerCase().replace(/\W+/g, '-')}`)}, ${lit(name)}, true)::text`,
      ),
    )
    return { id: String(r.project_id), slug: String(r.slug) }
  }
  const mine = await mk(office, `Files ${run}`)
  const theirs = await mk(other, `Their files ${run}`)
  const P = `${lit(mine.id)}::uuid`
  const rowsIn = async (project: string): Promise<number> =>
    Number(
      await val(
        `select count(*)::int from public.documents where project_id = ${lit(project)}::uuid`,
      ),
    )
  let n = 0
  const record = async (
    title: string,
    mime: string,
    bytes: number,
    project = mine.id,
    path = `${mine.id}/upload/${crypto.randomUUID()}.bin`,
  ): Promise<any> => {
    n += 1
    return json(
      await val(
        `select app.record_file_document(${O}, ${lit(project)}::uuid, ${lit(title)}, ${lit(path)}, ${lit(mime)}, ${String(bytes)}, p_added_by => 'sam', p_origin => 'yours')::text`,
      ),
    )
  }
  const docs = async (): Promise<any[]> =>
    json(await val(`select app.hq_project_documents(${O}, ${lit(mine.slug)}, false)::text`))
      .documents as any[]

  // ---- 1. the target ----------------------------------------------------------------------------------------------------
  const target = async (project: string): Promise<any> =>
    json(
      await val(
        `select public.hq_upload_target(${O}, 'document_upload', ${lit(project)}::uuid, null, 'grant')::text`,
      ),
    )
  const ownTarget = await target(mine.id)
  const missing = await target(crypto.randomUUID())
  const foreign = await target(theirs.id)
  check(
    "1. an upload target is this office's own project; a missing project and another office's get the same refusal",
    ownTarget.ok === true &&
      ownTarget.project_id === mine.id &&
      missing.error === 'no such dashboard project' &&
      JSON.stringify(foreign) === JSON.stringify(missing),
    `${JSON.stringify(missing)} / ${JSON.stringify(foreign)}`,
  )

  // ---- 2. empty, and another office's project ------------------------------------------------------------------------------
  const empty = await record('empty.pdf', 'application/pdf', 0)
  const negative = await record('negative.pdf', 'application/pdf', -5)
  check(
    '2. an empty file (0 bytes, or a size below zero) is refused with a sentence, and no row is written',
    empty.error === 'a file with no bytes is not a file' &&
      negative.error === 'a file with no bytes is not a file' &&
      (await rowsIn(mine.id)) === 0,
    String(empty.error),
  )
  const cross = await record(
    'theirs.pdf',
    'application/pdf',
    10,
    theirs.id,
    `${theirs.id}/upload/x.pdf`,
  )
  check(
    "2. a file for another office's project is refused, and neither project gains a row",
    cross.error === 'no such dashboard project' &&
      (await rowsIn(theirs.id)) === 0 &&
      (await rowsIn(mine.id)) === 0,
    String(cross.error),
  )

  // ---- 3. half a row cannot exist -----------------------------------------------------------------------------------------
  let half = ''
  await db.execute('savepoint half_row')
  try {
    await db.execute(
      `insert into public.documents (office_id, project_id, title, storage_path, origin, state, added_by)
       values (${O}, ${P}, 'half', ${lit(`${mine.id}/upload/half.pdf`)}, 'yours', 'approved', 'sam')`,
    )
    await db.execute('release savepoint half_row')
  } catch (error) {
    half = String((error as Error).message)
    await db.execute('rollback to savepoint half_row')
  }
  check(
    '3. a file row with a stored path but no size or type is refused by the database itself, and nothing is left',
    half.includes('documents_file_is_complete') && (await rowsIn(mine.id)) === 0,
    half.slice(0, 100),
  )

  // ---- 4. hostile names ---------------------------------------------------------------------------------------------------
  const hostile = [
    '../../x',
    '..\\..\\Windows\\system32\\evil.dll',
    "x'); drop table public.documents; --.pdf",
    '<img src=x onerror=alert(1)>.html',
    'تقرير نهائي.pdf',
    `a${'😀'.repeat(199)}`,
    'Café crème été.docx',
  ]
  const paths = new Map<string, string>()
  for (const title of hostile) {
    const path = `${mine.id}/upload/${crypto.randomUUID()}`
    paths.set(title, path)
    await record(title, 'text/plain', 5, mine.id, path)
  }
  const shown = await docs()
  const stored = (
    await db.execute(`select title, storage_path from public.documents where project_id = ${P}`)
  ).rows as { title: string; storage_path: string }[]
  check(
    '4. every hostile name is stored exactly as given, each under its own path in the project folder',
    hostile.every((t) => stored.some((r) => r.title === t && r.storage_path === paths.get(t))) &&
      stored.every((r) => r.storage_path.startsWith(`${mine.id}/upload/`)),
    `${String(stored.length)} rows`,
  )
  check(
    '4. ...and comes back exactly on the Docs screen, as a file that can be opened',
    hostile.every((t) => shown.some((d) => d.title === t && d.has_file === true)),
    `${String(shown.length)} items`,
  )
  check(
    '4. ...and the documents table is still there, whatever the name said',
    Number(await val(`select count(*)::int from public.documents where project_id = ${P}`)) ===
      hostile.length,
  )

  // ---- 5. malformed ---------------------------------------------------------------------------------------------------
  const fakePdf = await record('not really.pdf', 'application/pdf', 24)
  const mismatch = await record('photo.xlsx', 'image/png', 12)
  const octet = await record('scan.pdf', 'application/octet-stream', 2048)
  const after = await docs()
  const by = (id: string): any => after.find((d) => d.id === id)
  check(
    '5. a .pdf that is not a PDF is filed and shown as a PDF file, and is not claimed to be searchable',
    by(fakePdf.document_id)?.kind === 'pdf' &&
      by(fakePdf.document_id)?.has_file === true &&
      by(fakePdf.document_id)?.indexed === false,
    JSON.stringify({
      kind: by(fakePdf.document_id)?.kind,
      indexed: by(fakePdf.document_id)?.indexed,
    }),
  )
  check(
    '5. a file whose declared type disagrees with its name is shown by what it declared',
    by(mismatch.document_id)?.kind === 'image' && by(mismatch.document_id)?.mime === 'image/png',
  )
  check(
    '5. the declared type decides the preview: a PDF sent as application/pdf can be previewed, one sent with no type cannot',
    by(fakePdf.document_id)?.thumbnail?.previewable_from_file === true &&
      by(octet.document_id)?.thumbnail?.previewable_from_file === false,
    'why Team HQ now sends the type the browser read (ADR-0098)',
  )

  // ---- 6. very large ---------------------------------------------------------------------------------------------------
  const big = await record('big.bin', 'application/octet-stream', MAX_UPLOAD_BYTES)
  check(
    '6. a file of exactly the 8 MiB gateway limit is filed with its real size',
    typeof big.document_id === 'string' &&
      Number(
        await val(
          `select byte_size from public.documents where document_id = ${lit(String(big.document_id))}::uuid`,
        ),
      ) === MAX_UPLOAD_BYTES,
  )
  const bucket = Number(await val(`select file_size_limit from storage.buckets where id = 'files'`))
  check(
    '6. the storage bucket limit is the policy object limit, and above the gateway limit',
    bucket === MAX_OBJECT_BYTES && MAX_UPLOAD_BYTES < bucket,
    `bucket ${String(bucket)}, object ${String(MAX_OBJECT_BYTES)}, gateway ${String(MAX_UPLOAD_BYTES)}`,
  )
  const text = await record('huge.txt', 'text/plain', 1_000_000)
  const words = `quokkaventure${run} ${'lorem ipsum dolor sit amet '.repeat(37_100)}`
  const idx = json(
    await val(
      `select app.index_file_text(${O}, ${lit(String(text.document_id))}::uuid, ${lit(words)})::text`,
    ),
  )
  check(
    '6. a million characters of text is indexed, bounded at 400,000, and the Docs screen says it is searchable',
    idx.indexed === true &&
      idx.chars === 400_000 &&
      (await docs()).find((d) => d.id === text.document_id)?.indexed === true,
    JSON.stringify(idx),
  )
  check(
    '6. ...and search finds the file by a word inside it',
    Number(
      await val(
        `select count(*)::int from app.studio_search(${O}, ${lit(`quokkaventure${run}`)}, null, 20, '{}'::jsonb) where ref = ${lit(String(text.document_id))}::uuid`,
      ),
    ) === 1,
  )

  // ---- 7. sent twice, and someone else's document ----------------------------------------------------------------------
  const before = await rowsIn(mine.id)
  const path = paths.get('../../x') ?? ''
  const again = await record('../../x', 'text/plain', 5, mine.id, path)
  check(
    '7. a file sent twice (the same stored path) is the same document, not a second row',
    again.already_there === true && (await rowsIn(mine.id)) === before,
  )
  const foreignDoc = String(
    await val(
      `insert into public.documents (office_id, project_id, title, storage_path, mime_type, byte_size, origin, state, added_by)
       values (${lit(other)}::uuid, ${lit(theirs.id)}::uuid, 'Theirs.txt', ${lit(`${theirs.id}/upload/t.txt`)}, 'text/plain', 5, 'yours', 'approved', 'sam')
       returning document_id::text`,
    ),
  )
  const peek = json(
    await val(`select app.index_file_text(${O}, ${lit(foreignDoc)}::uuid, 'overwritten')::text`),
  )
  const nothing = json(
    await val(`select app.index_file_text(${O}, ${lit(crypto.randomUUID())}::uuid, 'x')::text`),
  )
  check(
    "7. indexing another office's document answers exactly like a missing one, and its text is untouched",
    JSON.stringify(peek) === JSON.stringify(nothing) &&
      (await val(
        `select content is null from public.documents where document_id = ${lit(foreignDoc)}::uuid`,
      )) === true,
    JSON.stringify(peek),
  )
  void n
} finally {
  await db.execute('rollback')
  await db.end()
}

const failed = results.filter((ok) => !ok).length
console.log(`\n${String(results.length - failed)}/${String(results.length)} ok`)
process.exitCode = failed === 0 ? 0 : 1
