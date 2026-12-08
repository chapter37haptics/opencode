import { describe, expect, test } from "bun:test"
import {
  createSetupState,
  newProgress,
  parseProgress,
  selectChecks,
  selectStep,
  transitionSetup,
  type SetupEffect,
  type SetupEvent,
  type SetupProgress,
  type SetupState,
} from "./machine"

const directory = "/Users/me/Documents/OpenCode"

const NOTE = `# How I work\n\n${"I answer email first thing and keep afternoons for customers. ".repeat(8)}`

const DRAFT = [
  "## 1. Brand context",
  "We bake sourdough for cafes in Leeds.",
  "## 2. Voice and tone",
  "Warm and plain. [CHECK] Never use slang.",
  "## 3. Current priorities",
  "- Open a second oven [ASK ME]",
  "## 4. AI instruction guide",
  "Keep replies short.",
].join("\n")

type Loaded = Partial<Extract<SetupEvent, { type: "loaded" }>>

function loaded(input: Loaded = {}): SetupEvent {
  return {
    type: "loaded",
    progress: newProgress(directory),
    accounts: true,
    voice: true,
    connected: [],
    ...input,
  }
}

// Folds events through the machine and keeps the effects of each step.
function replay(events: readonly SetupEvent[], from: SetupState = createSetupState(directory)) {
  return events.reduce<{ state: SetupState; effects: (readonly SetupEffect[])[] }>(
    (result, event) => {
      const next = transitionSetup(result.state, event)

      return { state: next.state, effects: [...result.effects, next.effects] }
    },
    { state: from, effects: [] },
  )
}

const lastAttempt = (state: SetupState) => state.attempt

// Welcome, name, then the interview's first question.
function interviewing(input: Loaded = {}) {
  const started = replay([loaded(input), { type: "talk" }, { type: "name.submit", name: "Crumb & Co" }])

  return replay(
    [
      {
        type: "interview.started",
        attempt: lastAttempt(started.state),
        sessionID: "ses_1",
        reply: "What do you sell?",
      },
    ],
    started.state,
  ).state
}

describe("business setup", () => {
  test("asks the business name, then starts the brain dump interview", () => {
    const run = replay([loaded(), { type: "talk" }, { type: "name.submit", name: "  Crumb & Co " }])

    expect(run.state.progress.name).toBe("Crumb & Co")
    expect(run.state.screen).toEqual({ type: "interview", kind: "business", turn: { phase: "thinking", attempt: 1 } })
    expect(run.effects.at(-1)).toEqual([{ type: "interview.start", kind: "business", attempt: 1 }, { type: "save" }])
  })

  test("shows the model's question and sends a typed answer straight on when no account is connected", () => {
    const state = interviewing()
    const run = replay([{ type: "input.typing" }, { type: "answer.submit", text: "Sourdough for cafes" }], state)

    expect(state.screen).toMatchObject({
      type: "interview",
      turn: { phase: "answering", question: "What do you sell?" },
    })
    expect(run.effects.at(-1)).toEqual([
      { type: "interview.send", kind: "business", text: "Sourdough for cafes", attempt: 2 },
      { type: "save" },
    ])
    expect(run.state.progress.business.turns).toEqual([
      { question: "What do you sell?", answer: "Sourdough for cafes" },
    ])
  })

  test("checks an answer against connected accounts and raises a conflict with the model", () => {
    const state = replay([{ type: "digest.loaded", digest: "- subject: Wholesale order" }], interviewing()).state
    const checking = replay([{ type: "answer.submit", text: "We only sell to the public" }], state)
    const attempt = lastAttempt(checking.state)

    expect(checking.effects.at(-1)).toEqual([
      { type: "check", question: "What do you sell?", answer: "We only sell to the public", attempt },
    ])

    const check = { verdict: "conflict" as const, note: "Your email shows wholesale orders.", source: "Gmail" }
    const run = replay([{ type: "answer.checked", attempt, check }], checking.state)
    const sent = run.effects.at(-1)?.[0]

    expect(sent).toMatchObject({ type: "interview.send", kind: "business" })
    expect(sent?.type === "interview.send" && sent.text).toContain("Your email shows wholesale orders.")
    expect(selectChecks(run.state, "business")).toEqual([check])
  })

  test("a failed check never blocks the answer", () => {
    const state = replay([{ type: "digest.loaded", digest: "- event: Market stall" }], interviewing())
    const checking = replay([{ type: "answer.submit", text: "Markets on Saturdays" }], state.state)
    const run = replay([{ type: "step.failed", attempt: lastAttempt(checking.state) }], checking.state)

    expect(run.effects.at(-1)?.[0]).toMatchObject({ type: "interview.send", text: "Markets on Saturdays" })
  })

  test("records, transcribes and sends a spoken answer", () => {
    const state = interviewing()
    const recording = replay([{ type: "record.start" }], state)
    const attempt = lastAttempt(recording.state)

    const run = replay(
      [{ type: "record.stop" }, { type: "transcribed", attempt, text: "Bread, mostly" }],
      recording.state,
    )

    expect(recording.effects.at(-1)).toEqual([{ type: "record.start", attempt }])
    expect(run.effects[0]).toEqual([{ type: "record.stop", attempt }])
    expect(run.effects[1]?.[0]).toMatchObject({ type: "interview.send", text: "Bread, mostly" })
  })

  test.each([
    [
      "the microphone is refused",
      (attempt: number): SetupEvent[] => [{ type: "record.failed", attempt }],
      "microphone",
    ],
  ] as const)("falls back to typing when %s", (_name, events, reason) => {
    const recording = replay([{ type: "record.start" }], interviewing())
    const run = replay(events(lastAttempt(recording.state)), recording.state)

    expect(run.state.screen).toMatchObject({ turn: { phase: "answering", input: { mode: "typing", reason } } })
  })

  test("types instead of talking when speech to text is not set up", () => {
    const state = interviewing({ voice: false })

    expect(state.screen).toMatchObject({ turn: { input: { mode: "typing", reason: "unavailable" } } })
    expect(transitionSetup(state, { type: "record.start" }).state).toBe(state)
  })

  test("asks again when nothing was heard", () => {
    const recording = replay([{ type: "record.start" }, { type: "record.stop" }], interviewing())
    const run = replay([{ type: "transcribed", attempt: lastAttempt(recording.state), text: "  " }], recording.state)

    expect(run.state.screen).toMatchObject({ turn: { phase: "answering", input: { mode: "voice" } } })
    expect(run.effects.at(-1)).toEqual([])
  })

  test("drafts the documents when the brain dump is complete, then starts how I work", () => {
    const state = interviewing()
    const sent = replay([{ type: "answer.submit", text: "That's all" }], state)

    const drafting = replay(
      [{ type: "interview.replied", attempt: lastAttempt(sent.state), reply: "Thanks! Brain dump complete." }],
      sent.state,
    )

    expect(drafting.state.screen).toMatchObject({ type: "drafting", failed: false })
    expect(drafting.effects.at(-1)?.[0]).toMatchObject({ type: "draft" })

    const run = replay([{ type: "draft.done", attempt: lastAttempt(drafting.state), draft: DRAFT }], drafting.state)

    expect(run.state.progress.documents.brand).toBe("We bake sourdough for cafes in Leeds.")
    expect(run.state.progress.documents.priorities).toBe("- Open a second oven [ASK ME]")
    expect(run.state.screen).toMatchObject({ type: "interview", kind: "how", turn: { phase: "thinking" } })
    expect(run.effects.at(-1)?.[0]).toMatchObject({ type: "interview.start", kind: "how" })
  })

  test("the how I work note goes to review, opening the first document with a gap", () => {
    const drafted = replay([{ type: "interview.finish" }], interviewing())

    const how = replay([{ type: "draft.done", attempt: lastAttempt(drafted.state), draft: DRAFT }], drafted.state)

    const asked = replay(
      [{ type: "interview.started", attempt: lastAttempt(how.state), sessionID: "ses_2", reply: "When do you start?" }],
      how.state,
    )

    const finish = replay([{ type: "interview.finish" }], asked.state)

    expect(finish.effects.at(-1)?.[0]).toMatchObject({
      type: "interview.send",
      kind: "how",
      text: "Please write the note now.",
    })

    const run = replay([{ type: "interview.replied", attempt: lastAttempt(finish.state), reply: NOTE }], finish.state)

    expect(run.state.progress.documents.work).toBe(NOTE.trim())
    expect(run.state.screen).toEqual({ type: "review", selected: "voice", editing: false, gap: { phase: "idle" } })
    expect(selectStep(run.state)).toBe(3)
  })

  test("answers a gap by typing, in place", () => {
    const review = replay([{ type: "interview.finish" }], interviewing())

    const drafted = replay(
      [{ type: "draft.done", attempt: lastAttempt(review.state), draft: DRAFT + "\n\n## How I work\n" }],
      review.state,
    )

    const withWork = {
      ...drafted.state,
      progress: { ...drafted.state.progress, documents: { ...drafted.state.progress.documents, work: "Mornings." } },
      screen: {
        type: "review" as const,
        selected: "priorities" as const,
        editing: false,
        gap: { phase: "idle" as const },
      },
    }

    const run = replay(
      [
        { type: "gap.type", gap: 1 },
        { type: "gap.submit", gap: 1, text: "By spring" },
      ],
      withWork,
    )

    expect(run.state.progress.documents.priorities).toBe("- Open a second oven By spring")
    expect(run.effects.at(-1)).toEqual([{ type: "save" }])
  })

  test("ignores a late reply from a step the owner left", () => {
    const state = interviewing()
    const sent = replay([{ type: "answer.submit", text: "Bread" }], state)
    const stale = lastAttempt(sent.state) - 1

    expect(transitionSetup(sent.state, { type: "interview.replied", attempt: stale, reply: "Old" }).state).toBe(
      sent.state,
    )
  })

  test("offers a retry that resends the answer after the model fails", () => {
    const sent = replay([{ type: "answer.submit", text: "Bread" }], interviewing())
    const failed = replay([{ type: "step.failed", attempt: lastAttempt(sent.state) }], sent.state)
    const run = replay([{ type: "retry" }], failed.state)

    expect(failed.state.screen).toMatchObject({ turn: { phase: "failed", retry: { type: "send", text: "Bread" } } })
    expect(run.effects.at(-1)?.[0]).toMatchObject({ type: "interview.send", text: "Bread" })
  })

  test("connects an account, loads what it holds, and marks a failed sign-in", () => {
    const state = replay([loaded()]).state

    const run = replay(
      [
        { type: "account.connect", account: "gmail" },
        { type: "account.connect", account: "googlecalendar" },
        { type: "account.result", account: "gmail", result: "connected" },
        { type: "account.result", account: "googlecalendar", result: "timeout" },
      ],
      state,
    )

    expect(run.effects).toEqual([
      [{ type: "connect", account: "gmail" }],
      [{ type: "connect", account: "googlecalendar" }],
      [{ type: "load-digest" }],
      [],
    ])
    expect(run.state.accounts).toEqual({
      available: true,
      connected: ["gmail"],
      connecting: [],
      failed: ["googlecalendar"],
    })
  })

  test("cannot connect accounts when they are not set up on this machine", () => {
    const state = replay([loaded({ accounts: false })]).state

    expect(transitionSetup(state, { type: "account.connect", account: "gmail" }).effects).toEqual([])
  })

  test("matches uploaded documents to slots and fills them on continue", () => {
    const upload = replay([loaded(), { type: "upload.open" }, { type: "upload.pick" }])
    const attempt = lastAttempt(upload.state)

    const run = replay(
      [
        {
          type: "upload.read",
          attempt,
          files: [
            { name: "brand.md", text: "We bake.", slot: "brand" },
            { name: "notes.txt", text: "Short replies.", slot: undefined },
          ],
        },
        { type: "upload.move", index: 1, slot: "instructions" },
        { type: "upload.continue" },
      ],
      upload.state,
    )

    expect(upload.effects.at(-1)).toEqual([{ type: "upload.pick", attempt }])
    expect(run.state.progress.documents).toMatchObject({ brand: "We bake.", instructions: "Short replies." })
    expect(run.state.screen.type).toBe("review")
  })

  test("drafting keeps uploaded documents and fills only the empty ones", () => {
    const state = interviewing()

    const withBrand = {
      ...state,
      progress: { ...state.progress, documents: { ...state.progress.documents, brand: "Uploaded brand." } },
    }

    const drafting = replay([{ type: "interview.finish" }], withBrand)
    const run = replay([{ type: "draft.done", attempt: lastAttempt(drafting.state), draft: DRAFT }], drafting.state)

    expect(run.state.progress.documents.brand).toBe("Uploaded brand.")
    expect(run.state.progress.documents.voice).toContain("Warm and plain.")
  })

  test.each([
    ["finish from review", "finish", false],
    ["skip from anywhere", "skip", true],
  ] as const)("%s ends setup", (_name, type, skipped) => {
    const review = {
      ...replay([loaded()]).state,
      screen: { type: "review" as const, selected: "brand" as const, editing: false, gap: { phase: "idle" as const } },
    }

    const run = replay([{ type }], review)
    const attempt = lastAttempt(run.state)

    expect(run.effects.at(-1)).toEqual([{ type: "record.cancel" }, { type: "finish", skipped, attempt }])
    expect(replay([{ type: "finished", attempt }], run.state).state.screen).toEqual({ type: "done" })
  })

  test("returns to review when writing the notes fails", () => {
    const review = {
      ...replay([loaded()]).state,
      screen: { type: "review" as const, selected: "work" as const, editing: false, gap: { phase: "idle" as const } },
    }

    const finishing = replay([{ type: "finish" }], review)
    const run = replay([{ type: "step.failed", attempt: lastAttempt(finishing.state) }], finishing.state)

    expect(run.state.screen.type).toBe("review")
  })

  test.each([
    ["welcome", {}, { type: "welcome" }],
    ["review", { resume: "review" }, { type: "review", selected: "brand", editing: false, gap: { phase: "idle" } }],
    [
      "the question on screen",
      { resume: "business", business: { sessionID: "ses_1", question: "What do you sell?", turns: [] } },
      {
        type: "interview",
        kind: "business",
        turn: { phase: "answering", question: "What do you sell?", input: { mode: "voice" } },
      },
    ],
    [
      "an interview never started, with a retry",
      { resume: "how" },
      { type: "interview", kind: "how", turn: { phase: "failed", retry: { type: "start" } } },
    ],
  ] satisfies [string, Partial<SetupProgress>, SetupState["screen"]][])(
    "resumes at %s after a relaunch",
    (_name, progress, screen) => {
      const saved = JSON.stringify({ ...newProgress(directory), ...progress })
      const parsed = parseProgress(saved)

      expect(parsed).toBeDefined()
      expect(replay([loaded({ progress: parsed })]).state.screen).toEqual(screen)
    },
  )

  test("saves progress as soon as it loads, so a quit on the welcome screen still comes back", () => {
    // Main marks first launch done before setup shows; without a save here, setup was never found again.
    expect(replay([loaded()]).effects).toEqual([[{ type: "save" }]])
  })

  test("a quit mid-draft drafts again on relaunch", () => {
    const progress = { ...newProgress(directory), resume: "drafting" as const }
    const run = replay([loaded({ progress, connected: ["gmail"] })])

    expect(run.state.screen).toMatchObject({ type: "drafting", failed: false })
    expect(run.effects[0]?.map((effect) => effect.type)).toEqual(["load-digest", "draft", "save"])
  })

  test("ignores saved progress it cannot read", () => {
    expect(parseProgress(null)).toBeUndefined()
    expect(parseProgress("{")).toBeUndefined()
    expect(parseProgress(JSON.stringify({ ...newProgress(directory), version: 2 }))).toBeUndefined()
  })
})
