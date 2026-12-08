/**
 * QA F42 (7 December 2026): "It is in the project's documents as well, so you can open it from the dashboard", about a
 * PDF that Docs & Files did not show. A made document is saved as a draft and drafts stay out of Docs & Files until they
 * are approved (#28), so the delivery says that, and where to approve it.
 */
import { describe, expect, it } from 'vitest'
import { whereItIs } from '../../src/handlers/artifact.ts'

describe('QA F42: the delivery says where the made document is', () => {
  it('in a project: a draft, not yet in Docs & Files, approved on the Team page at its address', () => {
    const s = whereItIs('qa-bakery-wholesale-bid')
    expect(s).toMatch(/saved in this project as a draft/)
    expect(s).toMatch(/not in Docs & Files yet/)
    expect(s).toContain('https://ai-team-hq.vercel.app/p/qa-bakery-wholesale-bid/team')
    expect(s).not.toMatch(/It is in the project.s documents/)
  })

  it('CONTROL: without a project it never names a project page', () => {
    const s = whereItIs('')
    expect(s).not.toContain('/p/')
    expect(s).toMatch(/draft/)
  })
})
