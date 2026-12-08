import { Option, Schema } from "effect"
import type { SetupAccountID, SetupConnectResult } from "../../../shared/ipc-rpc/setup"
import type { Check } from "./ai"
import { BRAIN_DUMP_DONE, conflictFollowUp } from "./prompts"
import { SLOTS, emptyDocuments, fillGap, gaps, splitDraft, type Documents, type Slot } from "./documents"

/**
 * Business setup: welcome and accounts, the business interview, drafting, the how-I-work interview, review, or the
 * upload path. `progress` is what survives a quit; `screen` is what the owner sees happening now. Every async step
 * carries the attempt that started it, so a late result from a step the owner left is ignored.
 */

export type InterviewKind = "business" | "how"

const Turn = Schema.Struct({
  question: Schema.String,
  answer: Schema.String,
  check: Schema.optional(
    Schema.Struct({ verdict: Schema.Literals(["fits", "conflict"]), note: Schema.String, source: Schema.String }),
  ),
})

const Interview = Schema.Struct({
  sessionID: Schema.optional(Schema.String),
  /** The question on screen, once the model asked it. */
  question: Schema.optional(Schema.String),
  turns: Schema.Array(Turn),
})

export type Interview = typeof Interview.Type

export type InterviewTurn = typeof Turn.Type

const Documents = Schema.Struct({
  brand: Schema.String,
  voice: Schema.String,
  priorities: Schema.String,
  instructions: Schema.String,
  work: Schema.String,
})

const Resume = Schema.Literals(["welcome", "business", "drafting", "how", "review", "upload"])

export type Resume = typeof Resume.Type

export const SetupProgress = Schema.Struct({
  version: Schema.Literal(1),
  /** The project folder setup's sessions run in. */
  directory: Schema.String,
  /** Where a relaunch picks up. */
  resume: Resume,
  name: Schema.String,
  business: Interview,
  how: Interview,
  documents: Documents,
  skipped: Schema.optional(Schema.Boolean),
})

export type SetupProgress = typeof SetupProgress.Type

const decodeProgress = Schema.decodeUnknownOption(Schema.fromJsonString(SetupProgress))

export const parseProgress = (text: string | null) => (text ? Option.getOrUndefined(decodeProgress(text)) : undefined)

export const newProgress = (directory: string): SetupProgress => ({
  version: 1,
  directory,
  resume: "welcome",
  name: "",
  business: { turns: [] },
  how: { turns: [] },
  documents: emptyDocuments(),
})

export type Accounts = {
  readonly available: boolean
  readonly connected: readonly SetupAccountID[]
  readonly connecting: readonly SetupAccountID[]
  readonly failed: readonly SetupAccountID[]
}

/** What the owner is doing with their voice right now. `typing` is chosen, or forced when the mic is unavailable. */
export type Input =
  | { readonly mode: "voice" }
  | { readonly mode: "typing"; readonly reason?: "microphone" | "unavailable" }

export type Turning =
  /** The model is asking (first question, or the reply to an answer). AI work. */
  | { readonly phase: "thinking"; readonly attempt: number }
  | { readonly phase: "answering"; readonly question: string; readonly input: Input }
  | { readonly phase: "recording"; readonly question: string; readonly attempt: number }
  | { readonly phase: "transcribing"; readonly question: string; readonly attempt: number }
  /** Comparing the answer with the owner's accounts before the model hears it. */
  | { readonly phase: "checking"; readonly question: string; readonly answer: string; readonly attempt: number }
  | { readonly phase: "failed"; readonly question?: string; readonly retry: Retry }

type Retry =
  | { readonly type: "start" }
  | { readonly type: "send"; readonly text: string }
  | { readonly type: "transcribe" }

export type GapAnswer =
  | { readonly phase: "idle" }
  | { readonly phase: "recording"; readonly gap: number; readonly attempt: number }
  | { readonly phase: "transcribing"; readonly gap: number; readonly attempt: number }
  | { readonly phase: "typing"; readonly gap: number }

export type UploadFile = { readonly name: string; readonly text: string; readonly slot?: Slot }

export type Screen =
  | { readonly type: "loading" }
  | { readonly type: "welcome" }
  | { readonly type: "name" }
  | { readonly type: "interview"; readonly kind: InterviewKind; readonly turn: Turning }
  | { readonly type: "drafting"; readonly attempt: number; readonly failed: boolean }
  | { readonly type: "review"; readonly selected: Slot; readonly editing: boolean; readonly gap: GapAnswer }
  | {
      readonly type: "upload"
      readonly files: readonly UploadFile[]
      readonly phase: "idle" | "reading" | "failed"
      readonly attempt: number
    }
  | { readonly type: "finishing"; readonly skipped: boolean; readonly attempt: number }
  | { readonly type: "done" }

export type SetupState = {
  readonly progress: SetupProgress
  readonly accounts: Accounts
  /** Speech to text is set up on this machine. */
  readonly voice: boolean
  /** A capped summary of the owner's accounts, fetched once after connecting. Not saved. */
  readonly digest: string
  readonly screen: Screen
  readonly attempt: number
}

export type SetupEvent =
  | {
      readonly type: "loaded"
      readonly progress: SetupProgress
      readonly accounts: boolean
      readonly voice: boolean
      readonly connected: readonly SetupAccountID[]
    }
  | { readonly type: "account.connect"; readonly account: SetupAccountID }
  | { readonly type: "account.result"; readonly account: SetupAccountID; readonly result: SetupConnectResult }
  | { readonly type: "account.disconnect"; readonly account: SetupAccountID }
  | { readonly type: "digest.loaded"; readonly digest: string }
  | { readonly type: "talk" }
  | { readonly type: "name.submit"; readonly name: string }
  | { readonly type: "upload.open" }
  | { readonly type: "back" }
  | { readonly type: "interview.started"; readonly attempt: number; readonly sessionID: string; readonly reply: string }
  | { readonly type: "interview.replied"; readonly attempt: number; readonly reply: string }
  | { readonly type: "interview.finish" }
  | { readonly type: "input.typing" }
  | { readonly type: "input.voice" }
  | { readonly type: "record.start" }
  | { readonly type: "record.failed"; readonly attempt: number }
  | { readonly type: "record.stop" }
  | { readonly type: "record.cancel" }
  | { readonly type: "transcribed"; readonly attempt: number; readonly text: string }
  | { readonly type: "answer.submit"; readonly text: string }
  | { readonly type: "answer.checked"; readonly attempt: number; readonly check?: Check }
  | { readonly type: "step.failed"; readonly attempt: number }
  | { readonly type: "retry" }
  | { readonly type: "draft.done"; readonly attempt: number; readonly draft: string }
  | { readonly type: "review.select"; readonly slot: Slot }
  | { readonly type: "review.edit"; readonly editing: boolean }
  | { readonly type: "review.change"; readonly slot: Slot; readonly text: string }
  | { readonly type: "gap.record"; readonly gap: number }
  | { readonly type: "gap.type"; readonly gap: number }
  | { readonly type: "gap.submit"; readonly gap: number; readonly text: string }
  | { readonly type: "gap.cancel" }
  | { readonly type: "upload.pick" }
  | { readonly type: "upload.read"; readonly attempt: number; readonly files: readonly UploadFile[] }
  | { readonly type: "upload.move"; readonly index: number; readonly slot?: Slot }
  | { readonly type: "upload.continue" }
  | { readonly type: "upload.talk"; readonly slot: Slot }
  | { readonly type: "finish" }
  | { readonly type: "skip" }
  | { readonly type: "finished"; readonly attempt: number }

export type SetupEffect =
  | { readonly type: "connect"; readonly account: SetupAccountID }
  | { readonly type: "disconnect"; readonly account: SetupAccountID }
  | { readonly type: "load-digest" }
  | { readonly type: "interview.start"; readonly kind: InterviewKind; readonly attempt: number }
  | { readonly type: "interview.send"; readonly kind: InterviewKind; readonly text: string; readonly attempt: number }
  | { readonly type: "record.start"; readonly attempt: number }
  | { readonly type: "record.stop"; readonly attempt: number }
  | { readonly type: "record.cancel" }
  | { readonly type: "check"; readonly question: string; readonly answer: string; readonly attempt: number }
  | { readonly type: "draft"; readonly attempt: number }
  | { readonly type: "upload.pick"; readonly attempt: number }
  | { readonly type: "finish"; readonly skipped: boolean; readonly attempt: number }
  | { readonly type: "save" }

export type SetupTransition = { readonly state: SetupState; readonly effects: readonly SetupEffect[] }

const NO_ACCOUNTS: Accounts = Object.freeze({ available: false, connected: [], connecting: [], failed: [] })

export function createSetupState(directory: string): SetupState {
  return {
    progress: newProgress(directory),
    accounts: NO_ACCOUNTS,
    voice: false,
    digest: "",
    screen: { type: "loading" },
    attempt: 0,
  }
}

const HOW_NOTE_NOW = "Please write the note now."

/** The how-I-work interview ends with the note itself: headings, where questions have none. */
export const isNote = (reply: string) => /^#{1,3}\s/m.test(reply) && reply.length > 300

export const isBrainDumpDone = (reply: string) => reply.toLowerCase().includes(BRAIN_DUMP_DONE)

export function transitionSetup(state: SetupState, event: SetupEvent): SetupTransition {
  const screen = state.screen

  switch (event.type) {
    case "loaded": {
      if (screen.type !== "loading") return unchanged(state)

      const next: SetupState = {
        ...state,
        progress: event.progress,
        voice: event.voice,
        accounts: { ...NO_ACCOUNTS, available: event.accounts, connected: event.connected },
      }

      const digest: SetupEffect[] = event.connected.length ? [{ type: "load-digest" }] : []

      const resumed = resume(next)

      // Main marks first launch done before setup shows, so setup is only found again on a relaunch once it is saved.
      const save: SetupEffect[] = resumed.effects.some((effect) => effect.type === "save") ? [] : [{ type: "save" }]

      return { state: resumed.state, effects: [...digest, ...resumed.effects, ...save] }
    }

    case "account.connect": {
      const accounts = state.accounts

      if (!accounts.available || accounts.connecting.includes(event.account)) return unchanged(state)

      if (accounts.connected.includes(event.account)) return unchanged(state)

      return {
        state: {
          ...state,
          accounts: {
            ...accounts,
            connecting: [...accounts.connecting, event.account],
            failed: accounts.failed.filter((item) => item !== event.account),
          },
        },
        effects: [{ type: "connect", account: event.account }],
      }
    }

    case "account.result": {
      const accounts = state.accounts

      if (!accounts.connecting.includes(event.account)) return unchanged(state)
      const connecting = accounts.connecting.filter((item) => item !== event.account)

      if (event.result === "connected")
        return {
          state: { ...state, accounts: { ...accounts, connecting, connected: [...accounts.connected, event.account] } },
          effects: [{ type: "load-digest" }],
        }

      return {
        state: { ...state, accounts: { ...accounts, connecting, failed: [...accounts.failed, event.account] } },
        effects: [],
      }
    }

    case "account.disconnect": {
      const accounts = state.accounts

      if (!accounts.connected.includes(event.account)) return unchanged(state)

      return {
        state: {
          ...state,
          accounts: { ...accounts, connected: accounts.connected.filter((item) => item !== event.account) },
        },
        effects: [{ type: "disconnect", account: event.account }, { type: "load-digest" }],
      }
    }

    case "digest.loaded":
      return event.digest === state.digest
        ? unchanged(state)
        : { state: { ...state, digest: event.digest }, effects: [] }

    case "talk":
      if (screen.type !== "welcome") return unchanged(state)

      if (!state.progress.name.trim()) return to(state, { type: "name" })

      return startInterview(state, "business")

    case "name.submit": {
      const name = event.name.trim()

      if (screen.type !== "name" || !name) return unchanged(state)

      return startInterview({ ...state, progress: { ...state.progress, name } }, "business")
    }

    case "upload.open":
      if (screen.type !== "welcome" && screen.type !== "review") return unchanged(state)

      return saved({
        ...state,
        progress: { ...state.progress, resume: "upload" },
        screen: { type: "upload", files: [], phase: "idle", attempt: state.attempt },
      })

    case "back":
      if (screen.type === "name" || (screen.type === "upload" && screen.phase !== "reading"))
        return saved({ ...state, progress: { ...state.progress, resume: "welcome" }, screen: { type: "welcome" } })

      return unchanged(state)

    case "interview.started": {
      if (screen.type !== "interview" || screen.turn.phase !== "thinking" || screen.turn.attempt !== event.attempt)
        return unchanged(state)
      const kind = screen.kind
      const interview = { ...state.progress[kind], sessionID: event.sessionID }

      return replied({ ...state, progress: { ...state.progress, [kind]: interview } }, kind, event.reply)
    }

    case "interview.replied":
      if (screen.type !== "interview" || screen.turn.phase !== "thinking" || screen.turn.attempt !== event.attempt)
        return unchanged(state)

      return replied(state, screen.kind, event.reply)

    case "interview.finish": {
      if (screen.type !== "interview" || screen.turn.phase !== "answering") return unchanged(state)

      // The business interview has heard enough once the owner says so; drafting reads it as it stands.
      if (screen.kind === "business") return startDrafting(state)

      return send(state, "how", screen.turn.question, HOW_NOTE_NOW)
    }

    case "input.typing":
      if (screen.type !== "interview" || screen.turn.phase !== "answering") return unchanged(state)

      return to(state, { ...screen, turn: { ...screen.turn, input: { mode: "typing" } } })

    case "input.voice":
      if (screen.type !== "interview" || screen.turn.phase !== "answering" || !state.voice) return unchanged(state)

      return to(state, { ...screen, turn: { ...screen.turn, input: { mode: "voice" } } })

    case "record.start": {
      if (!state.voice) return unchanged(state)
      const attempt = state.attempt + 1

      if (screen.type === "interview" && screen.turn.phase === "answering")
        return {
          state: {
            ...state,
            attempt,
            screen: { ...screen, turn: { phase: "recording", question: screen.turn.question, attempt } },
          },
          effects: [{ type: "record.start", attempt }],
        }

      return unchanged(state)
    }

    case "gap.record": {
      if (!state.voice || screen.type !== "review" || screen.gap.phase === "recording") return unchanged(state)

      if (screen.gap.phase === "transcribing") return unchanged(state)
      const attempt = state.attempt + 1

      return {
        state: { ...state, attempt, screen: { ...screen, gap: { phase: "recording", gap: event.gap, attempt } } },
        effects: [{ type: "record.start", attempt }],
      }
    }

    case "record.failed": {
      // No microphone, or permission refused: carry on by typing.
      if (screen.type === "interview" && screen.turn.phase === "recording" && screen.turn.attempt === event.attempt)
        return to(state, {
          ...screen,
          turn: { phase: "answering", question: screen.turn.question, input: { mode: "typing", reason: "microphone" } },
        })

      if (screen.type === "review" && screen.gap.phase === "recording" && screen.gap.attempt === event.attempt)
        return to(state, { ...screen, gap: { phase: "typing", gap: screen.gap.gap } })

      return unchanged(state)
    }

    case "record.stop": {
      if (screen.type === "interview" && screen.turn.phase === "recording")
        return {
          state: { ...state, screen: { ...screen, turn: { ...screen.turn, phase: "transcribing" } } },
          effects: [{ type: "record.stop", attempt: screen.turn.attempt }],
        }

      if (screen.type === "review" && screen.gap.phase === "recording")
        return {
          state: { ...state, screen: { ...screen, gap: { ...screen.gap, phase: "transcribing" } } },
          effects: [{ type: "record.stop", attempt: screen.gap.attempt }],
        }

      return unchanged(state)
    }

    case "record.cancel": {
      if (screen.type === "interview" && screen.turn.phase === "recording")
        return {
          state: {
            ...state,
            screen: {
              ...screen,
              turn: { phase: "answering", question: screen.turn.question, input: { mode: "voice" } },
            },
          },
          effects: [{ type: "record.cancel" }],
        }

      if (screen.type === "review" && screen.gap.phase === "recording")
        return {
          state: { ...state, screen: { ...screen, gap: { phase: "idle" } } },
          effects: [{ type: "record.cancel" }],
        }

      return unchanged(state)
    }

    case "transcribed": {
      if (
        screen.type === "interview" &&
        screen.turn.phase === "transcribing" &&
        screen.turn.attempt === event.attempt
      ) {
        const text = event.text.trim()

        // Nothing heard: ask again rather than send an empty answer.
        if (!text)
          return to(state, {
            ...screen,
            turn: { phase: "answering", question: screen.turn.question, input: { mode: "voice" } },
          })

        return answer(state, screen.kind, screen.turn.question, text)
      }

      if (screen.type === "review" && screen.gap.phase === "transcribing" && screen.gap.attempt === event.attempt)
        return answerGap({ ...state, screen: { ...screen, gap: { phase: "idle" } } }, screen.gap.gap, event.text)

      return unchanged(state)
    }

    case "answer.submit": {
      const text = event.text.trim()

      if (screen.type !== "interview" || screen.turn.phase !== "answering" || !text) return unchanged(state)

      return answer(state, screen.kind, screen.turn.question, text)
    }

    case "answer.checked": {
      if (screen.type !== "interview" || screen.turn.phase !== "checking" || screen.turn.attempt !== event.attempt)
        return unchanged(state)
      const { question, answer: text } = screen.turn
      const check = event.check

      const turn: InterviewTurn =
        check && check.verdict !== "none"
          ? { question, answer: text, check: { verdict: check.verdict, note: check.note, source: check.source } }
          : { question, answer: text }

      const withTurn = recordTurn(state, screen.kind, turn)
      const followUp = check?.verdict === "conflict" ? `\n\n${conflictFollowUp(check.note)}` : ""

      return send(withTurn, screen.kind, question, `${text}${followUp}`)
    }

    case "step.failed": {
      if (screen.type === "interview") {
        const turn = screen.turn

        const matches =
          (turn.phase === "thinking" || turn.phase === "transcribing" || turn.phase === "checking") &&
          turn.attempt === event.attempt

        if (!matches) return unchanged(state)

        if (turn.phase === "checking")
          // A failed check never blocks the interview: the answer goes on without it.
          return transitionSetup(state, { type: "answer.checked", attempt: event.attempt })

        if (turn.phase === "transcribing")
          return to(state, {
            ...screen,
            turn: { phase: "failed", question: turn.question, retry: { type: "transcribe" } },
          })

        const interview = state.progress[screen.kind]
        const pending = pendingAnswer(interview)
        const retry: Retry = interview.sessionID && pending ? { type: "send", text: pending } : { type: "start" }

        return to(state, { ...screen, turn: { phase: "failed", question: interview.question, retry } })
      }

      if (screen.type === "drafting" && screen.attempt === event.attempt && !screen.failed)
        return to(state, { ...screen, failed: true })

      if (screen.type === "review" && screen.gap.phase === "transcribing" && screen.gap.attempt === event.attempt)
        return to(state, { ...screen, gap: { phase: "typing", gap: screen.gap.gap } })

      if (screen.type === "upload" && screen.phase === "reading" && screen.attempt === event.attempt)
        return to(state, { ...screen, phase: "failed" })

      if (screen.type === "finishing" && screen.attempt === event.attempt)
        return to(state, { type: "review", selected: "brand", editing: false, gap: { phase: "idle" } })

      return unchanged(state)
    }

    case "retry": {
      if (screen.type === "drafting" && screen.failed) return startDrafting(state)

      if (screen.type !== "interview" || screen.turn.phase !== "failed") return unchanged(state)
      const retry = screen.turn.retry

      if (retry.type === "start") return startInterview(state, screen.kind)

      if (retry.type === "send") return send(state, screen.kind, screen.turn.question ?? "", retry.text)

      return to(state, {
        ...screen,
        turn: { phase: "answering", question: screen.turn.question ?? "", input: { mode: "voice" } },
      })
    }

    case "draft.done": {
      if (screen.type !== "drafting" || screen.attempt !== event.attempt) return unchanged(state)
      const draft = splitDraft(event.draft)
      const current = state.progress.documents

      // A document the owner uploaded stays; the draft fills only the empty ones.
      const keep = (slot: keyof typeof draft) => (current[slot].trim() ? current[slot] : draft[slot])

      const documents: Documents = {
        ...current,
        brand: keep("brand"),
        voice: keep("voice"),
        priorities: keep("priorities"),
        instructions: keep("instructions"),
      }

      const next = { ...state, progress: { ...state.progress, documents } }

      if (documents.work.trim()) return toReview(next)

      return startInterview(next, "how")
    }

    case "review.select":
      if (screen.type !== "review" || screen.selected === event.slot) return unchanged(state)

      return to(state, { type: "review", selected: event.slot, editing: false, gap: { phase: "idle" } })

    case "review.edit":
      if (screen.type !== "review" || screen.editing === event.editing) return unchanged(state)

      return to(state, { ...screen, editing: event.editing })

    case "review.change":
      if (screen.type !== "review" || state.progress.documents[event.slot] === event.text) return unchanged(state)

      return saved({
        ...state,
        progress: { ...state.progress, documents: { ...state.progress.documents, [event.slot]: event.text } },
      })

    case "gap.type":
      if (screen.type !== "review" || screen.gap.phase === "recording" || screen.gap.phase === "transcribing")
        return unchanged(state)

      return to(state, { ...screen, gap: { phase: "typing", gap: event.gap } })

    case "gap.submit":
      if (screen.type !== "review" || screen.gap.phase !== "typing" || screen.gap.gap !== event.gap)
        return unchanged(state)

      return answerGap({ ...state, screen: { ...screen, gap: { phase: "idle" } } }, event.gap, event.text)

    case "gap.cancel":
      if (screen.type !== "review" || screen.gap.phase !== "typing") return unchanged(state)

      return to(state, { ...screen, gap: { phase: "idle" } })

    case "upload.pick": {
      if (screen.type !== "upload" || screen.phase === "reading") return unchanged(state)
      const attempt = state.attempt + 1

      return {
        state: { ...state, attempt, screen: { ...screen, phase: "reading", attempt } },
        effects: [{ type: "upload.pick", attempt }],
      }
    }

    case "upload.read": {
      if (screen.type !== "upload" || screen.phase !== "reading" || screen.attempt !== event.attempt)
        return unchanged(state)
      // A newly matched slot takes over from an earlier file in it.
      const taken = new Set(event.files.flatMap((file) => (file.slot ? [file.slot] : [])))

      const files = [
        ...screen.files.map((file) => (file.slot && taken.has(file.slot) ? { ...file, slot: undefined } : file)),
        ...event.files,
      ]

      return to(state, { ...screen, files, phase: "idle" })
    }

    case "upload.move": {
      if (screen.type !== "upload" || screen.phase === "reading" || !screen.files[event.index]) return unchanged(state)

      const files = screen.files.map((file, index) => {
        if (index === event.index) return { ...file, slot: event.slot }

        return event.slot && file.slot === event.slot ? { ...file, slot: undefined } : file
      })

      return to(state, { ...screen, files })
    }

    case "upload.continue": {
      if (screen.type !== "upload" || screen.phase === "reading") return unchanged(state)

      return toReview({ ...state, progress: { ...state.progress, documents: uploaded(state, screen.files) } })
    }

    case "upload.talk": {
      if (screen.type !== "upload" || screen.phase === "reading") return unchanged(state)
      const next = { ...state, progress: { ...state.progress, documents: uploaded(state, screen.files) } }

      if (event.slot === "work") return startInterview(next, "how")

      if (!next.progress.name.trim()) return saved({ ...next, screen: { type: "name" } })

      return startInterview(next, "business")
    }

    case "finish":
    case "skip": {
      if (screen.type === "finishing" || screen.type === "done" || screen.type === "loading") return unchanged(state)

      if (event.type === "finish" && screen.type !== "review") return unchanged(state)
      const attempt = state.attempt + 1
      const skipped = event.type === "skip"

      return {
        state: { ...state, attempt, screen: { type: "finishing", skipped, attempt } },
        effects: [{ type: "record.cancel" }, { type: "finish", skipped, attempt }],
      }
    }

    case "finished":
      if (screen.type !== "finishing" || screen.attempt !== event.attempt) return unchanged(state)

      return { state: { ...state, screen: { type: "done" } }, effects: [] }
  }
}

// Where a relaunch picks up. A quit mid-draft drafts again from the same interview; the question on screen when the
// owner quit is asked again; an interview never started starts over.
function resume(state: SetupState): SetupTransition {
  const progress = state.progress
  const show = (screen: Screen): SetupTransition => ({ state: { ...state, screen }, effects: [] })

  switch (progress.resume) {
    case "welcome":
      return show({ type: "welcome" })

    case "upload":
      return show({ type: "upload", files: [], phase: "idle", attempt: state.attempt })

    case "review":
      return show({ type: "review", selected: "brand", editing: false, gap: { phase: "idle" } })

    case "drafting":
      return startDrafting(state)

    case "business":
    case "how": {
      const interview = progress[progress.resume]
      const input: Input = state.voice ? { mode: "voice" } : { mode: "typing", reason: "unavailable" }

      if (interview.sessionID && interview.question)
        return show({
          type: "interview",
          kind: progress.resume,
          turn: { phase: "answering", question: interview.question, input },
        })

      return show({ type: "interview", kind: progress.resume, turn: { phase: "failed", retry: { type: "start" } } })
    }
  }
}

function startInterview(state: SetupState, kind: InterviewKind): SetupTransition {
  const attempt = state.attempt + 1

  return {
    state: {
      ...state,
      attempt,
      progress: { ...state.progress, resume: kind, [kind]: { turns: [] } },
      screen: { type: "interview", kind, turn: { phase: "thinking", attempt } },
    },
    effects: [{ type: "interview.start", kind, attempt }, { type: "save" }],
  }
}

function replied(state: SetupState, kind: InterviewKind, reply: string): SetupTransition {
  if (kind === "business" && isBrainDumpDone(reply)) return startDrafting(state)

  if (kind === "how" && isNote(reply))
    return toReview({
      ...state,
      progress: { ...state.progress, documents: { ...state.progress.documents, work: reply.trim() } },
    })

  const interview = { ...state.progress[kind], question: reply }

  return saved({
    ...state,
    progress: { ...state.progress, [kind]: interview },
    screen: {
      type: "interview",
      kind,
      turn: {
        phase: "answering",
        question: reply,
        input: state.voice ? { mode: "voice" } : { mode: "typing", reason: "unavailable" },
      },
    },
  })
}

// An answer goes past the owner's accounts first when there is anything to compare it with.
function answer(state: SetupState, kind: InterviewKind, question: string, text: string): SetupTransition {
  if (!state.digest.trim()) return send(recordTurn(state, kind, { question, answer: text }), kind, question, text)
  const attempt = state.attempt + 1

  return {
    state: {
      ...state,
      attempt,
      screen: { type: "interview", kind, turn: { phase: "checking", question, answer: text, attempt } },
    },
    effects: [{ type: "check", question, answer: text, attempt }],
  }
}

function send(state: SetupState, kind: InterviewKind, question: string, text: string): SetupTransition {
  const attempt = state.attempt + 1
  const interview = { ...state.progress[kind], question }

  return {
    state: {
      ...state,
      attempt,
      progress: { ...state.progress, [kind]: interview },
      screen: { type: "interview", kind, turn: { phase: "thinking", attempt } },
    },
    effects: [{ type: "interview.send", kind, text, attempt }, { type: "save" }],
  }
}

function recordTurn(state: SetupState, kind: InterviewKind, turn: InterviewTurn): SetupState {
  const interview = state.progress[kind]

  return { ...state, progress: { ...state.progress, [kind]: { ...interview, turns: [...interview.turns, turn] } } }
}

// The answer to retry after a failed send: the last recorded one, when the model never replied to it.
function pendingAnswer(interview: Interview) {
  const last = interview.turns.at(-1)

  return last && last.question === interview.question ? last.answer : undefined
}

function startDrafting(state: SetupState): SetupTransition {
  const attempt = state.attempt + 1

  return {
    state: {
      ...state,
      attempt,
      progress: { ...state.progress, resume: "drafting" },
      screen: { type: "drafting", attempt, failed: false },
    },
    effects: [{ type: "draft", attempt }, { type: "save" }],
  }
}

function toReview(state: SetupState): SetupTransition {
  const first = gaps(state.progress.documents)[0]?.slot ?? "brand"

  return saved({
    ...state,
    progress: { ...state.progress, resume: "review" },
    screen: { type: "review", selected: first, editing: false, gap: { phase: "idle" } },
  })
}

function answerGap(state: SetupState, index: number, text: string): SetupTransition {
  const gap = gaps(state.progress.documents)[index]

  if (!gap || !text.trim()) return { state, effects: [] }
  const documents = fillGap(state.progress.documents, gap, text)

  return saved({ ...state, progress: { ...state.progress, documents } })
}

function uploaded(state: SetupState, files: readonly UploadFile[]): Documents {
  const documents = { ...state.progress.documents }
  files.forEach((file) => {
    if (file.slot) documents[file.slot] = file.text.trim()
  })

  return documents
}

function to(state: SetupState, screen: Screen): SetupTransition {
  return { state: { ...state, screen }, effects: [] }
}

function saved(state: SetupState): SetupTransition {
  return { state, effects: [{ type: "save" }] }
}

function unchanged(state: SetupState): SetupTransition {
  return { state, effects: [] }
}

// Selectors: components branch only on these.

export const selectStep = (state: SetupState) => {
  const screen = state.screen

  if (screen.type === "interview") return screen.kind === "business" ? 1 : 2

  if (screen.type === "drafting" || screen.type === "name") return 1

  if (screen.type === "review" || screen.type === "finishing" || screen.type === "done") return 3

  return 0
}

export const selectGaps = (state: SetupState) => gaps(state.progress.documents)

export const selectChecks = (state: SetupState, kind: InterviewKind) =>
  state.progress[kind].turns
    .flatMap((turn) => (turn.check ? [turn.check] : []))
    .slice(-3)
    .toReversed()

export const selectQuestionCount = (state: SetupState, kind: InterviewKind) => state.progress[kind].turns.length + 1

export const selectDocumentsFilled = (state: SetupState) =>
  SLOTS.filter((slot) => state.progress.documents[slot].trim()).length
