# Voice-first onboarding: tech spec

Product behavior: see `PRODUCT.md`. The UI should look like `FE-preview.html`.

## Contents

1. Context
2. Technical choices
3. Proposed changes
4. How each file serves the direction
5. Testing
6. Risks

## 1. Context

- First launch today is invisible: `packages/desktop/src/renderer/onboarding/{index.tsx,machine.ts}` asks main to create a default project, then opens a draft.
- Main side: `src/main/lifecycle/onboarding.ts` + `onboarding-machine.ts`, flag `FIRST_LAUNCH_ONBOARDING_COMPLETE_KEY` in the settings store.
- It mounts inside `AppInterface` in `src/renderer/desktop-app.tsx`; the splash is gated by `src/renderer/startup/machine.ts` (30 s hydration timeout).
- Mic permission (audio only) is already granted in `src/main/windows/security.ts`; voice capture exists in `packages/app/src/voice/` (WebRTC transport via the sidecar's `experimental.voice`).
- Global instructions load in `packages/core/src/config/plugin/instruction.ts` (global `AGENTS.md`, configured `instructions`).

## 2. Technical choices

| Question | Choice | Why |
|---|---|---|
| Where the flow lives | New `setup` phase in the existing renderer onboarding machine: `waiting → setup → finishing → seeding → drafting` | One machine per AGENTS.md; no second overlay racing it |
| Splash | Send `onboarding.settled` when setup first renders | Setup outlasts the 30 s hydration timeout |
| AI interviews and drafting | Sidecar sessions via `ctx.data.session.create/prompt`, tagged in `metadata`, all tools denied, filtered out of session lists | Same API the voice feature uses (`packages/app/src/voice/tools.ts`); user's default model |
| Prompt text | The three prompts copied verbatim into one constants file; only `[BUSINESS NAME]` and `[ONE LINE]` replaced | Spec says use as is |
| Voice | Reuse `packages/app/src/voice/transport.ts` for capture and transcription; typing fallback | No new audio IPC; mic permission already handled |
| Accounts | `@composio/core` in main only; own auth configs with read-only scopes; slug allowlist as a second guard | Key and tokens never reach the renderer |
| Account checks | `OnboardingLookup` takes a structured intent (toolkit, fact, date range), caps items and snippet length | Email text is untrusted input to the interviewer |
| Saving the 5 docs | Markdown files in `<global config>/business-brain/`, loaded as a built-in global instruction source | Config patch has no `instructions` field; avoids overwriting a user's AGENTS.md |
| Resume | Step, answers, session ids and doc drafts in main sqlite (new migration), reached over IPC | AGENTS.md prefers sqlite; renderer-writable settings store is not used |
| Composio key | `COMPOSIO_API_KEY` + auth config ids read once in main from `<userData>/composio.env`, never logged | Never in chat or the repo |

## 3. Proposed changes

- `packages/desktop/src/renderer/onboarding/machine.ts` updated: add `setup` phase and its events; fix draft opening after reveal.
- `packages/desktop/src/renderer/onboarding/setup/machine.ts` created: pure step machine (connect, talk, draft, how, review, upload, done).
- `packages/desktop/src/renderer/onboarding/setup/*.tsx` created: Welcome, Interview, Drafting, Review, Upload screens, full-window blue layer.
- `packages/desktop/src/renderer/onboarding/setup/prompts.ts` created: the three prompts verbatim plus placeholder fill.
- `packages/desktop/src/renderer/onboarding/setup/interview.ts` created: session driver, one question per turn, reads replies after idle.
- `packages/desktop/src/renderer/onboarding/index.tsx` updated: renders setup layer, dispatches settled on first render.
- `packages/desktop/src/shared/ipc-rpc/onboarding.ts` created: RPCs for progress, accounts, lookup, docs save, upload match, mic status.
- `packages/desktop/src/shared/ipc-rpc.ts` updated: add the onboarding group.
- `packages/desktop/src/main/ipc-handlers/onboarding.ts` created, `src/main/ipc.ts` updated: compose handlers.
- `packages/desktop/src/main/onboarding/composio.ts` created: env load, link, status poll with timeout and cancel, disconnect, allowlisted reads.
- `packages/desktop/src/main/onboarding/connect-machine.ts` created: pure per-account connect machine.
- `packages/desktop/src/main/onboarding/documents.ts` created: write the 5 docs, extract text from PDF/Word/text uploads.
- `packages/desktop/src/main/storage/schema.ts` + new migration updated/created: `onboarding_progress` table.
- `packages/desktop/src/main/lifecycle/onboarding{,-machine}.ts` updated: stay pending until setup completes; one window owns setup.
- `packages/core/src/config/plugin/instruction.ts` updated: add `<global.config>/business-brain/*.md` as a global source, watched.
- `packages/app/src/runtime/i18n/en.ts` updated: all setup copy as `desktop.setup.*` keys.
- `packages/app` session list filters updated: hide sessions with onboarding metadata.
- `packages/desktop/package.json` updated: add `@composio/core`.
- Settings entry "Redo business setup" updated in the desktop settings page.

No analytics event registry exists in this repo, so no event files change.

## 4. How each file serves the direction

| File | Contributes |
|---|---|
| `renderer/onboarding/machine.ts`, `setup/machine.ts` | One lifecycle, pure transitions, resumable steps |
| `setup/interview.ts`, `prompts.ts` | Interviews and drafting through sidecar sessions with exact prompt text |
| `main/onboarding/composio.ts`, `connect-machine.ts` | Read-only account access kept in main |
| `ipc-rpc/onboarding.ts`, `ipc-handlers/onboarding.ts` | Typed boundary; renderer never sees keys or tokens |
| `main/onboarding/documents.ts`, `instruction.ts` | Docs saved once, used in every later chat |
| `storage/schema.ts` + migration | Quit-and-resume |

## 5. Testing

- Behavior 1, 6, 7, 21, 24, 26: unit tests on `setup/machine.ts` transitions (table form).
- Behavior 2-5: unit test on `connect-machine.ts` (success, cancel, timeout, retry); IPC table test through raw messages.
- Behavior 8-11, 16: manual run with mic allowed and denied; screenshot of each.
- Behavior 12-13: unit test that `OnboardingLookup` only runs allowlisted read slugs and caps output.
- Behavior 14-15, 17: unit test that prompts match the source text byte for byte after placeholder fill.
- Behavior 18-20: manual: answer a gap by voice, doc updates in place.
- Behavior 22-23: unit test on slot matching with five sample files.
- Behavior 25: unit test on progress save/restore; manual quit mid-interview.
- Behavior 27: manual with network off.
- Behavior 28-29: keyboard-only pass; copy review against the no-jargon and no-course-name rule.
- Instruction loading: core test that files in `business-brain/` appear in a new session's instructions.

## 6. Risks

- The Composio API key is project-wide: anyone holding it can read every connected account. Fine for one machine; shipping to customers needs a small backend that issues per-user sessions.
- The existing voice stack needs an OpenAI voice model; a brand-new user may have none, so typing must always work. **Open question:** which speech service new users get by default.
- Interview sessions use the user's default model; with no provider set up, the flow must ask them to pick one first.
