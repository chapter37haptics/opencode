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

These are the choices as built. Where the first draft of this spec said otherwise, the reason is in the last column.

| Question | Choice | Why |
|---|---|---|
| Where the flow lives | New `setup` state in the renderer onboarding machine: `waiting → finishing → seeding → setup → drafting`. Setup has its own pure machine in `setup/machine.ts` | Setup needs the default project to exist, so it runs after seeding. One lifecycle machine; setup steps kept out of it |
| Splash | `notify-settled` fires when setup starts | Setup outlasts the 30 s hydration timeout |
| AI interviews and drafting | Sidecar sessions through `sdk.api.session.create/prompt`, `experimental.session.wait`, `message.list`. Tagged `metadata.businessSetup`, every tool denied, removed when setup finishes | Uses the owner's default model with no new server code |
| Prompt text | The three prompts copied verbatim in `setup/prompts.ts`; only `[BUSINESS NAME]` and `[ONE LINE]` filled | Spec says use as is |
| Voice | `MediaRecorder` in the renderer, audio sent over IPC, transcribed in main with OpenAI `gpt-4o-mini-transcribe`. No key means typing | The app's voice stack is a live call, not one answer at a time. Decision approved by the owner |
| Accounts | `@composio/core` in main only. One fixed read per account (`DIGEST_READS`); the renderer can only name an account | Key and tokens never reach the renderer; nothing can send or delete |
| Account checks | Main builds a capped digest (4,000 chars per account, chosen text fields only). A throwaway session compares each answer with it and returns `fits`, `conflict` or nothing | Email text is untrusted; it only ever reaches a tool-less session |
| Saving the docs | One file, `<global config>/BUSINESS.md`, with a section per document, loaded next to the global `AGENTS.md` | A missing folder broke instruction watching; the config folder always exists |
| Resume | Progress JSON in the main settings store (`businessSetupProgress`), written after every step, cleared on finish | Small single-row state; no migration needed |
| Keys | `COMPOSIO_API_KEY`, `OPENAI_API_KEY` and optional `COMPOSIO_AUTH_CONFIG_*` read from `<userData>/setup.env` on each use, never logged | Never in chat or the repo; adding the file needs no restart |

## 3. Changes

- `packages/core/src/config/plugin/instruction.ts`: `<global config>/BUSINESS.md` is a watched global instruction source.
- `packages/desktop/src/shared/ipc-rpc/setup.ts`, `shared/ipc-rpc.ts`: `SetupRpcs` (status, connect, disconnect, digest, transcribe, load/save progress, finish).
- `packages/desktop/src/main/setup/{env,accounts,digest,transcribe,progress}.ts`, `main/ipc-handlers/setup.ts`, `main/ipc.ts`: the main side.
- `packages/desktop/src/renderer/api{,-types}.ts`: renderer calls.
- `packages/desktop/src/renderer/onboarding/machine.ts`, `index.tsx`: the `setup` state, the setup layer, resume on later launches.
- `packages/desktop/src/renderer/onboarding/setup/`: `machine.ts` (steps), `index.tsx` (screens and effect driver), `ai.ts` (sessions), `documents.ts` (split, gaps, BUSINESS.md), `prompts.ts`, `recorder.ts`, `setup.css`.
- `packages/app/src/runtime/i18n/en.ts`: all copy as `desktop.setup.*` keys.
- `packages/desktop/package.json`: `@composio/core` 0.31.0.

Not in this change: a Settings entry to redo setup (Behavior 26), and hiding setup sessions from the session list while setup runs (they are removed when it ends).

## 4. Testing

- `setup/machine.test.ts`: interview turns, voice and typing, mic refused, empty transcript, account checks and conflicts, drafting, gaps, upload matching, finish and skip, resume from each step, stale replies ignored.
- `setup/documents.test.ts`: draft splitting, gap filling, BUSINESS.md output, slot guesses, model reply parsing.
- `onboarding/machine.test.ts`: the new setup step in the first-launch run.
- `main/setup/setup.test.ts`: `setup.env` parsing and the account digest cap.
- `core/test/instruction-discovery.test.ts`: BUSINESS.md is watched and loaded after the global file.
- Manual: run the app with `OPENCODE_TEST_ONBOARDING`, walk each screen, and check keyboard use and copy.

## 5. Risks

- The Composio API key is project-wide: anyone holding it can read every connected account. Fine on one machine; before shipping to customers it moves behind a small server that issues per-user sessions (approved plan).
- Without a `COMPOSIO_AUTH_CONFIG_*` id, an account signs in through Composio's managed sign-in, which may ask for more than read access (for example sending email). Setup only ever runs the fixed reads, but for the read-only promise to hold at sign-in, make read-only auth configs in the Composio dashboard and put their ids in `setup.env`.
- Voice needs an OpenAI key on the machine; without one, answers are typed.
- Interview sessions use the owner's default model; with no provider set up, the interview shows its retry state.
