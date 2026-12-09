/*
  Realistic mock data — Grant's actual projects, documents and tasks.

  §14A permits a mocked backend for M0 and requires REALISTIC data, which is
  not the same as placeholder data: a layout that only looks composed with three
  short titles is a layout that has not been tested. These are the real titles
  at their real lengths, including the awkward ones.
*/

import { note } from './net.js'
import * as people from './people.js'
import * as sessionEpoch from './session.js'


/*
  The real portraits.

  #24 idea 4. `scripts/staff/generate-cartoon-avatars.ts` drew these months ago
  and put them in the `avatars` bucket, where nothing has looked at them since.
  Eight faces in the rail does more for Grant's *"as close to feeling like a
  human team as possible"* than any amount of surface polish, and the work was
  already done.
*/
/*
  A prototype date, relative to now.

  Hard-coded dates go stale, and a prototype whose "overdue" work is overdue
  because the file is a year old is a prototype that misrepresents the product
  every time somebody opens a capture. Offsets in days from today instead.
*/
const inDays = (n) => {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

import { AVATARS as FACES } from './backend.js'

/*
  Eight people, eight hues (#40 idea 4).

  Grant asked for the product to cohere, and one of the ten ways is to give each
  agent a visual identity used everywhere — the portrait in the rail, the tint
  on a job they own, their bubble in chat, the border of anything they made. Then
  provenance is something you recognise before you read it.

  That needs eight DISTINCT hues, and the palette has six. Emma and Ruby were
  both `p-rust`; Tom and Grace were both `p-slate`. Two people sharing a colour
  is worse than nobody having one, because it teaches you the colour means
  nothing.

  So each carries a `tone` — an OKLCH hue angle, spaced around the wheel with
  gaps where perception is compressed (the greens are further apart in degrees
  than the blues, because they are closer to the eye). The palette classes stay
  for projects; this is a separate axis, for people.

  The angles are chosen against the role, not at random: Claire's green is the
  one the office reads as "in hand"; Grace, who is quality and risk, sits next
  to the warning amber without being it.
*/
const FALLBACK_CREW = [
  { slug: 'claire', face: `${FACES}/chief-of-staff.jpg`, name: 'Claire', role: 'Chief of Staff',
    hue: 'p-moss', tone: 152, state: 'busy', doing: 'On a call with you' },
  { slug: 'emma', face: `${FACES}/research-director.jpg`, name: 'Emma', role: 'Research',
    hue: 'p-rust', tone: 28, state: 'busy', doing: 'Comparing Monday and Grok' },
  { slug: 'oliver', face: `${FACES}/communications-director.jpg`, name: 'Oliver', role: 'Communications',
    hue: 'p-iris', tone: 292, state: 'idle' },
  { slug: 'tom', face: `${FACES}/strategy-director.jpg`, name: 'Tom', role: 'Strategy',
    hue: 'p-slate', tone: 248, state: 'idle' },
  { slug: 'daniel', face: `${FACES}/finance-director.jpg`, name: 'Daniel', role: 'Finance & Data',
    hue: 'p-plum', tone: 338, state: 'idle' },
  { slug: 'marcus', face: `${FACES}/operations-director.jpg`, name: 'Marcus', role: 'Operations',
    hue: 'p-amber', tone: 78, state: 'idle' },
  { slug: 'ruby', face: `${FACES}/growth-director.jpg`, name: 'Ruby', role: 'Growth',
    hue: 'p-rust', tone: 4, state: 'idle' },
  { slug: 'grace', face: `${FACES}/quality-director.jpg`, name: 'Grace', role: 'Quality & Risk',
    hue: 'p-slate', tone: 196, state: 'idle' },
]

/*
  An instant this many minutes and seconds ago, as an ISO string.

  The seconds are given explicitly rather than left to the clock so that two
  events never share one, which is the whole point of showing them.

  DECLARED ABOVE ITS FIRST USE, and the first attempt was not: a `const` is in
  its temporal dead zone until the line that declares it runs, so putting this
  helper below the array that calls it threw "Cannot access AGO before
  initialization" and the whole page drew nothing. CLAUDE.md records the same
  trap twice, both times in app.js.
*/
const AGO = (minutes, seconds = 0) =>
  new Date(Date.now() - minutes * 60_000 - seconds * 1000).toISOString()

const FALLBACK_PROJECTS = [
  {
    slug: 'legacy-coaching-course',
    name: 'Legacy Coaching Course',
    purpose: 'Six modules built from the interview corpus.',
    hue: 'p-moss',
    connectors: ['Notion', 'NotebookLM'],
    done: 9, total: 24, docs: 12,
    next: 'Interviews by 16 Sep',
    /*
      Something waiting, in the prototype too (#151).

      §14A requires realistic data, and "realistic" for this bar means it is
      sometimes there — a state that only ever appears against the live office
      is a state no capture run has ever looked at.
    */
    waiting: [
      {
        id: 'w1',
        what: 'Generate the audio overview for the Legacy course notebook',
        why: 'It costs about 10 of the notebook\u2019s allowance, and about 40 of 40 are left in this five-hour window.',
        who: 'Claire',
        when: '2 days ago',
        at: null,
        overdue: false,
        blocks: false,
        /*
          THE COST AND THE DEADLINE, because §18's record shows both and a
          capture of a record with two of its five facts missing is a capture
          of a screen nobody ships. The live payload carries
          `consequences_of_delay` and `real_deadline` on every blocker --
          `blockers_consequences_substantive` makes the first mandatory -- so
          leaving them out here would make the prototype the ONLY place the
          empty case exists.
        */
        cost: 'The window resets at midnight and the allowance goes with it.',
        due: null,
        options: ['Go ahead', 'Not now'],
      },
    ],
    modules: [
      { id: 'm1', n: 1, name: 'Legacy Opening Assessment', state: 'done', docs: 2, tasks: 4 },
      { id: 'm2', n: 2, name: 'Ideal Client Avatar', state: 'doing', docs: 3, tasks: 4 },
      { id: 'm3', n: 3, name: 'Client Vision & Journey', state: 'todo', docs: 2, tasks: 4 },
      { id: 'm4', n: 4, name: 'Coaching Interview Execution', state: 'todo', docs: 2, tasks: 4 },
      { id: 'm5', n: 5, name: 'Three-Layer Wellness Impact', state: 'todo', docs: 2, tasks: 4 },
      { id: 'm6', n: 6, name: 'Legacy Interview Roadmap', state: 'todo', docs: 1, tasks: 4 },
    ],
    documents: [
      { title: 'WS01 — Legacy Opening Assessment', kind: 'pdf', origin: 'Yours', size: '34,606 words', file: '/samples/ws01.pdf', lines: [78, 100, 94, 97, 62, 88, 91, 74] },
      { title: 'Client Avatar Document', kind: 'doc', origin: 'Yours', size: '27,841 words', lines: [66, 100, 90, 96, 71, 93] },
      { title: 'WS02 — Creating Client Vision', kind: 'pdf', origin: 'Yours', size: '21,370 words', file: '/samples/journey.pdf', lines: [84, 98, 86, 92, 58, 79] },
      { title: 'Coaching Interview Questions', kind: 'pdf', origin: 'Yours', size: '11,616 words', lines: [70, 96, 88, 60] },
      { title: 'Journey VS Destination', kind: 'pdf', origin: 'Yours', size: '8,683 words', file: '/samples/journey.pdf', lines: [82, 94, 90, 68, 86] },
      { title: 'Course one-pager', kind: 'made', origin: 'Oliver · 2 days ago', size: 'A4', file: '/samples/one-pager.pdf', lines: [70, 100, 88] },
      { id: 'proto-drive-1', title: 'Customer research report', kind: 'doc', origin: 'Google Drive', connector: 'drive', external_ref: 'proto-drive-ref-1', size: '12,480 words', modified_at: '2026-10-02T09:12:00Z', lines: [78, 96, 90, 70] },
      { id: 'proto-drive-2', title: 'Interview schedule', kind: 'doc', origin: 'Google Drive', connector: 'drive', external_ref: 'proto-drive-ref-2', size: '3 KB', modified_at: '2026-09-29T15:40:00Z', lines: [70, 88, 60] },
      { id: 'proto-nb-1', title: 'Interview corpus notes', kind: 'doc', origin: 'NotebookLM', connector: 'notebooklm', size: '8,200 words', lines: [80, 92, 64] },
      { title: 'Legacy Questionnaire', kind: 'pdf', origin: 'Yours', size: '3,370 words', lines: [74, 92, 84] },
      /*
        A REAL FILE ON THE AUDIO ROW. Grant, 22 September: "audio files not
        being clickable/useful... audio should have usable playback". The
        prototype's audio document had no file at all, so there was nothing to
        play and nothing to draw - and the same absence is what made it
        unclickable. The sample is three seconds long and is here for the same
        reason the sample PDFs are: a file type nobody can see the handling of
        is a file type nobody is checking.
      */
      { title: 'Whats App Audio From Ben', kind: 'audio', origin: 'Yours', size: '4 min · transcribed', file: '/samples/voice-note.wav' },
      /*
        THE FOUR WORDS THE OFFICE ACTUALLY EMITS. `app.studio_documents` maps
        every document onto `audio`, `made`, `pdf` or `doc` - so a photograph,
        a spreadsheet and a zip all arrive as `doc`, and these three say `doc`
        on purpose. Before the face was derived from the file itself, all three
        were drawn as pages of written text: a picture of a document that does
        not exist, over a photograph, a table of numbers and an archive.

        Real files, of real types, because a file type nobody can see the
        handling of is a file type nobody is checking.
      */
      { title: 'The venue, from the balcony', kind: 'doc', origin: 'Yours', size: '16 KB', file: '/samples/venue.png' },
      { title: 'Course budget', kind: 'doc', origin: 'Yours', size: '4 KB', file: '/samples/budget.csv' },
      { title: 'Course artwork', kind: 'doc', origin: 'Yours', size: '2.1 MB', file: '/samples/assets.zip' },
      /*
        A RECORDING THE OFFICE FILED AS A PLAIN DOCUMENT. `studio_documents`
        only says `audio` when the media type is already known to be audio, and
        an upload that arrives without one is a `doc` - so this is the ordinary
        case, not an odd one. It used to reach a details page with no player on
        it, because two of the three places that ask "is this a recording?"
        asked the kind and only the third read the file.
      */
      { title: 'Ben, second message', kind: 'doc', origin: 'Yours', size: '1 min', file: '/samples/voice-note.wav' },
    ],
    /*
      The fields `app.studio_tasks` actually returns (0222, 0530): `state_raw`,
      `due_on`, `parent` and `milestone` alongside the display fields. Invented
      like everything else in this file, and shaped like the real reader,
      because a prototype missing the fields a tool is made of cannot be used
      to judge that tool. `parent` names a module id, which is how
      PROJECT -> LIST -> TASK is derived rather than stored twice.
    */
    tasks: [
      { title: 'Conduct first five interviews', due: 'Due 16 September', due_on: inDays(-5),
        who: 'claire', state: 'due', state_raw: 'doing', parent: 'm4' },
      { title: 'Prepare interview questions', who: 'emma', state_raw: 'todo', due_on: inDays(2), parent: 'm4' },
      { title: 'Book the remaining interview slots', who: 'claire', state_raw: 'todo', parent: 'm4' },
      { title: 'List 20 real and prospective clients', who: 'emma', state_raw: 'todo', due_on: inDays(9), parent: 'm3' },
      { title: 'Map the journey for the three named clients', who: 'oliver', state_raw: 'todo', parent: 'm3' },
      { title: 'Map client answers to the three layers', who: 'oliver', blocked: 'Waiting on the first five interviews', state_raw: 'blocked',
        parent: 'm5' },
      { title: 'Draft the avatar document', who: 'emma',
        state: 'doing', state_raw: 'doing', due_on: inDays(0), parent: 'm2' },
      { title: 'Agree the avatar with Grant', who: 'claire',
        state_raw: 'todo', parent: 'm2' },
      { title: 'Complete the Success Identity Quiz', state: 'done', state_raw: 'done',
        parent: 'm1' },
      { title: 'Review the Zoom Call interview notes', state: 'done', state_raw: 'done',
        who: 'emma', parent: 'm1' },
    ],
    /*
      What has been said on this project. The real surface reads
      `conversation_history`, which is project-scoped; this stands in for it so
      the chat grammar can be judged before a token exists.
    */
    chat: [
      { who: 'grant', text: 'Can we get the first five interviews booked this week?', when: 'Fri 09:12' },
      { who: 'claire', text: 'Three are booked. Ben has not come back on a time yet, so I have put a nudge on Monday.', when: 'Fri 09:40' },
      { who: 'emma', text: 'The avatar draft is with you - I have left the two segments I was unsure about marked.', when: 'Yesterday 16:05' },
    ],
    /*
      Contacts.

      Grant: *"I want a contacts list per project, all the relevant metadata to
      fill in."* For a coaching business these are not a CRM bolt-on — they are
      the work. WS02's open task is literally "list 20 real and prospective
      clients", and Ben already exists in this project as the person who sent
      the WhatsApp audio.

      The fields are chosen so the two questions he will actually ask have
      answers: *who is this and how do I reach them*, and *what happens next*.
      Everything else is optional and stays out of the way when empty.
    */
    contacts: [
      {
        name: 'Ben Hartley', role: 'Referrer', org: 'Hartley & Co',
        stage: 'active', hue: 'p-rust',
        email: 'ben@hartleyco.example', phone: '+44 7700 900118',
        where: 'Manchester', last: '3 days ago',
        next: 'Send the course outline', nextDue: 'This week',
        docs: ['Whats App Audio From Ben', 'WhatsApp from Ben'],
        note: 'Sent the voice note that reframed the vision module. Wants a look before it goes out.',
      },
      {
        name: 'Priya Raman', role: 'Prospective client', org: 'Independent',
        stage: 'prospect', hue: 'p-iris',
        email: 'priya.raman@example.com', phone: '',
        where: 'London', last: '2 weeks ago',
        next: 'Book the opening assessment', nextDue: 'Before 16 Sep',
        docs: ['WS01 - Legacy Opening Assessment - Getting to know you.pdf'],
        note: 'Came through the Journey vs Destination piece. Has not filled in the questionnaire.',
      },
      {
        name: 'Marcus Oyelaran', role: 'Client', org: 'Northgate Studios',
        stage: 'active', hue: 'p-moss',
        email: 'm.oyelaran@northgate.example', phone: '+44 7700 900243',
        where: 'Leeds', last: 'Yesterday',
        next: 'Interview two of five', nextDue: '16 September',
        docs: ['Zoom Call (Interview Sync)', 'Coaching Interview Questions.pdf'],
        note: 'First of the five interviews. Answers are the basis of the avatar document.',
      },
      {
        name: 'Dana Whitlock', role: 'Past client', org: 'Whitlock Wellness',
        stage: 'dormant', hue: 'p-slate',
        email: 'dana@whitlockwellness.example', phone: '',
        where: 'Bristol', last: '4 months ago',
        next: '', nextDue: '',
        docs: [],
        note: 'Completed the 2025 cohort. Worth asking for a testimonial.',
      },
    ],
    /*
      What this project points at.

      Two kinds. A CONNECTOR is authenticated and syncs, so it has health and a
      last-read time and can fail. A REFERENCE is a pointer — it can be right or
      stale, never broken. The specification lists websites, APIs and external
      applications alongside NotebookLM and Drive, and none of those are
      connectors.
    */
    sources: [
      /*
        A watched Drive folder (#62).

        Grant: *"anytime I drop a document in there, chief of staff is like, oh,
        we see that a file has been dropped. What would you like me to do with
        that?"* So a Drive source says when it was last looked at, not merely
        that it is connected — the useful fact about a watcher is whether it is
        awake.
      */
      { kind: 'connector', name: 'Google Drive', what: 'Course material — watched for new files',
        /*
          The SHAPE `app.studio_sources` returns, which is `FMDD Mon` — "6 Sep",
          never "6 minutes ago" (#77).

          The prototype had a relative phrase and the live payload has a date,
          and only the prototype is what a capture sees. The project map's state
          line is 150px of a 208px card, so the invented phrasing cut three
          source cards short — 34px, 20px and 13px of text lost — and every one
          of those findings was about data Grant never receives. CLAUDE.md
          records both halves of that: *"a measurement of the harness is not a
          measurement of the product"*, and the prototype holding a second
          vocabulary in the one place no suite is pointed at.
        */
        health: 'ok', last: '6 Sep', gave: 3 },
      { kind: 'connector', name: 'Notion', what: 'Six module pages, written by the office',
        health: 'ok', last: '11 Sep', gave: 6 },
      { kind: 'connector', name: 'NotebookLM', what: 'The interview corpus',
        health: 'ok', last: '13 Sep', gave: 12 },
      /*
        References, in the shape `app.studio_sources` returns since #35
        (migration 0306): a `via` naming what kind of thing it is, a real URL,
        and NO health, last-read or contribution count.

        Those three are null on purpose rather than missing. A reference is a
        pointer — it never fails, nothing syncs it, and nothing has read it —
        so a card that showed "Read never" beside a bookmark would be inventing
        a state it does not have.
      */
      { kind: 'reference', id: 'm-r1', ref: 'website', via: 'A website',
        name: 'innergy.com/journey-vs-destination',
        url: 'https://innergy.com/journey-vs-destination',
        what: 'The piece Priya came through', health: null, last: null, gave: null },
      { kind: 'reference', id: 'm-r2', ref: 'application', via: 'An application',
        name: 'zoom.us/recording', url: 'https://zoom.us/recording',
        what: 'Interview recordings, not yet pulled in',
        health: null, last: null, gave: null },
    ],

    /*
      What the team was asked, and what came back.

      Grant: *"a dedciate dashboard per project as its own tab where the teams
      inputs and outputs can esaily be seen and coordinated"*. A request and the
      artifact it produced are one record, not two systems that happen to
      mention each other. `context` is the item the request was started from —
      the same shape that "talk to the team about this" attaches to a message.
    */
    requests: [
      /*
        WORK IN FLIGHT, in the prototype too (§20.2).

        Same argument as the waiting item above it (#151): a state that only
        appears against the live office is a state no capture run has ever
        looked at, and Running work is drawn only while something is actually
        running -- which on a healthy queue is almost never. `state: 'working'`
        is the word `app.studio_requests` folds every non-terminal job into,
        so the prototype speaks the payload's own vocabulary rather than a
        neighbouring one.
      */
      {
        id: 'r0', ask: 'Draft the module three workbook', kind: 'artifact.report',
        from: 'Grant · chat', who: 'oliver', asked: 'today',
        askedAt: new Date(Date.now() - 22 * 60 * 1000).toISOString(),
        context: { kind: 'project', title: 'Legacy Coaching Course' },
        state: 'working',
      },
      {
        id: 'r1', ask: 'Turn the six modules into a one-page course outline I can send out',
        from: 'Grant · chat', who: 'oliver', asked: '2 days ago',
        context: { kind: 'project', title: 'Legacy Coaching Course' },
        state: 'review', delivered: '2 days ago',
        /*
          `id` is the OUTPUT's, since #28. The row's own `id` is the JOB's, and
          IMPORT TO PROJECT acts on one output — a job can produce several and
          the card is showing one of them. Without an id here the mock renders
          the old single-press button and the sheet cannot be captured at all.
        */
        output: { id: 'o1', imported: false, title: 'Course one-pager', kind: 'made', size: 'A4', file: '/samples/one-pager.pdf', lines: [70, 100, 88] },
        derived: ['WS01 — Legacy Opening Assessment', 'Journey VS Destination'],
      },
      {
        id: 'r2', ask: 'Pull every client mentioned in WS02 into the vision map',
        from: 'Grant · voice', who: 'emma', asked: '2 days ago',
        context: { kind: 'document', title: 'WS02 — Creating Client Vision' },
        state: 'review', delivered: '2 hours ago',
        output: { title: 'WS02 client list — 22 names', kind: 'doc', size: '2 pages', lines: [90, 74, 96, 60] },
        derived: ['WS02 — Creating Client Vision'],
      },
      {
        id: 'r5', ask: 'Put the six modules into the Wellness Notion space',
        from: 'Grant · voice', who: 'marcus', asked: '2 days ago',
        context: null, state: 'working',
        // The state the first version could not express. A job stopped on a
        // missing permission read as "in hand", which is the opposite of true.
        blocked: 'Wellness Notion databases have not been shared with the integration',
        unblock: 'Ask Marcus what to share',
        delivered: '', output: null, derived: [],
      },
      {
        id: 'r3', ask: 'Draft the five interview questions for Marcus',
        from: 'Task · Prepare interview questions', who: 'emma', asked: '4 hours ago',
        context: { kind: 'contact', title: 'Marcus Oyelaran' },
        state: 'working', delivered: '',
        output: null, derived: [],
      },
      {
        id: 'r4', ask: 'Transcribe the WhatsApp note from Ben and tell me what changed',
        from: 'Grant · chat', who: 'claire', asked: '5 days ago',
        context: { kind: 'document', title: 'Whats App Audio From Ben' },
        state: 'approved', delivered: '5 days ago',
        output: { title: 'Ben Hartley — voice note, transcribed', kind: 'doc', size: '900 words', lines: [88, 92, 70] },
        derived: ['Whats App Audio From Ben'],
      },
    ],
    /*
      WITH AN INSTANT, like the office's own payload (0288's `at`).

      It carried relative phrases and nothing else, so the prototype held a
      second vocabulary in the one place every capture looks - the same trap
      this file already records about a Drive source's last-read. Computed
      from now rather than written down, because a fixed date drifts into
      absurdity and the point of these rows is that they are recent.
    */
    activity: [
      { who: 'emma', verb: 'pulled', what: 'the WS02 client list into the vision map', at: AGO(2 * 60 + 12, 41), when: '2h ago' },
      { who: 'oliver', verb: 'made', what: 'the course one-pager', at: AGO(2 * 24 * 60 + 95, 7), when: '2d ago' },
      { who: 'claire', verb: 'imported', what: '12 documents into Notion as 6 modules', at: AGO(2 * 24 * 60 + 340, 19), when: '2d ago', category: 'sync' },
      { who: 'grant', verb: 'edited', what: 'the event Weekly planning', at: AGO(5 * 60, 12), when: '5h ago', via: 'ChatGPT', category: 'calendar' },
      { who: 'claire', verb: 'created', what: 'the task Book the remaining interview slots', at: AGO(26 * 60, 3), when: '1d ago', via: 'Telegram', category: 'task' },
    ],
  },
  {
    slug: 'ai-learning',
    name: 'AI learning',
    purpose: 'Notes, sources and reading.',
    hue: 'p-slate',
    connectors: ['NotebookLM'],
    done: 2, total: 7, docs: 1,
    modules: [],
    documents: [
      { title: '5 GitHub Repos: Kill AI Slop, Go Viral, Make Money', kind: 'pdf', origin: 'Yours', size: '21,390 words', lines: [80, 96, 88, 92, 64] },
    ],
    contacts: [],
    tasks: [{ title: 'Read the agent-orchestration papers', who: 'tom' }],
    sources: [
      { kind: 'connector', name: 'NotebookLM', what: 'Reading list and notes',
        health: 'ok', last: '12 Sep', gave: 1 },
      { kind: 'reference', name: 'arXiv — agent orchestration', what: 'Search this weekly',
        last: null, gave: 0 },
    ],
    requests: [
      { id: 'r1', ask: 'Compare Monday.com agents against building our own',
        from: 'Grant · voice', who: 'emma', asked: '6 hours ago',
        context: null, state: 'working', delivered: '', output: null, derived: [] },
    ],
    activity: [{ who: 'tom', verb: 'summarised', what: 'two sources', at: AGO(24 * 60 + 18, 3), when: '1d ago' }],
  },
  {
    slug: 'wellness',
    name: 'Wellness',
    purpose: 'Not yet connected — its Notion databases need sharing.',
    hue: 'p-amber',
    connectors: [],
    done: 0, total: 0, docs: 0,
    modules: [], documents: [], tasks: [], activity: [], contacts: [],
    sources: [
      { kind: 'connector', name: 'Notion', what: 'Nothing can be written until its databases are shared',
        health: 'blocked', problem: 'Not shared with the integration', last: 'never', gave: 0 },
    ],
    requests: [],
  },
]

const FALLBACK_WAITING = {
  what: 'Wellness needs its Notion databases shared before anything can be written there',
  who: 'Marcus', when: '2 days ago',
  note: 'Everything else on that project is carrying on.',
}

/*
  ---------------------------------------------------------------------------
  Real data (#68, ADR-0019)
  ---------------------------------------------------------------------------

  Grant chose to make the studio the product rather than port its design into
  the plain page, so this file stops being the source of truth and becomes the
  fallback plus the design layer.

  Two things stay here on purpose:

  **The mock, as a fallback.** With no token, or with the API unreachable, the
  studio still renders. That matters more than it sounds: §14A's loop is render
  → capture → critique, and a design that cannot be looked at without a live
  backend is a design nobody critiques on the morning the backend is down.

  **The colour.** `hue` and `tone` are decisions from `docs/design/direction.md`
  about perception — the greens spaced further apart than the blues because they
  are closer to the eye — and they are not facts about a project. Putting them
  in a database column is how somebody eventually sets one to a hex code.
*/

/*
  The database calls her `chief-of-staff` and the design calls her Claire.

  Issue #42, which has been open since the prototype was written. Rather than
  renaming eight rows in a live office to match a prototype, the mapping lives
  here — one place, and the direction of travel is obvious if the slugs are ever
  reconciled.
*/

export const DESIGN = {
  'chief-of-staff':          { slug: 'claire', hue: 'p-moss',  tone: 152 },
  'research-director':       { slug: 'emma',   hue: 'p-rust',  tone: 28 },
  'communications-director': { slug: 'oliver', hue: 'p-iris',  tone: 292 },
  'strategy-director':       { slug: 'tom',    hue: 'p-slate', tone: 248 },
  'finance-director':        { slug: 'daniel', hue: 'p-plum',  tone: 338 },
  'operations-director':     { slug: 'marcus', hue: 'p-amber', tone: 78 },
  'growth-director':         { slug: 'ruby',   hue: 'p-rust',  tone: 4 },
  'quality-director':        { slug: 'grace',  hue: 'p-slate', tone: 196 },
}

/*
  A project's hue, stable for the life of its slug.

  Not stored, and not assigned by position: position changes when a project is
  created and every card in the portfolio would change colour at once, which
  looks like a fault. A hash of the slug means Legacy Coaching Course is the
  same green next week and a new project takes whatever is left.
*/
const HUES = ['p-moss', 'p-slate', 'p-amber', 'p-iris', 'p-rust', 'p-plum']

/*
  Assigned in one pass over the whole list rather than one project at a time.

  A pure hash per slug is stable, which is the property that matters, but two of
  four projects came out the same purple on the first real render — and two
  adjacent cards sharing a colour is worse than nobody having one, because it
  teaches you the colour means nothing. Exactly the argument `data.js` already
  makes about Emma and Ruby both being rust.

  So the hash picks a STARTING point and collisions walk to the next free hue.
  Stable while the set of projects is stable, which is the honest guarantee: a
  new project can shift one other card, and that is a better trade than two
  cards that look related and are not.
*/
const hueFor = (slug) => {
  let n = 0
  for (const ch of String(slug)) n = (n * 31 + ch.charCodeAt(0)) % 9973
  return HUES[n % HUES.length]
}

const huesFor = (slugs) => {
  const taken = new Set()
  const out = {}
  for (const slug of [...slugs].sort()) {
    const wanted = HUES.indexOf(hueFor(slug))
    let at = wanted
    while (taken.has(HUES[at]) && taken.size < HUES.length) at = (at + 1) % HUES.length
    out[slug] = HUES[at]
    taken.add(HUES[at])
  }
  return out
}

/** Live, and mutable in place so importers holding the array see the update. */
export const CREW = [...FALLBACK_CREW]
export const PROJECTS = [...FALLBACK_PROJECTS]
export const WAITING = { ...FALLBACK_WAITING }

/*
  Whether what is on screen is the office or the mock, and WHICH KIND of not-live
  it is (#119).

  There used to be one boolean and a sentence, so "you are not signed in" and
  "the office is down" wore the same calm label: `Prototype data`. The first is
  normal and expected; the second means an outage, and it should not take a
  second look to tell them apart. The more alarming state was wearing the
  quieter word.

  `state` is one of:

    prototype    no token. Nothing is wrong. This is the design, on invented
                 projects, which is exactly what it says.
    unreachable  the fetch failed or timed out. The office may be down and
                 nothing on screen is current. Offers a retry.
    refused      a 401 with a token present. The token is stale, and it is
                 cleared, because a page retrying a dead token forever is a
                 page that never recovers.
    stale        it answered once and has stopped. Distinguished because the
                 numbers on screen were real at `at` and are not now, which is
                 a different warning from never having had any.

  `live` stays a boolean and stays true only for the good case, so every
  existing reader keeps working.
*/
/*
  WHAT TO SAY WHEN WHAT IS ON SCREEN IS NOT THE OFFICE.

  Beside `source` rather than beside the one page that happened to render it
  first: two surfaces now tell somebody the same four things, and two copies of
  a sentence about whether data is real is exactly the shape 0311 spent a
  migration undoing. The page decides where the words go; this decides what
  they are.
*/
export const SOURCE_STATE = {
  prototype: {
    label: 'Prototype data',
    say: 'Showing the design on invented projects. Sign in to see your office.',
    tone: '',
  },
  unreachable: {
    label: 'The office did not answer',
    say: 'Your projects could not be loaded, so none are shown. Nothing here is made up.',
    tone: 'bad',
  },
  stale: {
    label: 'Out of date',
    say: 'The office answered once and has stopped. What you can see was real then.',
    tone: 'bad',
  },
  refused: {
    label: 'Signed out',
    say: 'Your sign-in was not accepted any more, so it has been cleared. Sign in again.',
    tone: 'bad',
  },
}

export const source = {
  live: false,
  at: null,
  /* True while the office is being asked (22 October 2026, item 25): an empty module shows a skeleton, not "nothing yet". */
  fetching: false,
  state: 'prototype',
  why: 'not asked yet',
  /** How many times in a row a fetch has failed. Drives the retry's wording. */
  misses: 0,
}

/*
  Whether the office is keeping up (#112).

  A separate object from `source`, because they answer different questions and
  conflating them is how one masks the other. `source` is *can we see the
  office*; this is *is the office falling behind*. A perfectly reachable office
  with nine jobs nobody has taken is `source.live === true` and badly wrong, and
  that combination is exactly what went unnoticed for eight hours.
*/
export const health = {
  /** Jobs queued past the period of the duty that made them. */
  stalled: 0,
  /** Which kinds, and how long the oldest has waited. Named, not counted. */
  kinds: [],
  /*
    Providers whose circuit breaker is open (#240, migration 0372).

    The office being unable to THINK is a different fact from the queue being
    behind, and it is the more urgent one: a stalled queue is work waiting, and
    this is work that cannot be done at all. Kept apart rather than folded into
    `stalled` for that reason.
  */
  cannotThink: [],
}

const replace = (target, rows) => {
  target.length = 0
  for (const r of rows) target.push(r)
}

/**
 * Fetch the real office and put it behind the same shapes.
 *
 * Deliberately forgiving: any failure leaves the mock in place and records why.
 * A studio that shows a stack trace instead of a design is a studio nobody can
 * judge, and the fallback is already realistic data at realistic lengths.
 */
/**
 * The parts of the payload that are not lists of things.
 *
 * A module-level holder rather than a return value, because `hydrate` is
 * awaited for its EFFECT — every other thing it loads is written into an
 * exported array — and making one key travel differently would be two ways of
 * getting at one payload.
 */
export const FROM_OFFICE = { appearance: null }

/** A section as a list: an array is kept, anything else (absent, null, an object, a count) is an empty list. */
const asList = (x) => (Array.isArray(x) ? x : [])

/*
  What the list shows for each project. The early list (see hydrateOnce) and the full payload both use it, so the two cannot drift.
*/
const projectRows = (list) => {
  const hues = huesFor(list.map((p) => p.slug))
  return list.map((p) => ({
    ...p,
    // The catch-all where loose conversations are filed is called Unnamed in the database, which reads as a mistake.
    name: p.slug === 'unnamed' ? 'Conversations' : p.name,
    hue: hues[p.slug] ?? hueFor(p.slug),
    // Every section the studio renders, guaranteed to be an array so a
    // renderer never has to ask. An absent section and an empty one are the
    // same thing to a reader, and only one of them can throw.
    // #151. Guaranteed an array like every other section: an absent one
    // and an empty one are the same thing to a reader, and only one of
    // them can throw.
    // 0.116.0. `??` only catches null and undefined: a section that came back as an object or a number was passed on and threw
    // "(p.documents ?? []).map is not a function" on a project page (a Cowork test, 24 November). Only an array is accepted.
    waiting: asList(p.waiting),
    modules: asList(p.modules),
    documents: asList(p.documents),
    // A removed task is kept by the office for history and is not shown: it used to come back as a struck-through
    // "done" one, so removing a task looked like completing it.
    tasks: asList(p.tasks).filter((t) => t.state_raw !== 'cancelled'),
    contacts: asList(p.contacts),
    sources: asList(p.sources),
    activity: asList(p.activity),
    requests: asList(p.requests),
  }))
}

/*
  A request the page started before its modules loaded (index.html), made with the token it holds. Used once, and only with that
  same token: a missing one is simply asked afresh.
*/
const takeEarly = (token, name) => {
  const early = globalThis.hqEarly
  if (early === undefined || early === null || early.token !== token || !early[name]) return null
  const pending = early[name]
  early[name] = null
  return pending
}

/** Ask the office for everything the page shows. `source.fetching` is true for exactly as long as the question is open. */
/*
  THE NEWEST READ WINS (cowork session, 7 December 2026, F13 and F14).

  Every write asks for a fresh read, and the full read takes 8 to 10 seconds on the real office, so two reads overlap
  whenever a person presses twice in that time. A to-do was ticked (read A starts, computed with it done), then Undo was
  pressed (read B starts, computed with it not done); A landed after the Undo and drew the to-do as done, the opposite of
  what the office held, until B landed or the page was reloaded.

  So each read is numbered when it starts, and a read that a newer one has overtaken changes nothing when it lands,
  success or failure: the newer read was asked after every write so far and is the one to believe. `source.fetching`
  counts the reads still open, so an overtaken read finishing does not say the newer one has.
*/
let readsBegun = 0
let readsOpen = 0

export async function hydrate(endpoint, token) {
  readsOpen += 1
  source.fetching = true
  try {
    return await hydrateOnce(endpoint, token)
  } finally {
    readsOpen -= 1
    source.fetching = readsOpen > 0
  }
}

async function hydrateOnce(endpoint, token) {
  readsBegun += 1
  const mine = readsBegun
  const overtaken = () => mine !== readsBegun
  try {
    /*
      A timeout, because a fetch with none can hang for the browser's default
      and the page sits on a spinner-less blank claiming nothing is wrong. (The
      length is set below: see the timeout.)
    */
    /*
      Twenty-five seconds (22 October 2026): the studio payload took 8 to 10 seconds in measurement, so a ten-second limit
      answered "could not be loaded" to people whose office was simply slow. The office is still asked once; the wait is longer.
    */
    const stop = AbortSignal.timeout(25_000)
    const began = sessionEpoch.epoch()
    /*
      A signed-in person who has never had an answer sees none of the prototype's invented projects WHILE waiting either
      (4 December 2026), the same rule #426 applies once the read fails: the team panel listed "Legacy Coaching Course" to
      the Sample Office for the seconds before its own list arrived. Once the office has answered, a refresh keeps the last
      real answer on screen.
    */
    if (source.at === null) PROJECTS.length = 0
    /*
      The list before the studio answer (22 October 2026). The studio payload took 8 to 15 seconds, and the home page drew grey
      placeholders for all of it, so a click had nothing to land on. The projects section answers in about two seconds with what the
      list needs. It fills the list only while the studio answer is still pending; the full payload replaces it when it lands.
    */
    let studioLanded = false
    const freshProjects = () =>
      fetch(`${endpoint}?section=projects`, { headers: { authorization: `Bearer ${token}` }, signal: stop })
    /*
      An early answer is kept when it is good, or when it is a 403 (#422): takeEarly hands one over only for the token held
      here, and a 403 on that token (no office yet) is the same answer a second time, so asking again only doubled the
      refused reads of a person still setting up. A 401 or a 5xx is still asked afresh, so a stale token signs nobody out.
    */
    const keep = (q) => q.ok || q.status === 403
    /*
      ONLY BEFORE THE FIRST ANSWER (F13). The list carries no to-dos, documents or activity (app.hq_projects), so once the
      office has answered, putting it in place on every refresh swapped each project for an empty one for the seconds the
      full read took. A refresh keeps the last full answer on screen and asks for the full read alone.
    */
    if (source.at === null) {
      const earlyProjects = takeEarly(token, 'projects')
      const projectsAsk =
        earlyProjects === null ? freshProjects() : earlyProjects.then((q) => (keep(q) ? q : freshProjects()), freshProjects)
      projectsAsk
        .then((q) => (q.ok ? q.json() : null))
        .then((q) => {
          if (studioLanded || overtaken() || began !== sessionEpoch.epoch() || !Array.isArray(q?.data)) return
          replace(PROJECTS, projectRows(q.data))
        })
        .catch(() => null)
    }
    /*
      A gateway answer of 502, 503 or 504 is almost always a moment's trouble on the way to the office, not a refusal. The page
      used to show "the office did not answer" and drop the whole project on the first one. It now asks again twice, with a
      short pause, inside the same deadline. A refusal (401, 403) is never retried.
    */
    const freshStudio = () =>
      fetch(`${endpoint}?section=studio`, {
        headers: { authorization: `Bearer ${token}` },
        signal: stop,
      })
    // The first ask may already be on its way, started by the page before its modules loaded (index.html).
    let earlyStudio = takeEarly(token, 'studio')
    const studioOnce = () => {
      const pre = earlyStudio
      earlyStudio = null
      if (pre === null) return freshStudio()
      return pre.then((s) => (keep(s) ? s : freshStudio()), freshStudio)
    }
    let r = await studioOnce()
    for (let attempt = 1; attempt <= 2 && [502, 503, 504].includes(r.status); attempt += 1) {
      await new Promise((ok) => setTimeout(ok, 1500 * attempt))
      r = await studioOnce()
    }
    // Somebody signed out while this was in flight: it is theirs, not whoever is here now (#405).
    if (began !== sessionEpoch.epoch()) throw new Error('signed out while loading')
    if (r.status === 403) {
      /*
        A person who has proved an address and has no office yet is not refused: they are somebody who has not finished
        signing up. The session stays, and the page asks them to set the office up (bc/account.js).
      */
      const said = await r.json().catch(() => ({}))
      if (said.error === 'no_office' && said.can_create === true) {
        const fresh = new Error('signed in, no office yet')
        fresh.name = 'NoOffice'
        throw fresh
      }
    }
    if (r.status === 401 || r.status === 403) {
      const refused = new Error('that token was not accepted')
      refused.name = 'Refused'
      refused.status = r.status
      throw refused
    }
    if (!r.ok) throw new Error(`http ${r.status}`)
    const { data } = await r.json()
    if (!data || !Array.isArray(data.projects)) throw new Error('unexpected shape')
    // A newer read is on its way, asked after every write so far: this answer is older than the screen should be.
    if (overtaken()) return false

    /*
      How he chose to have it look, from the office rather than this browser
      (#124, ADR-0021).

      Held rather than applied here: `data.js` knows about data and the theme
      is the app's to put on the document. An absent key means nothing has
      been chosen, which is different from an empty object and is why the
      default is null.
    */
    FROM_OFFICE.appearance =
      data.appearance !== null && typeof data.appearance === 'object' ? data.appearance : null

    const base = data.avatar_base ?? FACES
    replace(
      CREW,
      (data.crew ?? []).map((c) => {
        const d = DESIGN[c.slug] ?? { slug: c.slug, hue: 'p-slate', tone: 210 }
        return {
          ...d,
          // The real slug travels too: everything that writes back — a chat
          // addressed to somebody, a tool grant — needs the name the office
          // answers to, not the one the design calls them.
          staffSlug: c.slug,
          face: c.avatar_ref ? `${base}/${c.avatar_ref}` : '',
          name: c.name,
          role: c.role,
          state: c.state,
          doing: c.doing,
          expertise: c.expertise ?? [],
        }
      }),
    )

    studioLanded = true
    replace(PROJECTS, projectRows(data.projects))

    // The labels Grant defined for contacts (#110, migration 0285). In this
    // payload rather than a second fetch: a second fetch fails by quietly
    // returning nothing, which renders as a contacts tab with no categories and
    // is indistinguishable from a person who never defined any.
    people.hydrate(data.contactLabels)

    for (const k of Object.keys(WAITING)) delete WAITING[k]
    if (data.waiting) Object.assign(WAITING, data.waiting)

    /*
      Reset before assigning, not merged. An office that has RECOVERED must
      clear the warning, and a merge would leave the last bad answer on screen
      for ever -- a stale alarm being worse than none, because the next real one
      is ignored.
    */
    health.stalled = Number(data.health?.stalled ?? 0)
    health.kinds = Array.isArray(data.health?.kinds) ? data.health.kinds : []

    source.live = true
    source.at = data.generated_at ?? new Date().toISOString()
    source.state = 'live'
    source.why = ''
    source.misses = 0
    note('hydrate:studio')
    return true
  } catch (e) {
    // An overtaken read that failed says nothing about the newer one still open.
    if (overtaken()) return false
    source.live = false
    source.misses += 1
    // The boundary the page stopped at, for the trace: a deadline is named as one, anything else is a failure.
    note('hydrate:studio', e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'failed')
    /*
      Unknown, not healthy. The office not answering says nothing about whether
      it is keeping up, and leaving the last good answer on screen would be a
      green light sourced from a page that cannot see anything.
    */
    health.stalled = 0
    health.kinds = []
    // Unknown, not healthy - the same reasoning as the two lines above it.
    health.cannotThink = []
    /*
      Name the kind of failure, because the answer differs.

      A refused token is the page's to fix — clear it, and the next load is an
      honest prototype rather than a loop retrying a credential that will never
      work again. Everything else is the office's, and all the page can do is
      say so and offer to try again.

      `stale` rather than `unreachable` once it has answered at least once: the
      numbers on screen WERE real, and "these are from 11 minutes ago" is a
      different warning from "there has never been anything here".
    */
    if (e instanceof Error && e.name === 'NoOffice') {
      // Signed in, nothing set up: keep the session, drop whatever was drawn, and let the page say what comes next.
      source.state = 'no_office'
      source.why = 'signed in, no office yet'
      PROJECTS.length = 0
    } else if (e instanceof Error && (e.name === 'Refused' || /http 40[13]/.test(e.message))) {
      source.state = 'refused'
      source.why = 'that token was not accepted — sign in again'
      try { localStorage.removeItem('hq.token') } catch { /* nothing to clear */ }
      // A session the office has refused outright (401) is not worth keeping: the page says it was cleared, so clear it.
      if (e.status === 401) sessionEpoch.forget()
    } else {
      // A signed-in person whose first read failed has never seen their own office, and the prototype's invented projects
      // are not a stand-in for it (#426): nothing is drawn but the strip that says so, with Try again. Once the office has
      // answered, 'stale' keeps the last real answer on screen instead.
      if (source.at === null) PROJECTS.length = 0
      source.state = source.at === null ? 'unreachable' : 'stale'
      source.why =
        e instanceof Error && e.name === 'TimeoutError'
          ? 'the office did not answer in ten seconds'
          : e instanceof Error
            ? e.message
            : String(e)
    }
    return false
  }
}

export const byId = (slug) => PROJECTS.find((p) => p.slug === slug) ?? PROJECTS[0]
export const crewBy = (slug) =>
  CREW.find((c) => c.slug === slug || c.staffSlug === slug) ?? CREW[0]
