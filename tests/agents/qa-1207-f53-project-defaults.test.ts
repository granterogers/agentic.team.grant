import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  moduleFor,
  personAddedReply,
  personToAdd,
  withProjectDefaults,
} from '../../src/agents/project-defaults.ts'

/*
  QA 7 December 2026, F53 (inside a project the team offered Notion, Google and a CRM, and a board that does not exist)
  and the second half of F41 (a project chat asked which project a draft belonged to).
*/
const P = 'Riverside Pop-up Café'

describe('F53: the project’s own modules are the default', () => {
  it('the QA contact reply: the Notion / Google Sheet / CRM question becomes the project’s Contacts', () => {
    const out = withProjectDefaults(
      'Sure. Where should Priya’s contact information be stored? (e.g., the Riverside Pop‑up Café Notion contacts page, a shared Google Sheet, an internal CRM…)',
      'Add Priya Shah, the signage contact for the launch',
      P,
    )
    expect(out).toMatch(/goes in the project’s Contacts/)
    expect(out).not.toMatch(/Notion|Google|CRM/)
    expect(out?.startsWith('Sure.')).toBe(true)
  })

  it('the QA checklist reply becomes the project’s To-dos', () => {
    const out = withProjectDefaults(
      'Tell me where you want the checklist (e.g., a Notion page, Google Doc…).',
      'Add a checklist for move day.',
      P,
    )
    expect(out).toMatch(/goes in the project’s To-dos \(a checklist is a list of to-dos\)/)
    expect(out).not.toMatch(/Notion|Google/)
  })

  it('the QA card reply: a board that does not exist becomes the project’s Card Table', () => {
    const out = withProjectDefaults(
      "Happy to. Which board (e.g., the 'Bid Tasks' board)?",
      'Make a card for each supplier',
      P,
    )
    expect(out).toMatch(/on the project’s Card Table, one card each/)
    expect(out).not.toMatch(/Bid Tasks/)
  })

  it('the request decides the module', () => {
    expect(moduleFor('Add Priya Shah, the signage contact')).toBe('Contacts')
    expect(moduleFor('Add a checklist for move day.')).toBe('To-dos')
    expect(moduleFor('Make a card for each supplier')).toBe('Card Table')
  })

  it('NEGATIVE CONTROL: when the person names an outside tool, the question is theirs and stays', () => {
    const reply = 'Which Notion page should I put it on?'
    expect(withProjectDefaults(reply, 'Put the checklist in Notion', P)).toBeNull()
  })

  it('NEGATIVE CONTROL: outside a project nothing is changed, and a reply with no such question is left alone', () => {
    expect(
      withProjectDefaults('Which board (e.g., Bid Tasks)?', 'Make a card for each supplier', null),
    ).toBeNull()
    expect(
      withProjectDefaults('Done. Three to-dos are on the list.', 'Add a checklist', P),
    ).toBeNull()
  })
})

describe('F41: a project chat never asks which project', () => {
  it('the QA reply', () => {
    const out = withProjectDefaults(
      'Got it, draft only. Which project should this draft be attached to?',
      'No, draft only arzs. Don’t send anything.',
      P,
    )
    expect(out).toBe(`Got it, draft only. This chat is in “${P}”, so it belongs there.`)
  })

  it('NEGATIVE CONTROL: a question about a NEW project is not this', () => {
    expect(
      withProjectDefaults(
        'What should the new project be called?',
        'start a project for the bakery',
        P,
      ),
    ).toBeNull()
  })
})

describe('F53: "Add <Name>, the <role> contact" is added in code', () => {
  it('reads the QA sentence', () => {
    expect(personToAdd('Add Priya Shah, the signage contact for the launch')).toEqual({
      name: 'Priya Shah',
      role: 'signage for the launch',
    })
    expect(personToAdd('Add Dana Lee as a contact')).toEqual({ name: 'Dana Lee', role: null })
    expect(personAddedReply({ name: 'Priya Shah', role: 'signage' }, P)).toBe(
      `Added Priya Shah (signage) to the Contacts of “${P}”. Open the project’s Contacts to add an email or phone.`,
    )
  })

  it.each([
    'Add Book Club to the calendar',
    'Add a checklist for move day',
    'add priya shah',
    'Add Order Cups',
  ])('NEGATIVE CONTROL: not a person: %s', (said) => {
    expect(personToAdd(said)).toBeNull()
  })

  it('the handler adds the person before the stop reader and guards the reply in a project', () => {
    const code = readFileSync(new URL('../../src/handlers/instruction.ts', import.meta.url), 'utf8')
    expect(code.indexOf('personToAdd(turn.kept)')).toBeLessThan(code.indexOf('const calledOff ='))
    expect(code).toContain('withProjectDefaults(said, instruction, teamHere?.name ?? null)')
  })
})
