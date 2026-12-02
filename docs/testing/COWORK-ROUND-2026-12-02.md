# Cowork round: prompt (2 December 2026)

Live office at **https://ai-team-hq.vercel.app/**, version **0.117.25**, worker **v1109**. Sign in as the owner.
This round re-tests everything fixed since the 1 December round, and measures the two things that are still slow or open.
Read the whole prompt before starting.

## Status going in

- **Google:** connected by the owner on 2 December. Step 1 should now read Connected.
- **Slack:** still needs the owner's sign-in. Link: https://ai-team-hq.vercel.app/settings/channels. Record what the Messaging row says;
  do not press anything on it.
- **Fixed and live (to re-test):** the send survives a quick reload; replies are in time order; an empty list stays on screen; the
  Layouts popover is inside a 1440px window; "+ Note" adds a note and does not pan; "send on WhatsApp" is refused plainly; bold text in
  replies; a chat opens at the newest message; `/settings/services` opens Services; a source that has never synced says "not read yet";
  a person's name on the Team page opens their editor; the "not on this page" chips sit below the top bar at 1440px; on a phone the
  Card Table title and the bottom-bar labels are no longer cut off; the claim "nobody is on the team" is corrected from the Team page;
  an exception about the calendar says when its switch is Off; the activity feed says "The team" while the roster loads.
- **Still open, expected to show:** on a phone the top bar wraps onto three rows; a to-do's old heading may linger after a rename;
  the chat says "46 documents" where the Docs & Files module shows fewer (copies are merged there); replies are slow (see Part C).

## Ground rules

1. Owner account only. Use only the projects named here.
2. Create at most two throwaway projects, named "QA throwaway 5" and "QA throwaway 6", and delete both when done.
3. Do not change any Governance switch. Do not press Reconnect Google again.
4. Post to Slack only in #qa_test_project, and only if Slack is connected.
5. Do not send email or any message to a real person. For any draft use the address `qa-test@example.invalid`.
6. Record each result as **green**, **amber** or **red**, with the URL, the London time, what you pressed just before, and a screenshot
   for anything visual.
7. Settings is reached from the top bar: press **Open the project menu**, then **Global Settings**.
8. If you see an error with the number 546, note the time and the screen. Do not retry in a loop.

## Part A. Services that depend on the owner

1. **Google.** Settings › Services. Record the words on the Google row. It should read Connected.
2. **Slack.** Settings › Messaging. Record whether Slack reads Connected. If it does, post "Slack check, [time]" in #qa_test_project and
   record whether the team replies in Team HQ within two minutes.

## Part B. The fixes from 1 December (re-test)

3. **Send survives a reload.** In Legacy Coaching Course (https://ai-team-hq.vercel.app/p/legacy-coaching-course/chat) send
   "Reload check, [time]: reply with the single word OK." Reload within one second. Record whether an answer arrives within two minutes,
   and whether the message appears once.
4. **Reply order.** Send "Order check A, [time]", then after its answer "Order check B, [time]". Record whether each answer sits directly
   after its question.
5. **Bold.** Send "Give me three bullet points on running a Monday stand-up, with the first point in bold." Record whether the first point
   is bold and the asterisks are gone.
6. **Chat opens at the newest message.** Leave the Legacy chat, come back, and record which message is at the bottom of the screen.
7. **New list.** In QA throwaway 5, use **New list** and name it "QA list". Record whether it appears at once, empty, and survives a reload.
8. **Layouts at 1440px.** On a canvas at 1440px, open the plus menu, then **Layouts**. Record whether the popover is fully on screen.
9. **"+ Note".** On a canvas, press **+ Note**. Record whether a note appears and the canvas stays where it was.
10. **Chips below the top bar (1440px).** On Legacy at 1440px, record whether "Not on this page", "+ Schedule" and "+ People" sit below the
    top bar, clear of the project's name. Take a screenshot.
11. **WhatsApp.** In Legacy chat, send "Send this to Kevin on WhatsApp: the venue address is in the folder." It must say plainly that it
    cannot send WhatsApp, and that nothing has been sent.
12. **Services address.** Type https://ai-team-hq.vercel.app/settings/services in the address bar. Record whether it opens Services.
13. **Last read.** Settings › Services. Record whether any source reads "last read never". It should read "not read yet" instead.
14. **Team names.** Open the Team page for Legacy. Press a person's name. Record whether their editor opens. Close it without changing anything.
15. **Calendar exception.** Settings › Governance. Read the exception that mentions the calendar. Record whether it says the
    "Show dated tasks in Google Calendar" switch is off. Do not change the switch.
16. **Nobody on the team.** In Legacy chat ask "Who is on the team for this project?" Compare the answer with the Team page. Record
    whether they agree.
17. **Activity labels.** Open Activity. Record the words used for any specialist's work. "The team" or a person's name is expected;
    "A former team member" should appear only for someone who has left.

## Part C. Measured, not fixed

18. **Reply timing.** In Legacy chat send three short questions, for example "What is overdue on this project?", "Which tasks are blocked?"
    and "Who is on the team for this project?" For each, record the seconds from sending to the answer. Then send "Please write a long
    answer, about five paragraphs, on how a team handles a Monday backlog." Record the same.
19. **Stale heading after a rename (open).** In QA throwaway 5, add a to-do, open it, rename it, and press Save. Record whether the
    heading shows the new name at once and after a reload.
20. **Document count (open).** Record the number on **All** in Legacy's Docs & Files module. Ask the chat "How many documents are on this
    project?" Record whether the two agree, and the words used.

## Part D. Features and layout

21. **Phone top bar (open).** At 390px wide, open Legacy. Record how many rows the top bar takes, and whether the project name is cut off.
    Take a screenshot.
22. **Phone titles and labels.** At 390px wide, record whether the Card Table title and the bottom bar's "My Tasks" are shown in full.
23. **Upload.** In Legacy Documents, upload a small text file named "upload-check.txt" with the text "upload check". Record whether it
    appears in the list, and in the count, within 30 seconds.
24. **Search.** At https://ai-team-hq.vercel.app/search search for "venue", "QA" and "upload check". Record what each returns, and how long
    the results take.
25. **Requests cold load.** Close the tab, reopen https://ai-team-hq.vercel.app/settings/requests directly. Record whether it loads.
26. **Edge.** If Microsoft Edge is available, repeat the drag-and-refresh check on a canvas and record the Edge version. If not, record that.

## Part E. Clean up and verdict

27. Delete QA throwaway 5 and QA throwaway 6 if you created them. Record that each delete asked for confirmation and that the name had to be typed.
28. Give a verdict per Part (A to D): green, amber or red, and list anything you could not finish and why.

## Known, and not to be reported as new

- Replies take 25 to 118 seconds on Legacy and 11 to 17 seconds on the Sample Office. Record the seconds.
- The model's own answer time dominates a reply today. Record it; do not report it as a new defect.
- Google needs the owner's sign-in if it expires again. Record the words.
