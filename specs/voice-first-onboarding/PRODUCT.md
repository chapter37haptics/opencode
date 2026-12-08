# Voice-first onboarding

Issue: https://github.com/chapter37haptics/opencode/issues/1
Preview: specs/voice-first-onboarding/FE-preview.html

## Summary

On first launch, a small business owner talks through their business instead of filling forms. They finish with five "business brain" documents the assistant reads in every later chat.

## Behavior

1. First launch opens a full-window welcome on a Facebook-blue background, never white.
2. Welcome lists six accounts: Gmail, Outlook, Google Calendar, Outlook Calendar, Google Drive, OneDrive.
3. Each account says "read-only" and connects through a browser sign-in.
4. A connected account shows a check; a failed or cancelled sign-in shows "Try again".
5. Connecting is optional; the owner can continue with zero accounts.
6. Two ways forward: "Start talking" and "I already have my documents".
7. "Start talking" first asks the business name, then runs the business interview.
8. The interview asks one question at a time, about ten in total.
9. The owner answers by voice; a "Type instead" link is always visible.
10. While recording, a live level meter and a "Done talking" button show.
11. Microphone denied or missing switches to typing, with a short plain explanation.
12. When an answer matches connected data, a green "This fits" note cites the source.
13. When an answer conflicts, a "Let's double-check" note shows and the AI asks about it.
14. After "Brain dump complete", four documents draft automatically with a progress list.
15. Drafted: Brand context, Voice and tone, Current priorities, AI instruction guide.
16. The how-you-work interview follows, same voice screen, about twelve questions.
17. It produces the fifth document, How I work.
18. Review shows all five documents, each with its count of gaps.
19. Each [ASK ME] or [CHECK] gap has a mic button to answer it by voice.
20. Answering a gap updates that document in place; the owner can also edit text.
21. "I already have my documents" opens an upload screen with five slots.
22. Dropped files (PDF, Word, text, Markdown) are matched to a slot automatically.
23. A wrong match can be moved to another slot; an empty slot can be filled by talking.
24. "Finish" saves the documents and opens the normal app with a new chat ready.
25. Quitting mid-way resumes at the same step on next launch, answers kept.
26. A "Skip setup for now" link on every screen opens the app; setup stays reachable in Settings.
27. Offline or AI errors show "Something went wrong, try again" and keep all answers.
28. Every control works by keyboard; voice buttons have spoken labels for screen readers.
29. Copy is plain and friendly; no technical words, no course names, no "I'm your AI helper".

User story: as a busy owner, I talk about my business for twenty minutes and get an assistant that already knows it.

## Worth tracking

- Accounts connected, by type, and accounts that failed to connect.
- Path chosen: talk or upload.
- Interview finished, abandoned, or switched to typing.
- Gaps answered on review, and gaps left open at finish.
- Setup finished or skipped.

**Open question:** which speech-to-text service to use (Electron has no free built-in one).

**Not changing:** existing users never see this; the app, chats and settings work as today.
