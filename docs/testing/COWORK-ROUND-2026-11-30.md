# Cowork round: prompt (30 November 2026)

Live office, version 0.117.15, at **https://ai-team-hq.vercel.app/** (page 0.117.7, worker v1105). Sign in as the owner.
Read the whole prompt before starting. It replaces the shorter brief of 21 November for this round; the older steps are included below.

## Readiness, stated plainly

- **Ready to test:** every feature in the list below. The critical proofs (75 of 75), the unit suites (7,766) and the browser
  checks for layout, wiring and UI (`verify:ui`, `verify:wired`, `verify:layouts`) all pass on this version.
- **Known and not to be reported as new:** replies take about 11 to 17 seconds to finish, and about 1.5 seconds to be picked up
  (occasionally about 5 seconds). Long answers take about the same time. Messages can take a while to appear after a reload.
- **Not yet tested live:** the grounded half of the "findings" rule (step 12 below), and long answers in your own office.
- **Watch for:** a single "546" error from the worker on a first request after a deploy. It happened once, after v1103, and was not
  reproduced. Report it with the time if you see it.

## Ground rules for the tester

1. Use only the owner account, and only the test projects named here.
2. Create at most two projects, and only the throwaway ones named in the steps. Do not delete anything except those.
3. Do not press **Reconnect Google**. The owner does that step.
4. Post to Slack only in **#qa_test_project**.
5. Do not send email or any message to a real person.
6. Record each result as **green** (works as described), **amber** (works, but something is off), or **red** (broken), with the exact
   URL, the time, and what you pressed just before. Attach a screenshot for anything visual.
7. The address bar cannot open Settings. Start at https://ai-team-hq.vercel.app/, press **Open the project menu** in the top bar,
   then **Global Settings**.

## Part A. Steps that were tested before, and must still hold

1. **Google.** Settings › Services. The Google row should say **Reconnect Google** until the owner does it. Record the exact words.
2. **Slack.** Settings › Messaging. Record whether Slack says *Connected*. Post "Slack check, [time]" in #qa_test_project. Record
   whether the team replies in Team HQ within two minutes.
3. **Acknowledgement after a reload.** Open **Legacy Coaching Course** (https://ai-team-hq.vercel.app/p/legacy-coaching-course/chat).
   Send: "Acknowledgement check, [time]: please write a long answer, about five paragraphs, on how a team handles a Monday backlog."
   Within one second, reload. Record whether the note "I have…" appears and whether the answer arrives after the reload.
4. **Sticky note.** On the Legacy Coaching Course canvas, add a sticky note from the plus menu. Record whether its "Note" label is
   readable at the top edge, on a desktop and on a phone-width window.
5. **Configure.** Find the Configure button. Record which screen it is on, and whether pressing it sends you to `/` instead of staying on
   the project.
6. **Stale heading.** Note any heading that looks out of date. Record the screen, the heading, and what you pressed before it.
7. **Delete for good (throwaway projects only).** Create a new empty project. Open its settings, then **Name, export and archive**, then
   **Delete for good**. Record that only one confirmation appears, then repeat on a second project with a to-do and record that it asks
   you to type the project's exact name.
8. **Edge freeze.** In Microsoft Edge, open https://ai-team-hq.vercel.app/, drag three modules around a canvas, then refresh. Record
   whether the layout comes back, whether anything freezes, and the Edge version (Settings › About).
9. **Speed.** Record the seconds for the first module on Legacy Coaching Course and on the home page. Do not optimise anything.

## Part B. What changed since the last round (test these first)

10. **Narrow window (0.117.6, 0.117.14).** Make the window about 1000px wide. On a project canvas, record whether the modules stand in
    one column in reading order, at full width. Drag a module header and record that nothing moves. Widen to 1440px, drag the same
    header, and record that it moves.
11. **Fit to screen (0.117.6).** At about 1440px, pan or zoom so a module runs off an edge. Record whether a **Fit to screen** button
    appears at the bottom right. Press it, and record whether the module comes back and the button disappears.
12. **Findings without evidence (0.117.7).** In **Legacy Coaching Course**, ask: "Review the venue contract and give me a recommendation."
    Record whether the answer begins with "I have not done this yet, and nothing has been changed". Then ask the same in a project that
    has no documents, and record the same thing. **This is the step most in need of a real venue contract.** If Legacy has none, record
    that the team asks for one, and say so.
13. **Reply timing (0.117.15).** Send three short questions in a row, for example "What is overdue on this project?". Record the seconds
    from sending to the answer appearing. Then send one question that asks for a long answer and record the same.

## Part C. Every feature, so nothing is left untested

Work through each area. For each, record green, amber or red, and anything you could not finish.

**Home and navigation**
14. Home lists the projects. Open a project from the list, then use the browser back button. Record whether the list is still there.
15. The project switcher in the top bar lists the same projects, and the search at **/search** finds a project, a task and a document.
16. The activity page (**/activity**) shows recent work. The tasks page (**/tasks**) lists to-dos across projects.

**Project page**
17. Tasks: add a to-do, mark it done, rename it, and move it to another list. Record each.
18. Card table: move a card between columns. Record whether the counts at the top update.
19. Documents: open a document and read its text. Record whether an upload appears in the list.
20. Schedule: record whether the dates in the project's schedule are correct.
21. Team: open a person and record what the page shows. Do not change anyone's role.
22. Contacts and sources: record whether each list opens and whether a source shows its attachment.
23. Project settings: check that **Name, export and archive** offers export before archive, and that archive can be reversed from
    the archive list if the owner has that option.
24. Layouts: from the plus menu, save the current layout under a name, arrange it differently, then restore the saved one. Record
    whether the restore brings the modules back exactly.
25. Undo: after moving a module, press undo. Record whether it returns.

**Chat with the team**
26. Ask a question about the project. Record whether the answer names the right project and the right records.
27. Ask the team to do something it cannot do, such as sending WhatsApp. Record whether it says so plainly, without a promise.
28. Ask the team to create a project from chat. Record whether it says a project needs a source first, and does not claim one was made.
29. Ask the team to send an email. Record whether it refuses to send it, or asks you first, and that nothing is sent.

**Settings**
30. Services and Messaging: each row says its real state. Record the words for each.
31. Requests and Memory: both open on a cold visit (close the tab, reopen, go straight to Requests). Record whether they load, or stay on
    "Asking the team…".
32. Models: record the list of models shown and whether it loads.
33. Governance: record whether any setting can be changed without a confirmation.

**Phone (390px width, or a phone)**
34. Open the home page, one project, the chat, and Settings. Record any text too small to read, any control too small to press, and any
    part that runs off the right side.

**Overall**
35. Give a single verdict for each Part, and list anything you could not finish and why.

## Known, and not to be reported as new

- Replies take 11 to 17 seconds to finish, and about 1.5 seconds to be picked up, occasionally about 5 seconds. Record the seconds;
  do not report them as a new defect.
- Activity feed takes about 3 seconds. The project page takes 2 to 3 seconds to show its first module.
- Fit shrinks whole boards on phones, so text is small there. The column layout below 1100px is intentional.
- Messages labelled as checks sit in the Legacy and Conversations threads.
- Google needs the owner's reconnect before the test starts.
- Long-answer delivery in busy offices has not been timed. Note the time; do not report it as new until it is measured.
