/**
 * Files under scripts/isolated/ that are NOT proofs: the libraries, fixtures, emulators, schema and setup scripts the
 * proofs are built from. Listed so that a new file in that folder which is neither a proof nor a helper fails
 * tests/gate/registry.test.ts: that failure is the point, it is how a proof stops living outside every gate.
 *
 * Entries are the file's path under scripts/isolated/ without its extension, or `dir/*` for a whole directory.
 */
export const HELPERS: readonly { readonly stem: string; readonly role: string }[] = [
  {
    stem: 'artifact-correspondence-path',
    role: 'NOT a gate: drives the real artifact handler for a correspondence summary and reaches the store step, which the production guard refuses on the replica (no storage); run by hand, 5 of 5 by hand as recorded in the register (TM-048)',
  },
  {
    stem: 'activity-ledger-perf',
    role: 'NOT a gate: measures what the unified activity ledger costs (read latency against history, write cost, concurrency, footprint) and reports; run by hand with a job count',
  },
  {
    stem: 'activity-ledger-sabotage',
    role: 'NOT a proof: breaks each protection of the unified activity ledger on a copy and requires the named proof to go red, then runs the unmodified control; run by hand (about 15 minutes)',
  },
  {
    stem: 'activity-migration-rehearsal',
    role: 'NOT a gate: rehearses the ledger deployment failure modes (a failing migration, an interrupted concurrent index build, a transaction-wrapped connection) on a clone with only 1060 applied; run by hand through its .sh wrapper',
  },
  {
    stem: 'activity-read-concurrency',
    role: 'NOT a gate: p50 and p95 of the newest page, a diagnostic page and a sparse filter for one reader and for several at once, on a database activity-ledger-perf has seeded; reports and asserts shape only',
  },
  {
    stem: 'activity-mixed-version',
    role: "NOT a gate: the new worker's ledger writers over a schema WITHOUT the ledger (a deploy ordering mistake); run by hand on a clone of a replica built from main",
  },
  {
    stem: 'activity-ui-browser',
    role: 'NOT a gate: draws the Activity screen from genuine ledger rows through the real gateway in a real browser at 1440, 390 and 320; run by hand through its .sh wrapper (about 4 minutes)',
  },
  {
    stem: 'activity-ui-seed',
    role: 'the genuine ledger records activity-ui-browser draws (written to the owning tables and through the ledger writers); not a proof',
  },
  {
    stem: 'activity-ux-browser',
    role: 'NOT a gate: the Activity UX (timeline, filters, Needs attention, details, related activity) in a real browser through the real gateway at 1440, 768, 390 and 320 with two signed-in offices; run by hand through its .sh wrapper (about 7 minutes); --baseline photographs the page before a change',
  },
  {
    stem: 'activity-ux-checks',
    role: 'the assertions activity-ux-browser runs (compared with the gateway answer and the database); not a proof on its own',
  },
  {
    stem: 'capacity-bloat-model',
    role: 'NOT a gate: applies the recorded production update churn to a copy of the real jobs table on a replica and reports how large it gets and what a rewrite (VACUUM FULL) returns, so the size of the optimisation is a measured shape and not a guess; run by hand',
  },
  {
    stem: 'activity-scale-seed',
    role: 'the busy history copied set-based into unrelated offices for the cross-office read-cost proof (disposable replica only, triggers and keys bypassed); not a proof',
  },
  {
    stem: 'activity-ux-seed',
    role: 'the genuine multi-day, mixed-actor records activity-ux-browser draws (jobs, approvals, deliveries, native and external events; backdated in a disposable replica only); not a proof',
  },
  {
    stem: 'guard',
    role: 'the connection every proof uses and the refusal that keeps it isolated (marker table, local socket)',
  },
  {
    stem: 'reference/dequeue.efficiency-1030',
    role: "frozen text: efficiency's unapplied 1030 as written, the CONTROL dequeue-reconciled installs in a scratch schema to show the conflict with 1044 is real; never applied",
  },
  {
    stem: 'stress-browser',
    role: 'realistic synthetic data volumes in a real browser through the real gateway code on the replica (needs chromium and takes minutes; run by hand with a replica database name, see its header)',
  },
  {
    stem: 'populated-acceptance',
    role: 'populated-state acceptance for the dashboard polish (to-do chips, contact cards, activity filters, calendar shapes, document thumbnails) in a real browser through the real gateway code on the replica; needs chromium and a few minutes; run by hand with a replica database name',
  },
  {
    stem: 'icons-on-replica',
    role: 'check:icons asked of the isolated replica (production-free): every icon_defaults row names a drawable mark; run by hand with a replica database name',
  },
  {
    stem: 'fixtures-approvals',
    role: 'fixtures: a real turn, a shown question, the door application name',
  },
  {
    stem: 'fixtures-jobs',
    role: 'fixtures: the office and project columns a hand-built job or command needs',
  },
  { stem: 'real-telegram', role: 'fixtures: a Telegram turn as the production adapter writes it' },
  {
    stem: 'project-has-material',
    role: 'fixtures: one document in play in a project, so a file request passes the B3-21 nothing-to-write-from guard',
  },
  {
    stem: 'real-model-acceptance',
    role: 'NOT a proof: the controlled real-model run (a real provider, a few cents, answers vary); it reports deterministic and model-dependent lines separately and is read by a person, so it is never a gate',
  },
  {
    stem: 'shown',
    role: 'fixture: a question that reached him (superseded by fixtures-approvals markShown)',
  },
  { stem: 'telegram-door', role: 'emulator: the Telegram webhook door' },
  { stem: 'voice-door', role: 'emulator: the voice door' },
  {
    stem: 'edge-emulator',
    role: 'emulator: runs the real edge functions in Node with every non-replica URL refused',
  },
  { stem: 'storage-emulator', role: 'emulator: the Storage endpoints the backup code calls' },
  { stem: 'office-ownership-lib', role: 'library of the P2 attack suite' },
  { stem: 'p3-app-lib', role: 'library of the P3 application attack suite' },
  { stem: 'p3-cases/*', role: 'the case files p3-app-attack runs in name order' },
  { stem: 'policy-lib', role: 'library of the seven policy proofs' },
  {
    stem: 'replica',
    role: "builds the replica databases base / pre / post from this repository's migrations",
  },
  {
    stem: 'p2-attack',
    role: 'setup: clones the candidate into a p2_attack_* database (the name the attack suite demands)',
  },
  { stem: 'p3-attack', role: 'setup: clones the candidate into a p3_attack_* database' },
  {
    stem: 'platform',
    role: 'the platform schemas the replica needs (auth, vault, storage, cron stand-ins)',
  },
  {
    stem: 'extensions/*',
    role: 'stand-ins for pg_cron and pg_net, copied into the server by replica.sh',
  },
  { stem: 'recovery-matrix.sql', role: 'recovery-matrix fixture' },
  { stem: 'recovery-matrix-run.sql', role: 'recovery-matrix driver' },
  {
    stem: 'restore-probe-schema',
    role: 'probe tables the typed restore proof builds to make each claim falsifiable',
  },
  { stem: 'schema-fingerprint', role: 'the catalogue fingerprint query replay-parity compares' },
  {
    stem: 'fresh-replay',
    role: 'the replay ENGINE replay-parity drives (an empty database in, every migration replayed with the committed tolerances)',
  },
  {
    stem: 'dump-memory-probe',
    role: 'one table dumped in a fresh process, called by backup-restore-typed',
  },
  { stem: 'run-all', role: 'the old runner, now a shim that calls the gate runner' },
  {
    stem: 'suite-clone',
    role: 'makes a seeded replica clone a verification suite runs on (SUITE_REPLICA, #403)',
  },
  {
    stem: 'suite-seed',
    role: 'the seed suite-clone applies: real-looking projects in the operator office, on a marked replica only (#403)',
  },
  {
    stem: 'quarantine/README',
    role: 'why each quarantined proof is quarantined, and what replaced it',
  },
]
