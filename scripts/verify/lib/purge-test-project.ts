/**
 * Remove a suite's TEST-office projects for good, through the product's own purge (#513).
 *
 * Since migration 1105 a project's creation is itself a row in the append-only public.events, and that row refers to the
 * project, so a plain `delete from public.projects` is refused for any project that is not marked as a fixture. The
 * product's purge (app.hq_project_purge, 1111, ADR-0077) is the one path that removes a project and everything held for it,
 * events included, and writes one purge record.
 *
 * Scoped in the SQL itself: only projects in the TEST office are looked up, whatever `where` says, so a suite that names
 * the wrong project removes nothing of anyone's. The rows are read first and purged one at a time by value: the purge
 * switches the projects table's triggers off, which Postgres refuses inside a statement that is still reading that table.
 *
 *   await purgeTestProjects(db, `p.project_id = ${lit(id)}::uuid`)
 *
 * Returns what the purge said for each project; a refusal comes back as `{ error }` rather than throwing, as it does for
 * the person pressing the button.
 */
type Db = { execute(sql: string): Promise<{ readonly rows: readonly unknown[] }> }

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`

export async function purgeTestProjects(db: Db, where: string): Promise<Record<string, unknown>[]> {
  const found = (
    await db.execute(`select p.office_id::text as o, p.slug, p.name
                        from public.projects p
                       where p.office_id = app.test_office() and (${where})`)
  ).rows as { o: string; slug: string; name: string }[]
  const said: Record<string, unknown>[] = []
  for (const p of found) {
    const r = (
      await db.execute(
        `select app.hq_project_purge(${lit(p.o)}::uuid, ${lit(p.slug)}, ${lit(p.name)}) as r`,
      )
    ).rows[0] as { r?: Record<string, unknown> } | undefined
    said.push(r?.r ?? {})
  }
  return said
}
