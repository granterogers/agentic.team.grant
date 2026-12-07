import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ADAPTER_SHAPE, harnessDocSql, offShapeSql } from '../../scripts/leak-witness.js'

/*
  Containment: the guard and an independent witness (R37).

  #375 item 5: this used to match the text of migration 0598 with a regex. The
  rule 0598 adds (work started by harness work is harness) is BEHAVIOUR, and it
  is proved where SQL can run: `scripts/isolated/containment.ts`, in the critical
  gate, enqueues a real child of harness work and asserts `app.claim_delivery`
  suppresses it ("SYNTHETIC a child of harness work is refused"), with genuine
  traffic as the control. A regex on an immutable migration proved nothing that
  proof does not.

  What is left here is what a unit test can actually decide: the witness's shape
  and the fact that the production check and the replica proof run the SAME SQL.
*/
describe('containment: the guard and an independent witness (R37)', () => {
  it('the adapter shape admits real keys and refuses the escaped ones', () => {
    const re = new RegExp(ADAPTER_SHAPE)
    for (const k of [
      'telegram:message:8967954396:1386648496:512',
      'slack:message:C0C2DAPDN02:1790000000.1234',
      'voice:turn:s9czo3u0fw2.mufvdj1',
    ])
      expect(re.test(k)).toBe(true)
    for (const k of [
      'voice:turn:scenario-a-x.1',
      'voice:turn:deploy1790157906882.1',
      'telegram:message:escapes-x-real',
    ])
      expect(re.test(k)).toBe(false)
  })

  it('the off-shape witness tests keys against exactly that shape', () => {
    expect(offShapeSql).toContain(`dedupe_key !~ '${ADAPTER_SHAPE}'`)
    // The shape holds no quote, so embedding it in SQL cannot end the literal early.
    expect(ADAPTER_SHAPE).not.toContain("'")
  })

  it('the harness-document witness names the harness prefixes and only sent deliveries', () => {
    expect(harnessDocSql).toMatch(/\^\(verify\|fixture\|probe\|gate\)/)
    expect(harnessDocSql).toMatch(/d\.sent_at is not null/)
  })

  /*
    STRUCTURAL, deliberately. `check:leaks` contacts production and cannot run
    here; the replica proof imports the same two statements and runs them. The
    property worth pinning is that neither keeps a private copy that could
    drift from the other, and that is a fact about imports.
  */
  it('check:leaks and the replica proof both import the shared witness, neither copies it', () => {
    for (const file of ['scripts/check-leaks.ts', 'scripts/isolated/containment.ts']) {
      const src = readFileSync(file, 'utf8')
      expect(src, file).toMatch(/from '\.\.?\/(\.\.\/)?leak-witness\.ts'/)
      expect(src, file).not.toMatch(/const ADAPTER_SHAPE = String\.raw/)
      expect(src, file).not.toMatch(/dedupe_key !~ '/)
    }
  })
})
