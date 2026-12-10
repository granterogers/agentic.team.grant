# ADR-0100: The fan-in judges each specialist's answer and says a disagreement, in code

- Status: Accepted
- Date: 10 December 2026
- Release: not released yet (no version bump in this change)
- Gap closed: `docs/testing/capability-coverage.md`, "Routing and delegation": "Specialist DISAGREEMENT and poor
  specialist output are not exercised."

## Context

A request that needs more than one specialist (#319) is fanned out: the lead answers, each further specialist gets a
child job, and `office.synthesise` (`src/handlers/synthesise.ts`) waits for those branches and writes the one reply the
person sees. One branch is relayed verbatim; two or more are drawn together by a model, with one check after it
(`namedWithoutEvidence`, #233).

Driving the handler with poor output and with disagreement found that it trusted every branch output as an answer, and
left honesty about what was missing and what conflicted to the model:

- An empty answer was relayed as "Oliver looked at this and came back with:" followed by nothing.
- "I can't help with that", working notes (`s4:draft.create`), an answer about another project or about another subject
  were relayed as the specialist's finding.
- One good branch beside one that failed (a provider timeout, an action claim the coherence gate refused until its
  attempts ran out) was relayed alone, and the failed part was never mentioned.
- The failed branch's purpose ("what growth-director makes of it") went into the prompt, so a model that repeated it
  tripped `namedWithoutEvidence`, and the whole answer, the good parts included, was withheld.
- Disagreement reached the person only if the model chose to say so. Nothing checked that both sides survived, or that a
  figure in the answer was one somebody gave, so "about £5,250" from £4,000 and £6,500 would go out.
- A colleague who contradicted the lead's own first reply arrived as a second message that quietly disagreed.
- A provider error in the synthesis threw, so the good answers waited on a retry that could fail them all. With no model,
  the reply said only that the answers were "on the job, unsummarised".

## Decision

Everything that must be true of the reply is decided in code (`src/agents/team-answers.ts`, pure). The model is asked
only for what a model can do: put several good answers into one.

1. **Each branch output is judged** (`poorAnswer`): empty, refusal, working notes, another project, off-topic. A poor
   answer is left out, and the reply names who and why. A failed, cancelled or unfinished branch is named the same way.
   The sentences are composed from rows (`missingSentence`); the model never sees a missing colleague.
2. **Disagreement is found** (`conflictsBetween`): a yes and a no on whether the thing can go ahead, or two figures of the
   same kind (money, percent, date, count) for the same subject word, between two branches or between a branch and the
   lead's first reply.
3. **It is said, not settled** (`conflictSentence`): who said what, quoted, and which to go on. The only basis is the
   office's own evidence label: `verified` (rests on records read) beats `inferred` beats `speculative`. With equal
   labels nothing is picked and nothing is split, and the reply says it needs checking at the source. The output's
   `contradictions` column carries both positions (§16).
4. **The drawn-together answer is checked** (`synthesisProblem`): for each disagreement both
   names, every figure each side gave and a word that says they disagree; no figure that no colleague gave; no working
   notes; no claim of an action no colleague reported. A model answer that fails, a provider error and a missing model all
   give the same result: each good answer verbatim and attributed, conflicts said first, the missing said last. No retry.
   It does NOT require every colleague to be named: "Together they find …" is a good answer, and refusing it sent every
   colleague's words unsummarised (found by the critical proof message-ordering at merge, 10 December 2026). Do not add
   that rule back; names are required only for the two sides of a disagreement.
5. The prompt (`BRIEF`) asks for the same, so a good model answer usually passes; it is a request, never the guarantee.

## Consequences

- The person never receives poor content as an answer, always receives the good parts, and is told whose part is missing
  and why. A disagreement is never dropped or averaged.
- A model answer the checks refuse costs prose, not findings: the relay is longer and plainer.
- The detectors are deliberately conservative and lexical. A false "poor" leaves a good answer out (it stays on the
  branch job); a false "disagree" puts a wrong "do not agree" in front of the person. Both are guarded by controls in
  `tests/agents/team-answers.test.ts`. Known limits: a figure conflict needs a shared subject word ("venue"), so two
  colleagues giving different budgets in differently worded sentences can be missed; a yes/no needs one of the verdict
  phrases; off-topic needs twelve content words and a question with two.
- Do not move these checks into the prompt, and do not let a refused synthesis withhold the whole answer again: both
  were the defects this record closes.

## Proof

- `tests/agents/team-answers.test.ts`: the pure detectors, each positive beside a control.
- `tests/handlers/specialist-answers.test.ts`: the real handler with a stand-in database and a fake provider. Run against
  the original handler, 17 of its 19 tests are red (the two that pass are controls).
- `scripts/isolated/specialist-answers.ts` (extended tier, `specialist-answers`): the real worker on a replica. A timeout
  and a fabricated action claim end `failed` within their attempts (4 runs of 5), a refusal completes and is named, a
  side-picking synthesis is replaced by the disagreement in plain words, a colleague who contradicts the lead's reply is
  said to, and a good synthesis goes out as written. It found one more defect, fixed here: a relay that replaced a
  refused synthesis named the model but claimed `deterministic_retrieval`, so the output insert refused the whole answer.
