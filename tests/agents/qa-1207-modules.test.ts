import { describe, expect, it } from 'vitest'
import {
  correctedModuleDenials,
  projectWorkSpine,
  unreadProjectClaims,
  type WorkBrief,
} from '../../src/agents/project-work.ts'

/*
  QA handoff of 7 December 2026: the team could not see three modules the person sees on the project page.
  F66: "I have no record of a detailed recording schedule" over two Schedule events.
  F33: "no email on record" for a contact whose card holds one.
  F52: "their status isn't stored in the data I can see" while the Card Table showed the column.
*/
const brief = (over: Partial<WorkBrief> = {}): WorkBrief => ({
  project_id: 'p1',
  name: 'Podcast Season 2',
  today: '2026-12-08',
  counts: { open: 2, done: 0, overdue: 0, blocked: 0, total: 2 },
  shown: 2,
  here: true,
  tasks: [
    {
      title: 'Edit episode 3',
      state: 'doing',
      due_on: null,
      starts_on: null,
      late: false,
      who: null,
      milestone: false,
      under: null,
      labels: null,
      blocked_on: null,
      note: null,
    },
    {
      title: 'Book guest for episode 5',
      state: 'todo',
      due_on: null,
      starts_on: null,
      late: false,
      who: null,
      milestone: false,
      under: null,
      labels: null,
      blocked_on: null,
      note: null,
    },
  ],
  context: {
    documents: { total: 1, titles: ['Guest list.md'] },
    team: [{ name: 'Claire', role: 'Chief of Staff' }],
    events: {
      total: 2,
      items: [
        {
          title: 'Record ep 4 with guest',
          day: '2026-12-15',
          time: '14:00',
          all_day: false,
          location: null,
        },
        {
          title: 'Record ep 5',
          day: '2026-12-17',
          time: '10:00',
          all_day: false,
          location: 'Studio B',
        },
      ],
    },
    contacts: {
      total: 2,
      items: [
        {
          name: 'Dana Fields',
          role: 'Producer',
          org: null,
          email: 'dana@example.com',
          phone: null,
        },
        { name: 'Priya Shah', role: null, org: 'Signs Ltd', email: null, phone: '01632 960001' },
      ],
    },
  },
  ...over,
})

describe('F66 F33 F52 the brief holds the modules the page shows', () => {
  const s = projectWorkSpine([brief()])
  it('F66_the_schedule_is_in_the_brief_with_days_in_words', () => {
    expect(s).toContain('The Schedule of "Podcast Season 2"')
    expect(s).toContain('- Tue 15 Dec 14:00: Record ep 4 with guest')
    expect(s).toContain('- Thu 17 Dec 10:00: Record ep 5 (Studio B)')
  })
  it('F33_contacts_carry_email_and_phone_as_stored', () => {
    expect(s).toContain('- Dana Fields (Producer): email dana@example.com; phone none stored')
    expect(s).toContain('- Priya Shah (Signs Ltd): email none stored; phone 01632 960001')
  })
  it('F52_every_task_state_is_named_as_the_card_table_column', () => {
    expect(s).toContain('- Edit episode 3 (in progress)')
    expect(s).toContain('- Book guest for episode 5 (not started)')
    expect(s).toContain('its column on the Card Table')
  })
  it('an older read without the modules says nothing about them, rather than that they are empty', () => {
    const old = projectWorkSpine([
      brief({ context: { documents: { total: 0, titles: [] }, team: [] } }),
    ])
    expect(old).not.toContain('Schedule')
    expect(old).not.toContain('contacts')
  })
  it('an empty schedule and no contacts are said as such', () => {
    const empty = projectWorkSpine([
      brief({
        context: {
          documents: { total: 0, titles: [] },
          team: [],
          events: { total: 0, items: [] },
          contacts: { total: 0, items: [] },
        },
      }),
    ])
    expect(empty).toContain('holds no events from yesterday onwards')
    expect(empty).toContain('holds no contacts')
  })
})

describe('F33 F66 a module said to be empty that is not is corrected from the store', () => {
  it('F33_no_email_on_record_for_a_contact_with_one', () => {
    const out = correctedModuleDenials(
      'Next, get Dana Fields’s email. We have the name but no email on record. Then book the slot.',
      [brief()],
    )
    expect(out).toContain("Dana Fields's email is on their contact card: dana@example.com.")
    expect(out).not.toMatch(/no email on record/)
    expect(out).toContain('Then book the slot.')
  })
  it('F33_an_empty_field_is_left_alone', () => {
    expect(correctedModuleDenials('Dana has no phone number on record.', [brief()])).toBeNull()
    expect(correctedModuleDenials('Priya has no email on file.', [brief()])).toBeNull()
  })
  it('F66_no_record_of_a_schedule_over_events', () => {
    const out = correctedModuleDenials(
      'I have no record of a detailed recording schedule for Season 2. Here is an outreach plan.',
      [brief()],
    )
    expect(out).toContain('The Schedule of Podcast Season 2 holds 2 events from yesterday on')
    expect(out).toContain('Tue 15 Dec 14:00: Record ep 4 with guest')
    expect(out).toContain('Here is an outreach plan.')
  })
  it('F66_an_empty_schedule_is_left_alone_and_so_is_an_honest_reply', () => {
    const none = brief({
      context: {
        documents: { total: 0, titles: [] },
        team: [],
        events: { total: 0, items: [] },
      },
    })
    expect(correctedModuleDenials('Nothing is on the schedule.', [none])).toBeNull()
    expect(correctedModuleDenials('Recording is on Tuesday at 14:00.', [brief()])).toBeNull()
  })
})

describe('F51 a project this turn did not read is never said to have nothing', () => {
  const office = [
    'Podcast Season 2',
    'QA – Home Office Move',
    'QA – Legacy Coaching Programme',
    'QA – Bakery Wholesale Bid',
  ]
  it('F51_the_qa_briefing_lines_are_replaced', () => {
    const qa =
      'Monday briefing.\nPodcast Season 2 – 2 open tasks.\nHome Office Move – no open tasks or updates recorded.\nBakery Wholesale Bid – no open tasks.'
    const out = String(unreadProjectClaims(qa, [brief()], office))
    expect(out).toContain('Podcast Season 2 – 2 open tasks.')
    expect(out).toContain(
      'QA – Home Office Move: I have not read its tasks from here, so I am not saying it has none.',
    )
    expect(out).toContain('QA – Bakery Wholesale Bid: I have not read its tasks from here')
    expect(out).not.toMatch(/no open tasks/)
  })
  it('F51_a_read_project_and_a_project_mentioned_without_a_claim_are_left_alone', () => {
    expect(
      unreadProjectClaims('Podcast Season 2 has no open tasks today.', [brief()], office),
    ).toBeNull()
    expect(
      unreadProjectClaims('The Bakery Wholesale Bid is due on Friday.', [brief()], office),
    ).toBeNull()
  })
  it('F51_the_brief_says_only_the_listed_projects_were_read', () => {
    expect(projectWorkSpine([brief()])).toContain('Only the project above was read on this turn')
  })
})
