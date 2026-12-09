/*
  QA handoff of 7 December 2026, F23: a contact whose role was "Barista lead" showed a "Lead" badge (as in a sales lead), while
  "Venue manager" showed none. A word inside a free-text job title was read as a category. A label is shown for a role only
  when the role is that label.
*/
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../web/studio/office.js', () => ({ act: async () => ({}), canWrite: () => true }))

// @ts-expect-error - a browser module with no type declarations
const people = await import('../../web/studio/people.js')
people.hydrate([
  { id: 'l1', name: 'Lead', hue: 'p-rust' },
  { id: 'l2', name: 'Client', hue: 'p-moss' },
  { id: 'l3', name: 'Past client', hue: 'p-slate' },
])
const names = (c: Record<string, unknown>) =>
  people.labelsFor(c).map((l: { name: string }) => l.name)

describe('QA F23: a job title is never turned into a tag', () => {
  it('"Barista lead" and "Venue manager" carry no derived label', () => {
    expect(names({ role: 'Barista lead' })).toEqual([])
    expect(names({ role: 'Venue manager' })).toEqual([])
    expect(names({ role: 'Lead client designer' })).toEqual([])
  })
  it('CONTROL: a role that IS a label still shows it, in any case and plural', () => {
    expect(names({ role: 'Lead' })).toEqual(['Lead'])
    expect(names({ role: 'clients' })).toEqual(['Client'])
    expect(names({ role: 'Past  client' })).toEqual(['Past client'])
    expect(names({ kind: 'client', role: 'Owner' })).toEqual(['Client'])
  })
  it('labels a person chose win, and a person edited down to none stays at none', () => {
    expect(names({ role: 'Lead', labels: ['l2'] })).toEqual(['Client'])
    expect(names({ role: 'Lead', labels: [], labelsSet: true })).toEqual([])
  })
})
