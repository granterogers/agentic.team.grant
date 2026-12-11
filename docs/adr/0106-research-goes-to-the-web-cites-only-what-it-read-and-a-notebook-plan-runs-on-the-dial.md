# ADR-0106: research goes to the web, cites only what it read, and a notebook plan runs on the dial

- Status: accepted, 11 December 2026
- Origin: the live agent-work test of 11 December 2026, bugs 1 to 6
- Code: `src/agents/actions.ts` (`outsideResearch`, `negatedAt`), `src/agents/source-claims.ts`,
  `src/agents/already.ts` (`sameKindWork`), `src/agents/research-question.ts`, `src/artifacts/research-material.ts`,
  `src/agents/plan.ts` (`new_notebook`, `push_document`, `bring_back`, `runsOnTheDial`), `src/handlers/instruction.ts`,
  `src/handlers/plan.ts`, `src/handlers/artifact.ts`, `src/handlers/synthesise.ts`, `src/simulation/evaluate.ts`
- Proofs: `scripts/isolated/live-1211-research-door.ts`, `scripts/isolated/live-1211-notebook-plan.ts` (extended tier),
  and `tests/**/live-1211-*.test.ts`

## Context

Grant asked agents to research a subject for a project, write it up, and bring the results back into the dashboard. In
the live test, a request about the outside world was answered by the team from memory, with invented citations. "Search
the web for that" was then suppressed as a repeat, and "write that up" was refused. "audio-free" was read as a request
for audio. The NotebookLM plan left out the notebook it would generate into, and it asked for a go-ahead in a project
whose dial was set to act.

## Decision

1. **Research about the outside world goes to the web.** A research request that asks for sources, or for current
   facts about a market or "out there", is `web.research`. Research into our own material (our documents, the brief,
   what a named colleague found) is not. When the web takes a request, the team is not convened for it.
2. **A citation is said only when the turn read it.** A source named in a reply (a bracketed report, "according to
   X", "X's 2023 survey") that matches nothing the turn read is taken out. One sentence then says so. This runs last,
   in code, in the instruction reply and in the synthesis relay. The simulation scores it as the hard failure
   `invented_source`.
3. **A web search is a repeat only of a web search.** A request that names the web is never suppressed as a repeat. A
   request the web door takes is matched only against web searches, and a finished one counts only if it kept
   sources. Every other request is matched against all the conversation's work, as before (a repeated team or document
   request is still answered from its result).
4. **A negated kind is not asked for.** "audio-free", "no audio" and "without audio" never queue audio.
5. **A web search's kept pages are project material.** They are documents, each with its address. "Write that up"
   after a search hands the report that search's pages. Unsourced chat is still not material, and a file written from
   it is refused as before.
6. **A notebook plan makes its notebook, and the dial decides whether it waits.**
   - "Create a notebook for this project ..." is a `new_notebook` step, placed first. "From the briefing" becomes a
     `push_document` step, and "bring it back" is named in the say-back.
   - A plan made only of the steps in `runsOnTheDial` is started at once when two things are true: the project's dial is
     `act`, and the turn is a person's own (`app.person_provenance`). The executor checks both again in the database.
     It treats a `by_dial` claim in the payload as a claim, not as evidence.
   - A plan that decides which project the work is for, or attaches something, always asks.
   - **Generation still always asks** (0083). Neither the dial nor the plan can skip that. A pushed document or an
     added source goes through its own `governEffect`.

## Consequences

- Do not route outside-world research back to the team, strip only unknown citations by hand, or hold every plan for a
  go-ahead. Each of these reverses a fix from the live test, and the proofs go red if any of them is reversed.
- The citation reader is heuristic: a source it cannot recognise is passed through. The honest sentence it adds is
  also the cue to ask for a web search.
