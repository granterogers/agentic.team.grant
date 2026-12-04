<a href="https://ai-team-hq.vercel.app"><img src="docs/readme/hero.png" alt="Team HQ: a team of AI colleagues, inside the work. A project board with to-dos, a Card Table, documents and a schedule, with the team's chat beside it, on desktop and phone." width="100%"></a>

<p align="center">
  <a href="https://ai-team-hq.vercel.app"><b>Open the live app →</b></a>
  &nbsp;·&nbsp; <a href="#see-it-in-30-seconds">Watch the tour</a>
  &nbsp;·&nbsp; <a href="#how-it-works">How it works</a>
  &nbsp;·&nbsp; <a href="#built-to-be-trusted">Built to be trusted</a>
  &nbsp;·&nbsp; <a href="#run-it-yourself">Run it yourself</a>
</p>

<p align="center">
  <img alt="version 0.163.0" src="https://img.shields.io/badge/version-0.163.0-1F5F4B?style=for-the-badge&labelColor=191813">
  <img alt="8,076 unit tests passing" src="https://img.shields.io/badge/unit_tests-8%2C076_passing-5FBF96?style=for-the-badge&labelColor=191813">
  <img alt="885 migrations, every one in the ledger" src="https://img.shields.io/badge/migrations-885_in_the_ledger-5FBF96?style=for-the-badge&labelColor=191813">
  <br>
  <img alt="90 decision records" src="https://img.shields.io/badge/decision_records-90-A5A091?style=flat-square&labelColor=191813">
  <img alt="183 isolated database proofs" src="https://img.shields.io/badge/isolated_proofs-183-A5A091?style=flat-square&labelColor=191813">
  <img alt="frontend: no build step" src="https://img.shields.io/badge/frontend-no_build_step-A5A091?style=flat-square&labelColor=191813">
  <img alt="Node 22 or newer" src="https://img.shields.io/badge/node-%E2%89%A522-A5A091?style=flat-square&labelColor=191813">
  <img alt="Postgres on Supabase" src="https://img.shields.io/badge/postgres-supabase-A5A091?style=flat-square&labelColor=191813">
</p>

---

**Team HQ gives every project one workspace and a team of AI colleagues who work inside it.** The to-dos, documents, people, calendar and decisions all live in one place. The team reads from that place, does the routine follow-up, **asks before anything leaves the office**, and tells you plainly what it did and what it could not do.

It is not a chatbot bolted onto a task list. The database is the system: every rule about who may do what is enforced there, every change is in a ledger, and every surface (the web app, the phone, Slack, Telegram, voice) is a window onto the same records.

<br>

## See it in 30 seconds

<p align="center">
  <img src="docs/readme/tour.gif" alt="A walkthrough: choosing a project, the project board with to-dos, the Card Table, contacts, documents and the schedule, opening Chat with Team beside it, then My Tasks and the activity feed" width="100%">
</p>
<p align="center"><sub>Recorded from the <b>Sample Office</b>, which holds fictional test data. Nothing in any image here is a real person's or a real company's.</sub></p>

<br>

## Three promises

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>🛡️ It asks before it acts</h3>
      Anything that reaches outside the office (an email to a supplier, a booking, a payment, a new connection) is shown as a draft and <b>waits for your yes</b>. You choose how much it does on its own, from <i>Watch only</i> to <i>Act</i>.
    </td>
    <td width="33%" valign="top">
      <h3>📚 It answers from your records</h3>
      Ask what is overdue, who is blocked, or what a document says. The team reads the project's own tasks and files, names the question it is answering, and says when it does not have what it needs rather than guessing.
    </td>
    <td width="33%" valign="top">
      <h3>🧭 One list of what needs you</h3>
      Every question waiting for your decision is counted <b>once</b>, in one place, and shows the same number everywhere it appears: the top bar, the activity feed, the phone and the chat.
    </td>
  </tr>
</table>

<br>

## The tour

<table>
  <tr>
    <td width="58%"><img src="docs/readme/shots/project-desktop-light.png" alt="A project board in light theme: to-dos with overdue dates, a four-column Card Table, contacts, documents and files, the latest activity and a month calendar"></td>
    <td width="42%" valign="middle">
      <h3>Every project, on one board</h3>
      To-dos with owners and due dates. A <b>Card Table</b> in four states you can rename or hide. Contacts, documents and files, the schedule and the latest activity, side by side.
      <br><br>
      Drag and resize the modules, <b>Tidy</b>, <b>Fit</b>, or save a named layout and bring it back from the Layouts menu.
    </td>
  </tr>
  <tr>
    <td width="42%" valign="middle">
      <h3>A team with names and remits</h3>
      A chief of staff and seven directors (finance, research, quality and risk, operations, communications, growth and strategy), each with a remit, a communication style, and only the tools they have been given.
      <br><br>
      Bring in a specialist for one piece of work and they leave when it is finished.
    </td>
    <td width="58%"><img src="docs/readme/shots/team.png" alt="Settings, Team: eight colleagues: Claire, Chief of Staff; Daniel, Finance and Data Director; Emma, Research Director; Grace, Quality and Risk Director; Marcus, Operations Director; Oliver, Communications and Creative Director; Ruby, Growth and Marketing Director; Tom, Strategy Director"></td>
  </tr>
  <tr>
    <td width="58%" align="center"><img src="docs/readme/shots/chat-answer.png" alt="The chat panel: asked which tasks are blocked, the chief of staff lists two blocked tasks and what each waits for; asked to review a venue contract, she says she does not have it and asks for it to be uploaded" width="62%"></td>
    <td width="42%" valign="middle">
      <h3>Chat beside the work</h3>
      Open <b>Chat with Team</b> on any project and ask in plain words. The answer comes from that project's records, in the thread that asked, with who answered.
      <br><br>
      When it does not have something, it says so and asks for it, as here: no contract on file, so no recommendation.
    </td>
  </tr>
  <tr>
    <td width="42%" valign="middle">
      <h3>You set how much it does alone</h3>
      Four levels, from <b>Watch only</b> to <b>Act</b>. The things it does by itself are listed with a switch each. A question you have answered with "don't ask me again" is listed so you can take it back.
      <br><br>
      Deleting, spending and changing a key always wait for a person.
    </td>
    <td width="58%"><img src="docs/readme/shots/autonomy.png" alt="Settings, Autonomy and approvals: four levels (Watch only, Ask me first, Act then show me, Act), switches for the things the team does by itself, and the list of questions you have turned off"></td>
  </tr>
  <tr>
    <td width="58%"><img src="docs/readme/shots/search.png" alt="Search for 'instructor': thirteen results across tasks, a document and a contact, filterable by kind and by project"></td>
    <td width="42%" valign="middle">
      <h3>Search everything</h3>
      Tasks, documents, people, sources, the team's outputs, notes, events and chats, across every project or one, with the match highlighted. It also finds what happened on a given day.
    </td>
  </tr>
  <tr>
    <td width="42%" valign="middle">
      <h3>Your own list</h3>
      <b>My Tasks</b> is yours: separate from what any project has committed to and from what the team is running. Due dates, what is overdue, and what is done.
    </td>
    <td width="58%"><img src="docs/readme/shots/my-tasks-light.png" alt="My Tasks: a form to add a to-do with a due date, and a list of personal to-dos marked overdue"></td>
  </tr>
</table>

<br>

<p align="center"><img src="docs/readme/phones.png" alt="Four phone screens: choosing a project, a project board in dark and in light, and My Tasks, each with bottom navigation for Chat, Home, My Tasks, Activity and Search" width="100%"></p>
<p align="center"><b>Built for the phone, not shrunk onto it.</b> The same board at 390 pixels, with bottom navigation, 44-pixel touch targets and inputs that never make iOS zoom.</p>

<br>

<details>
<summary><b>Light and dark, both designed</b> (click to open)</summary>
<br>
<table>
  <tr>
    <td width="50%"><img src="docs/readme/shots/home-light.png" alt="Choose a project, light theme"></td>
    <td width="50%"><img src="docs/readme/shots/home-dark.png" alt="Choose a project, dark theme"></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/readme/shots/chat-with-team-light.png" alt="Project board with Chat with Team open, light theme"></td>
    <td width="50%"><img src="docs/readme/shots/project-desktop-dark.png" alt="Project board, dark theme"></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/readme/shots/services.png" alt="Settings, Services: Google, NotebookLM, direct upload, MCP client, Notion, signed-in browser and Vikunja, each with its status"></td>
    <td width="50%"><img src="docs/readme/shots/activity.png" alt="Activity: what needs you, what is running, and what the team did, by day"></td>
  </tr>
</table>
Every state has a word as well as a colour, so nothing depends on telling green from red.
</details>

<br>

## What is in it

| | |
|---|---|
| 🗂️ **Projects** | A workspace per project: to-dos, a Card Table, documents and files, contacts, a schedule and the latest activity, on a board you arrange. |
| 👥 **The team** | A chief of staff and specialist directors, each with a remit, a style and only the tools they have been granted. |
| 💬 **Chat** | One conversation per project, with history, beside the work. Answers are released only once the team has the facts it needs. |
| ✅ **Decisions and approvals** | Everything waiting for your yes, in one list, counted once. Standing permissions you can see and withdraw. |
| 🔎 **Search** | Across tasks, documents, people, sources, outputs, notes, events and chats; by project, by kind, by day. |
| 📝 **My Tasks** | Your own list across every project. |
| 🔌 **Connections** | Google (Gmail, Drive, Calendar), NotebookLM, Notion, Vikunja, MCP clients, a signed-in browser and direct upload, each with a live status. |
| 📨 **Messaging** | Slack and Telegram. The adapters translate messages in and out; they never decide anything. |
| 🎙️ **Voice** | Talk to the team and hear it answer. Falls back to text when no voice credential is set. |
| ↩️ **Undo and audit** | Changes go through a ledger. Undo, and the record of who did what and why, are part of the design. |

<br>

## How it works

```mermaid
flowchart LR
    subgraph Surfaces["Where you work"]
        W["Web app<br/>(no build step)"]
        P["Phone"]
        S["Slack"]
        T["Telegram"]
        V["Voice"]
    end
    subgraph Edge["Gateways (translate only)"]
        G["hq-api"]
        A["Channel adapters"]
    end
    subgraph Core["The system"]
        DB[("Postgres<br/>rules · ledger · offices")]
        WK["Worker<br/>runs the team"]
    end
    M["Models"]
    W & P & V --> G
    S & T --> A
    G --> DB
    A --> DB
    DB <--> WK
    WK --> M
    WK -->|"anything outside the office"| Q{{"Waits for your yes"}}
```

**The database is the system.** Projects, tasks, documents, decisions, approvals and the ledger live in Postgres. The web app, the gateways and the worker are replaceable parts that read from it and write to it. The database refuses a change that breaks a rule rather than trusting each caller to check.

<details>
<summary><b>What happens when you ask a question</b></summary>

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant App as Web app
    participant API as hq-api
    participant DB as Postgres
    participant W as Worker
    You->>App: "Which tasks are blocked?"
    App->>API: the message, with your session
    API->>DB: record the command (your office, your name)
    DB-->>W: a job is due
    W->>DB: read the project's tasks and documents
    W->>W: answer, inside the answer format
    W->>DB: write the reply to the ledger
    DB-->>App: the reply, in the thread that asked
    Note over W,DB: Anything that would leave the office<br/>becomes a question for you instead
```
</details>

Three rules hold the design together:

1. **Adapters translate and never decide.** A Slack or Telegram message becomes a command. What it means is decided in one place.
2. **A reply is released only inside the answer format.** Working-out outside it is discarded, not shown.
3. **Anything that changes the outside world waits for a person.** Sending, paying, booking and connecting accounts are never done silently.

<br>

## Built to be trusted

The parts of an AI team that matter most are the ones you cannot see. This repository puts more work into those than into anything else.

<table>
  <tr>
    <td width="50%" valign="top">
      <h4>🏢 Every office is sealed</h4>
      Each person's office is a boundary enforced in the database. A door that decides asks <b>who</b> decided and whether that person owns <b>this</b> office, and is refused otherwise (<a href="docs/adr/0082-a-door-that-decides-asks-who-decided.md">ADR-0082</a>). Proved for every deciding door on a local replica, with a person from another office as the attacker.
    </td>
    <td width="50%" valign="top">
      <h4>🔒 Production is off by default</h4>
      Holding production credentials is not permission to use them. Every script that can reach production imports a gate first, and refuses unless a person switched on read or write access for that one command. A test fails if a gate import is removed.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>🧪 Every check is shown able to fail</h4>
      A green check proves nothing until it has gone red. The proofs break the product function on a throwaway clone, confirm the check catches it, then put it back. <b>183</b> isolated proofs run against a marked local replica that refuses to start anywhere else.
    </td>
    <td width="50%" valign="top">
      <h4>🧾 Nothing ships without a source</h4>
      A deploy or a migration needs a clean tree and a pushed commit. Every deploy and every migration is recorded in one machine-checked file, held against the migration ledger, so what is live is always known.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>🗝️ Secrets stay in the vault</h4>
      API keys live in the Supabase Vault, never in the repository or a flat environment variable. A secret scan runs before every push.
    </td>
    <td width="50%" valign="top">
      <h4>📐 Decisions are written down</h4>
      <b>90</b> decision records explain why the system is the way it is, so a later change cannot quietly undo a choice that was made for a reason.
    </td>
  </tr>
</table>

<br>

## Measured, not claimed

Counted from the repository at version 0.163.0, 4 December 2026.

| What | Count |
|---|---:|
| TypeScript source files in `src/` | **328** (about 100,800 lines) |
| Browser modules in `web/studio/`, no build step | **78** (about 51,700 lines) |
| Database migrations, every one recorded in the ledger | **885** |
| Unit and regression tests passing | **8,076** in 549 files |
| Isolated database proofs (`scripts/isolated/`) | **183** |
| End-to-end verification suites (`scripts/verify/`) | **343** |
| Edge functions (gateway, worker, voice, Slack, Telegram, MCP, sign-in) | **10** |
| Decision records in `docs/adr/` | **90** |
| Issues closed | **409** |

<br>

## Honest status

Team HQ is in daily use and improving quickly. It is not finished, and what is wrong is written down rather than hidden.

| Area | State |
|---|---|
| Projects, to-dos, Card Table, documents, contacts, schedule | 🟢 Working |
| Asking before sending | 🟢 A draft is shown and waits for your yes |
| Offices sealed from one another | 🟢 Enforced in the database and proved on a replica |
| Phone layout | 🟢 Checked live at 390 and 768 pixels |
| Chat with the team | 🟠 Working. Answer quality is the main area of work; answers about overdue and blocked work were corrected in 0.117 |
| Reply speed | 🟠 Pickup is 0.6 s; the model call is what remains, and a faster host is being priced |
| Voice | 🟠 Built, with a text fallback. Real-microphone acceptance is still manual |
| Google, Notion, Slack and Telegram | 🟠 Available per office; each shows its own status in Services |

The full list, with the evidence for each line, is in [`docs/known-problems.md`](docs/known-problems.md). If the team's answer ever disagrees with the project, that is exactly the report that moves this forward: [open an issue](https://github.com/granterogers/agentic.team.grant/issues/new).

<br>

## Built with

| Layer | What |
|---|---|
| Interface | Hand-written HTML, CSS and JavaScript modules. No framework and no bundler, on purpose ([ADR-0002](docs/adr/), [ADR-0011](docs/adr/)) |
| Hosting | Vercel for the page; Supabase Edge Functions (Deno) for the gateway, the worker and the adapters |
| Data | Postgres on Supabase: row rules, the ledger, the vault, and the offices |
| Worker | TypeScript on Node 22, running the team's jobs |
| Tests | Vitest for units; Playwright in real Chromium at desktop and phone sizes; isolated Postgres replicas for the database proofs |
| Cost | About £0 a month: free tiers throughout, with any paid dependency named alongside a free alternative |

<br>

## Run it yourself

You need Node 22 or newer and, for your own data, a Supabase project.

```bash
git clone https://github.com/granterogers/agentic.team.grant
cd agentic.team.grant
npm ci
```

```bash
npm test          # the unit suite
```

```bash
npm run verify    # lint, typecheck, migration ledger, tests and a secret scan
```

The web app is plain files in `web/studio/`. Serve that folder with any static server. Signing in and the data need a Supabase project; [`docs/new-environment.md`](docs/new-environment.md) lists the variables and the first commands.

Deploys and production checks are behind explicit flags, so no command can touch production by accident. The rules are in [`docs/production-access-guard.md`](docs/production-access-guard.md).

<br>

## Read more

| If you want to | Read |
|---|---|
| Understand the design | [`docs/architecture.md`](docs/architecture.md) and [`AI_TEAM_HQ_MASTER_SPEC.md`](AI_TEAM_HQ_MASTER_SPEC.md) |
| See every decision and why it was made | [`docs/adr/`](docs/adr/) |
| See what is wrong right now | [`docs/known-problems.md`](docs/known-problems.md) |
| See what the checks caught | [`docs/defects-fixed.md`](docs/defects-fixed.md) and [`docs/test-evidence/`](docs/test-evidence/) |
| Start a working session on the code | [`docs/HANDOFF.md`](docs/HANDOFF.md) |
| Find your way around everything else | [`docs/README.md`](docs/README.md) |

<details>
<summary><b>How the images on this page are made</b></summary>
<br>

They are captured, not drawn. `scripts/sample/readme-shots.ts` signs in to the Sample Office (fictional data), read only, and photographs each surface at twice the screen's pixel density. It also records the walkthrough (`--tour`), which `scripts/sample/readme-tour-gif.sh` turns into the GIF. `scripts/readme/render-hero.ts` composes the header, the phone row and the social preview from `docs/readme/src/` in the product's own fonts and colours. Run both again after a visual change and this page is current.
</details>

<br>

## Licence

No licence has been chosen yet. Until one is added, all rights are reserved by the author. Please ask before reusing the code.
