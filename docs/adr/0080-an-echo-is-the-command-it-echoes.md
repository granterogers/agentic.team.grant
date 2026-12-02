# ADR-0080: the same words sent again while the first is going out are that one command

- Status: accepted, 2 December 2026
- Migration: `1130_the_same_words_sent_again_while_the_first_is_going_out_are_one_command`
- Proofs: `scripts/isolated/ux-be/09-echo-is-one-command.sql` and `09-echo-concurrent.ts` (extended tier), and
  `scripts/isolated/e2e-convergence.ts` H1 (critical tier), which is unchanged

## Context

QA item B4-28: a triple press filed three commands and made three to-dos. Release 0.123.0 stopped it in the browser
(`web/studio/chat.js` holds a second identical send while the first is going out). A 3-second server guard in the voice
route was tried and reverted the same day, because it broke H1: "the same words under two DIFFERENT message ids are two
commands". H1 protects a person who means the same words twice.

The owner then approved making the office itself treat the duplicate as one command.

## Decision

The office uses the browser's rule. A plain message from the **same person, office, project and channel ('teamhq' or
'voice')**, with the **same words**, that arrives **within 3 seconds** of one the office **has not yet acknowledged**, is
not filed. It is that earlier command. "Acknowledged" means turned into work: `job_id` and `processed_at` are set by
`app.enqueue_inbound`. This is not a clock comparison, because proofs move `app.now_utc`.

- A BEFORE INSERT trigger on `inbound_commands` (`z9_an_echo_is_the_command_it_echoes`) holds a transaction advisory lock on
  (office, person, channel, project, words). Posts that land together are therefore serialised, and the later ones see the
  first.
- It fires last among the BEFORE triggers and absorbs only a plain message: no job, pairing, callback, compensation or voice
  file. A row carrying any of those is a different act, and its own refusals must run. `office-ownership` refuses A's
  command on B's job, and an earlier draft of this trigger turned that refusal into a silent no-op.
- `say_in_project` files and acknowledges in one transaction, so it has no "going out" moment of its own. It is covered when
  its words echo a typed message that the voice route is still sending.
- An absorbed insert returns no row. `app.echoed_command` gives the caller the command it echoed. The voice route and
  `app.say_in_project` answer with that command, and because `enqueue_inbound` is idempotent they also get its job.

## What stays two commands

- The same words sent again **after** the first was acknowledged. That is H1, and it still passes.
- Another person, another project, or another channel.
- Telegram and Slack, which number their own deliveries.
- Anything more than 3 seconds later.

## Do not

- Do not widen the window or drop the "not yet acknowledged" condition. Either change breaks H1, as the 0.123.0 guard did.
- Do not move the check out of the trigger into a read before the insert. Three concurrent posts would all read before any
  of them wrote. `09-echo-concurrent` fails without the lock.
