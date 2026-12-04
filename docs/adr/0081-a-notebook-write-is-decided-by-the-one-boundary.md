# ADR-0081: a notebook write is decided by the one boundary, and a generation always waits for his yes

- Status: accepted, 4 December 2026 (issue #386)
- Migration: none
- Proofs: `tests/handlers/r386-generate-boundary.test.ts`, `tests/handlers/r386-notebook-doors.test.ts` (unit, stub database);
  `scripts/isolated/r386-generate-boundary.ts` and `scripts/isolated/r386-notebook-writes.ts` (extended tier, the real SQL);
  `scripts/isolated/approval-binding.ts` (critical tier) unchanged except that a duty's link now asks instead of refusing

## Context

Run 2 made `app.authorize_effect` (through `mayAct` and `governEffect`) the one place that decides whether an effect may
happen. Three notebook doors still decided outside it or only half through it:

- `notebook.generate`: the yes came from `app.approval_verdict` (0616), a third "approved?" test beside the boundary, and
  the boundary (`mayStart`) was asked only so that it could refuse;
- `notebook.add_source` and `notebook.push_document`: `mayWrite` asked the boundary, but a turn that was not his was refused
  with "it waits for you" and nothing was waiting: no question was raised, so no yes could ever be given.

Grant's rule for generations (0083): *"when it comes to any of the agents deciding to generate anything on the notebook, I
would like manual approval for that."*

## Decision

1. **A generation is decided by `authorize_effect`.** `src/handlers/generate-gate.ts` asks `mayAct` about the tool
   `notebook.write` with the fingerprint `app.approval_fingerprint(project, 'notebook.generate', {kind, instructions,
   notebook})`, the same function the generation question's own fingerprint is computed with. It asks about the running job
   first (a dial set to observe, a switched-off tool or a No that stands refuses there), then looks on the job that asked for
   his yes to exactly that fingerprint.
2. **A generation always waits for his yes.** `mayAct` takes `alwaysAsk`: a `proceed` that is not his yes to this fingerprint
   (from the dial, a standing yes, or "you asked for this") becomes `ask`. It only narrows; the yes is read with the same
   `app.action_answer` the policy reads, so an answer already given is never asked for twice. So a dial set to `act` or a
   standing yes for `notebook.write` does not skip the question, and his own request still asks, as it did before.
3. **His own request is not silenced by an earlier No.** A No is honoured for a turn that is not his (the policy's remembered
   No); his own turn reads as asked for and asks again. Refusals come from the running job's decision only; the asking job is
   consulted for his yes and nothing else.
4. **`app.approval_verdict` stays as a witness that can only refuse.** A job that carries a claim of approval no answered
   question backs, or whose request changed after the yes, is refused in words. It does not cover exactly what the boundary
   covers (it also checks the answerer was a person, which the answering doors enforce instead), so it is kept beside the
   boundary rather than removed. It still accepts a question raised before approvals carried a fingerprint
   (`approved_legacy`), through `mayStart`, for work in flight; that branch can go one release after this one ships.
5. **A link or a document is decided by `governEffect`.** Same fingerprint as `mayWrite` used ({tool, project, material}),
   so a No given before is still the same No. His own turn proceeds as before; a turn that is not his now asks, naming the
   link or the document and the notebook, and his yes starts a child of that job that writes exactly that, once.
   `mayWrite` is removed (no callers).

## Not decided here

A level-3 tool row (`notebook.generate` at level 3) would put rule 2 in the policy table instead of in `alwaysAsk`. It needs
a migration and new registry rows, so it was not done; if it is done, `alwaysAsk` becomes redundant for this door.
