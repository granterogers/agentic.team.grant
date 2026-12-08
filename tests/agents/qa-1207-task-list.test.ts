import { describe, expect, it } from 'vitest'
import { dueOn, withoutTheDate } from '../../src/agents/due.ts'
import { extractionRequest } from '../../src/agents/extract.ts'
import { stepTaskTitle } from '../../src/agents/perform.ts'
import {
  asksForAnUnownedTodo,
  itemTitle,
  listItems,
  NO_OWNER_NEEDED_LINE,
  taskList,
} from '../../src/agents/task-list.ts'

/**
 * F13, F26, F64, R73, F56 (QA handoff, 7 December 2026): a list of to-dos in one message became one malformed to-do
 * ("these 12 to-dos here: book venue") and the rest were dropped. The sentences below are the ones QA sent.
 */
describe('a list of to-dos in one message is read as one to-do per item', () => {
  it('F13_twelve_items_separated_by_semicolons_are_twelve_to_dos', () => {
    const got = taskList(
      "This is a QA test project: fictional data only, please don't learn anything about me from it. Add these 12 to-dos here: book venue; pay deposit by the 28th; hire 2 baristas; order cups; health permit; signage; menu draft; menu final; POS test; insurance; staff rota; opening-day checklist.",
    )
    // The first colon belongs to "QA test project:", whose clause asks for nothing; the list after the second is the request.
    const direct = got
    expect(direct?.items).toHaveLength(12)
    expect(direct?.items[0]).toBe('book venue')
    expect(direct?.items[11]).toBe('opening-day checklist')
    expect(direct?.said).toBe(12)
    expect(direct?.items.some((x) => /to-dos here/.test(x))).toBe(false)
  })

  it('F26_three_separate_to_dos', () => {
    const got = taskList(
      'Retest on the new build: please add these as three separate to-dos: Order the coffee beans; Book a cleaner; Print the price list.',
    )
    expect(got?.items).toEqual(['Order the coffee beans', 'Book a cleaner', 'Print the price list'])
    expect(got?.said).toBe(3)
  })

  it('F64_the_v0192_retest_sentence', () => {
    const got = taskList(
      'Retest on v0.192: please add these as three separate to-dos: Buy a cash float; Print loyalty cards; Test the card reader.',
    )
    expect(got?.items).toEqual(['Buy a cash float', 'Print loyalty cards', 'Test the card reader'])
  })

  it('F16_each_of_these_with_commas_keeps_the_bracketed_date_with_its_item', () => {
    const got = taskList(
      'That only made one odd to-do. Please add each of these as its own to-do: Book the venue, Pay the deposit (due 28 Dec), Hire 2 baristas, Order cups, Get the health permit, Order signage, Draft the menu, Finalise the menu, Test the POS, Arrange insurance, Write the staff rota, Write the opening-day checklist.',
    )
    expect(got?.items).toHaveLength(12)
    expect(got?.items[1]).toBe('Pay the deposit (due 28 Dec)')
  })

  it('R73_three_tasks_with_commas_and_a_final_and', () => {
    const got = taskList('Add three tasks: book studio, send guest questions and edit trailer.')
    expect(got?.items).toEqual(['book studio', 'send guest questions', 'edit trailer'])
  })

  it('F56_these_notes_after_a_colon_are_the_items', () => {
    const got = taskList(
      'Turn these notes into action items: venue needs deposit, Sam to recruit 2 baristas, signs due 20th.',
    )
    expect(got?.items).toEqual([
      'venue needs deposit',
      'Sam to recruit 2 baristas',
      'signs due 20th',
    ])
  })

  it('reads_items_on_their_own_lines', () => {
    const got = taskList('Add these to-dos:\n- Ring the plumber\n- Book the van\n- Order boxes')
    expect(got?.items).toEqual(['Ring the plumber', 'Book the van', 'Order boxes'])
  })

  it('leaves_a_single_task_and_non_requests_alone', () => {
    expect(taskList('Add a task to ring the plumber')).toBeNull()
    expect(taskList('Add a task: ring the plumber and book the van')).toBeNull()
    expect(taskList("Don't add these to-dos: a; b; c")).toBeNull()
    expect(taskList('I made a list of to-dos: a; b; c')).toBeNull()
    expect(taskList('Note: the venue is booked, the van is not')).toBeNull()
    expect(taskList('What tasks are left: venue, van?')).toBeNull()
  })

  it('each_item_carries_its_own_date', () => {
    const now = new Date('2026-12-08T12:00:00Z')
    const item = 'pay deposit by the 28th'
    const when = dueOn(item, now, 'Europe/London')
    expect(when?.on).toBe('2026-12-28')
    expect(itemTitle(withoutTheDate(item, when))).toBe('Pay deposit')
    expect(dueOn('order cups', now, 'Europe/London')).toBeNull()
  })

  it('splits_lines_then_semicolons_then_commas', () => {
    expect(listItems('a; b, c')).toEqual(['a', 'b, c'])
    expect(listItems('one thing')).toEqual(['one thing'])
  })
})

describe('F56: "this whole project" and "these notes" are not documents to go and find', () => {
  it('F56_the_whole_project_is_the_unsourced_extraction', () => {
    for (const said of [
      'Scan this whole project and create tasks for what I should review.',
      'Go through the entire project and make tasks for anything outstanding',
      'Pull the action items out of everything here',
    ]) {
      expect(extractionRequest(said)?.from ?? null, said).toBeNull()
      expect(extractionRequest(said), said).not.toBeNull()
    }
  })

  it('F56_these_notes_are_the_message_so_the_list_reader_takes_them', () => {
    const said =
      'Turn these notes into action items: venue needs deposit, Sam to recruit 2 baristas, signs due 20th.'
    expect(extractionRequest(said)).toBeNull()
    expect(taskList(said)?.items).toEqual([
      'venue needs deposit',
      'Sam to recruit 2 baristas',
      'signs due 20th',
    ])
    expect(extractionRequest('Turn these notes into tasks.')).toBeNull()
    expect(extractionRequest('Make to-dos from the notes below:\nring the plumber')).toBeNull()
  })

  it('F56_a_named_document_is_still_a_document', () => {
    expect(extractionRequest('Pull the tasks out of the pricing brief')?.from).toBe('pricing brief')
  })
})

describe('F64: a planner step label is never a to-do title', () => {
  const request =
    'Retest on v0.192: please add these as three separate to-dos: Buy a cash float; Print loyalty cards; Test the card reader.'

  it('F64_add_to_do_steps_take_their_item_from_the_list_by_position', () => {
    expect(stepTaskTitle({ id: 's1', why: 'add to-do' }, request)).toBe('Buy a cash float')
    expect(stepTaskTitle({ id: 's2', why: 'add to-do' }, request)).toBe('Print loyalty cards')
    expect(stepTaskTitle({ id: 'step-3', why: 'Add task 3' }, request)).toBe('Test the card reader')
  })

  it('F64_a_step_that_cannot_say_which_item_is_refused_not_filed_as_the_sentence', () => {
    expect(stepTaskTitle({ id: 'draft', why: 'add to-do' }, request)).toBeNull()
    expect(stepTaskTitle({ id: 's9', why: 'create a task' }, request)).toBeNull()
  })

  it('F64_a_label_that_names_the_work_is_kept_and_no_list_falls_back_to_the_request', () => {
    expect(stepTaskTitle({ id: 's1', why: 'Chase the venue for the deposit' }, request)).toBe(
      'Chase the venue for the deposit',
    )
    expect(stepTaskTitle({ id: 's1', why: 'add to-do' }, 'Ring the plumber tomorrow')).toBe(
      'Ring the plumber tomorrow',
    )
  })
})

describe('F48: a to-do is not held back to ask for an owner', () => {
  it('F48_a_plain_create_gets_the_no_owner_line', () => {
    expect(asksForAnUnownedTodo('Add a to-do to book a delivery van for the launch')).toBe(true)
    expect(asksForAnUnownedTodo('Create a task: order the signage')).toBe(true)
    expect(NO_OWNER_NEEDED_LINE).toMatch(/Do not ask who should own it/)
  })

  it('F48_a_message_about_assigning_or_not_about_to_dos_does_not', () => {
    expect(asksForAnUnownedTodo('Add a task to order signage and assign it to Sam')).toBe(false)
    expect(asksForAnUnownedTodo('What is the status of the venue?')).toBe(false)
  })
})
