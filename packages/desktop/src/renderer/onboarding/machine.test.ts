import { describe, expect, test } from "bun:test"
import {
  createOnboardingState,
  selectOnboardingSetup,
  selectOnboardingWaiting,
  transitionOnboarding,
  type OnboardingEffect,
  type OnboardingEvent,
  type OnboardingState,
} from "./machine"

type Tab = { readonly draftID: string }

const tab: Tab = { draftID: "draft" }

const directory = "/Users/me/Documents/OpenCode"

const error = new Error("timed out")

// Folds events through the machine and keeps the effects of each step.
function replay(events: readonly OnboardingEvent<Tab>[], from: OnboardingState = createOnboardingState(true)) {
  return events.reduce<{ state: OnboardingState; effects: (readonly OnboardingEffect<Tab>[])[] }>(
    (result, event) => {
      const next = transitionOnboarding(result.state, event)

      return { state: next.state, effects: [...result.effects, next.effects] }
    },
    { state: from, effects: [] },
  )
}

// A fresh install on Home: main creates the default project.
const finished: OnboardingEvent<Tab>[] = [
  { type: "tabs.hydrated", shouldTrigger: true },
  { type: "finish.succeeded", directory },
]

describe("first-launch onboarding", () => {
  test("adds the default project, shows the business setup, then opens a draft", () => {
    const run = replay([
      ...finished,
      { type: "seed.succeeded" },
      { type: "setup.done", canOpenDraft: true },
      { type: "draft.succeeded", tab },
    ])

    expect(run.effects).toEqual([
      [{ type: "finish-onboarding", shouldTrigger: true }],
      [{ type: "seed-project", directory }],
      [{ type: "notify-settled" }],
      [{ type: "open-draft", directory }],
      [{ type: "select-draft", tab }],
    ])
    expect(run.state.status).toBe("done")
  })

  test("shows the business setup in the default project until it is done", () => {
    const seeded = replay([...finished, { type: "seed.succeeded" }]).state

    expect(selectOnboardingSetup(seeded)).toBe(directory)
    expect(selectOnboardingSetup(replay(finished).state)).toBeUndefined()
    expect(selectOnboardingSetup(transitionOnboarding(seeded, { type: "setup.done", canOpenDraft: true }).state)).toBe(
      undefined,
    )
  })

  test("settles without a project when the window does not trigger onboarding", () => {
    const run = replay([
      { type: "tabs.hydrated", shouldTrigger: false },
      { type: "finish.succeeded", directory: null },
    ])

    expect(run.effects.at(-1)).toEqual([{ type: "notify-settled" }])
    expect(selectOnboardingWaiting(createOnboardingState(false))).toBe(false)
  })

  test("does not navigate when a deep link opened a tab during setup", () => {
    const run = replay([...finished, { type: "seed.succeeded" }, { type: "setup.done", canOpenDraft: false }])

    expect(run.effects.at(-1)).toEqual([])
    expect(run.state.status).toBe("done")
  })

  test.each([
    ["main fails to finish", [{ type: "tabs.hydrated", shouldTrigger: true }], "finish.failed"],
    ["adding the project fails", finished, "seed.failed"],
  ] satisfies [string, OnboardingEvent<Tab>[], "finish.failed" | "seed.failed"][])(
    "shows the error page before the app shows, and a toast after, when %s",
    (_name, events, type) => {
      const before = replay(events).state

      // On dev a failure after the hydration timeout showed the app replaced the working window with the error page.
      expect(transitionOnboarding(before, { type, error, revealed: false }).effects).toEqual([
        { type: "fail-startup", error },
      ])
      expect(transitionOnboarding(before, { type, error, revealed: true }).effects).toEqual([
        { type: "show-error-toast", error },
      ])
    },
  )

  test("shows a toast when the draft fails to open after setup", () => {
    const run = replay([
      ...finished,
      { type: "seed.succeeded" },
      { type: "setup.done", canOpenDraft: true },
      { type: "draft.failed", error },
    ])

    expect(run.effects.at(-1)).toEqual([{ type: "show-error-toast", error }])
    expect(run.state.status).toBe("done")
  })

  test.each([
    ["waiting for tabs", []],
    ["finishing", [{ type: "tabs.hydrated", shouldTrigger: true }]],
    ["adding the project", finished],
    ["in setup", [...finished, { type: "seed.succeeded" }]],
    ["opening the draft", [...finished, { type: "seed.succeeded" }, { type: "setup.done", canOpenDraft: true }]],
  ] satisfies [string, OnboardingEvent<Tab>[]][])(
    "ignores every late result once disposed while %s",
    (_name, events) => {
      // On dev the run kept going after the shell unmounted and selected tabs and dispatched into a torn-down owner.
      const disposed = replay([...events, { type: "disposed" }]).state

      const late = replay(
        [
          { type: "tabs.hydrated", shouldTrigger: true },
          { type: "finish.succeeded", directory },
          { type: "seed.succeeded" },
          { type: "setup.done", canOpenDraft: true },
          { type: "draft.succeeded", tab },
          { type: "seed.failed", error, revealed: false },
        ],
        disposed,
      )

      expect(disposed.status).toBe("disposed")
      expect(late.state).toBe(disposed)
      expect(late.effects.flat()).toEqual([])
    },
  )

  test("ignores results for a step it is not in", () => {
    const finishing = replay([{ type: "tabs.hydrated", shouldTrigger: true }]).state

    expect(transitionOnboarding(finishing, { type: "tabs.hydrated", shouldTrigger: false }).state).toBe(finishing)
    expect(transitionOnboarding(finishing, { type: "draft.succeeded", tab }).state).toBe(finishing)
    expect(transitionOnboarding(finishing, { type: "setup.done", canOpenDraft: true }).state).toBe(finishing)
    expect(transitionOnboarding(finishing, { type: "seed.failed", error, revealed: false }).state).toBe(finishing)
  })
})
