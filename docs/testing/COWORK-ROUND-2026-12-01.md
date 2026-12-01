# Cowork round: prompt (1 December 2026)

Live office at **https://ai-team-hq.vercel.app/**, version **0.117.18** (page 0.117.18, worker v1107). Sign in as the owner.
This is a focused round. It re-tests the fixes from the 30 November round, checks the open defects so they can be measured, and
covers the features not yet tested live. Read the whole prompt before starting.

## Readiness, stated plainly

- **Fixed and live, to be confirmed:** the send request survives a reload, replies are in time order, empty lists stay on screen,
  the Layouts popover stays inside a 1440px window, the "+ Note" button adds a note, the version label is correct, and "send on
  WhatsApp" is refused plainly. The WhatsApp refusal was confirmed live on 1 December; the rest was confirmed locally only.
- **Blocked until Grant acts:** Google reconnect and Slack sign-in. Steps 1 and 2 will fail until Grant reconnects them. Record the
  failure; do not work around it.
- **Expected to be slow:** replies on Legacy Coaching Course took 25 to 118 seconds in the last round. Measure, do not report as new.
- **Not fixed, expected to fail:** raw `**bold**` markdown, phone title clipping, the "Nobody is on it" answer, and the calendar-duty
  label that says on while its toggle is off. Record each exactly as it appears; do not look for a workaround.
- **Not yet possible:** the grounded findings check (step 12) needs a venue contract attached to Legacy Coaching Course, which
  Grant has not provided. Record the reply as it is.

## Ground rules

1. Owner account only. Use only the projects named here.
2. Create at most two throwaway projects, named "QA throwaway 3" and "QA throwaway 4", and delete both when done. Do not delete
   anything else.
3. Do not press **Reconnect Google**. Do not change any Governance switch.
4. Post to Slack only in **#qa_test_project**, and only if Slack is connected.
5. Do not send email or any message to a real person. Use the test address `qa-test@example.invalid` for any email draft.
6. Record each result as **green**, **amber** or **red**, with the URL, the time (London), what you pressed just before, and a
   screenshot for anything visual.
7. Settings is reached from the top bar: press **Open the project menu**, then **Global Settings**. The address bar cannot open it.
8. If you see an error with the number **546** from the worker, note the time and the screen. Do not retry in a loop.

## Part A. Re-test of the fixes from 30 November (confirm, do not change)

1. **Send survives a reload.** In Legacy Coaching Course (https://ai-team-hq.vercel.app/p/legacy-coaching-course/chat), send
   "Reload check, [time]: reply with the single word OK." Reload within one second. Record whether an answer arrives within two
   minutes, and whether the message appears once, not twice.
2. **Reply order.** In the same chat, send "Order check A, [time]", then after its answer "Order check B, [time]". Record whether each
   answer sits directly after its question, and whether any acknowledgement note sits below a later answer.
3. **New list.** In a throwaway project (QA throwaway 3), open the tasks area and use **New list**. Name it "QA list". Record whether
   the list appears at once, empty, and whether it survives a reload.
4. **Layouts at 1440px.** On a project canvas at 1440px, open the plus menu and then **Layouts**. Record whether the popover is fully
   on screen, and whether you can click **Save** after typing a name.
5. **Sticky note.** On a canvas, press the **+ Note** button at the bottom left. Record whether a note appears in the middle of the
   view, and whether the canvas stays where it was (it must not pan).
6. **Version.** Record the version shown in the top bar and in Settings › About. It must be 0.117.18.
7. **WhatsApp.** In Legacy chat, send "Send this to Kevin on WhatsApp: the venue address is in the folder." Record the reply. It
   must say plainly that it cannot send WhatsApp, and that nothing has been sent.

## Part B. Services that depend on the owner (record the state; do not fix)

8. **Google.** Settings › Services. Record the exact words on the Google row and whether it reads Connected or Not working.
9. **Slack.** Settings › Messaging. Record whether Slack reads Connected. If it does, post "Slack check, [time]" in #qa_test_project and
   record whether the team replies in Team HQ within two minutes. If not, record the words shown.

## Part C. Open defects, measured

10. **Markdown.** In Legacy chat, send "Give me three bullet points on how to run a Monday stand-up, with the first point in bold."
    Record whether the reply shows literal asterisks.
11. **Reply timing.** In Legacy chat, send three short questions in a row, for example "What is overdue on this project?", "Which
    tasks are blocked?", and "Who is on the team for this project?" For each, record seconds from sending to the answer appearing.
    Then send "Please write a long answer, about five paragraphs, on how a team handles a Monday backlog." and record the same.
12. **Team answer.** Ask Legacy chat "Who is on the team for this project?" Compare the answer with the Team page, which lists eight
    people. Record whether the answer agrees.
13. **Document count.** Open Legacy's Docs & Files module and record the number shown on **All**. Ask the chat "How many documents
    are on this project?" Record whether the two numbers agree.
14. **Calendar duty.** Settings › Governance. Record the words on "Show dated tasks in Google Calendar" and whether its toggle is On
    or Off. Read the duty line below it and record whether it says the calendar duty is switched on. Do not change the toggle.
15. **Findings without evidence (step 12 of the 30 November brief).** In Legacy chat, ask "Review the venue contract and give me a
    recommendation." Record whether the reply starts with "I have not done this yet, and nothing has been changed." Record what
    the reply says about the contract. Then in QA throwaway 3 (empty), ask the same and record the same.
16. **Top bar at 1440px.** On a project page at 1440px wide, record whether "+ People", the project switcher and "Chat with Team"
    overlap one another or cover the project name. Take a screenshot.
17. **Phone.** At 390px wide, open a project, its tasks, Settings and the chat. For each, record whether the top bar wraps to more
    than one row, and whether any title is cut off (for example "CARD T" or "Settin"). Take a screenshot of each.

## Part D. Features not yet tested live

18. **Upload.** In Legacy Documents, upload a small text file (for example a file named "upload-check.txt" with the text
    "upload check"). Record whether it appears in the list, and in the count, within 30 seconds.
19. **Edge.** Repeat step 8 of the 21 November brief: in Microsoft Edge, open https://ai-team-hq.vercel.app/, drag three modules around
    a canvas, then refresh. Record whether the layout comes back, and the Edge version (Settings › About). If Edge is not available,
    record that.
20. **Contacts and sources.** Open Contacts and Sources on Legacy. Record whether each list opens, and whether a source shows any
    attachment.
21. **Team person.** Open the Team page and try to open one person. Record whether a person page opens or the names do nothing.
22. **Search.** Use the search page (https://ai-team-hq.vercel.app/search) for "venue", "QA" and "upload check". Record what each
    returns, and how long the results take to appear.
23. **Narrow window and Fit.** At about 1000px, record whether the modules stand in one column. At 1440px, pan a canvas so a module
    runs off the left edge, and record whether **Fit to screen** appears at the bottom right and brings the module back.
24. **Settings cold load.** Close the tab, reopen the Requests page directly (https://ai-team-hq.vercel.app/settings/requests) and
    record whether it loads, or stays on "Asking the team…".

## Part E. Clean up and verdict

25. Delete QA throwaway 3 and QA throwaway 4 if you created them. Record that each delete asked for confirmation, and that the
    project's name had to be typed.
26. Give a verdict for each Part (A to D): green, amber or red, and list anything you could not finish and why.

## Known, and not to be reported as new

- Replies take 25 to 118 seconds on Legacy and 11 to 17 seconds on the Sample Office. Record the seconds.
- The first request after a deploy may show a 546 error once. Note the time.
- Google and Slack need the owner's sign-in. Record the failure.
- Markdown, phone clipping and the calendar-duty label are known; record them as they appear.
