import type { OpenCodeClient } from "@opencode/client/promise"
import { useLanguage } from "@opencode/app/desktop"
import { Loader } from "@opencode/ui/loader"
import { Spinner } from "@opencode/ui/spinner"
import { For, Match, Show, Switch, createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js"
import type { SetupAccountID } from "../../../shared/ipc-rpc/setup"
import type { ElectronAPI } from "../../api-types"
import { checkAnswer, createSession, extractText, matchDocuments, removeSessions, send } from "./ai"
import { SLOTS, businessFile, oneLine, slotFromName, type Slot } from "./documents"
import {
  createSetupState,
  parseProgress,
  newProgress,
  selectChecks,
  selectGaps,
  selectQuestionCount,
  selectStep,
  transitionSetup,
  type InterviewKind,
  type SetupEffect,
  type SetupEvent,
  type SetupState,
  type UploadFile,
} from "./machine"
import { DRAFT_PROMPT, brainDumpPrompt, howIWorkPrompt } from "./prompts"
import { MicrophoneError, startRecording, type Recording } from "./recorder"
import "./setup.css"

const ACCOUNTS: readonly { id: SetupAccountID; name: string; kind: "email" | "calendar" | "files" }[] = [
  { id: "gmail", name: "Gmail", kind: "email" },
  { id: "outlook", name: "Outlook", kind: "email" },
  { id: "googlecalendar", name: "Google Calendar", kind: "calendar" },
  { id: "outlookcalendar", name: "Outlook Calendar", kind: "calendar" },
  { id: "googledrive", name: "Google Drive", kind: "files" },
  { id: "onedrive", name: "OneDrive", kind: "files" },
]

const TEXT_FILES = new Set(["md", "markdown", "txt", "text"])

const MODEL_FILES = new Map([
  ["pdf", "application/pdf"],
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
])

type ActiveRecording = { readonly attempt: number; readonly recording: Recording }

export type SetupResult = "finished" | "skipped"

/**
 * The voice-first business setup, full window. It owns its machine and runs its effects: account sign-ins and the
 * transcription through main, the interviews as sessions on the bundled server.
 */
export function BusinessSetup(props: {
  api: ElectronAPI
  sdk: OpenCodeClient
  directory: string
  onDone: (result: SetupResult) => void
}) {
  const language = useLanguage()
  const [appState, setAppState] = createSignal<SetupState>(createSetupState(untrack(() => props.directory)))
  const queue: SetupEvent[] = []
  const controller = new AbortController()
  const connects = new Map<SetupAccountID, AbortController>()
  // The recording in progress, held outside the machine: it owns the microphone.
  let active: ActiveRecording | undefined
  const [level, setLevel] = createSignal(0)
  const levels = setInterval(() => setLevel(active?.recording.level() ?? 0), 80)

  const dispatch = (event: SetupEvent) => {
    queue.push(event)

    if (queue.length === 1) drain()
  }

  const drain = () => {
    const event = queue[0]

    if (!event) return

    try {
      const next = transitionSetup(untrack(appState), event)
      setAppState(next.state)
      next.effects.forEach((effect) =>
        Promise.try(() => run(effect)).catch((error) =>
          console.error("[desktop-setup] effect failed", { effect: effect.type, error }),
        ),
      )
    } finally {
      queue.shift()
    }

    drain()
  }

  const current = () => untrack(appState)
  const signal = controller.signal

  const interviewSession = async (kind: InterviewKind) => {
    const id = current().progress[kind].sessionID

    if (!id) throw new Error("no interview session")

    return id
  }

  const run = async (effect: SetupEffect) => {
    switch (effect.type) {
      case "connect": {
        const abort = new AbortController()
        connects.set(effect.account, abort)

        return props.api
          .setupConnectAccount(effect.account, AbortSignal.any([abort.signal, signal]))
          .then(
            (result) => dispatch({ type: "account.result", account: effect.account, result }),
            () => dispatch({ type: "account.result", account: effect.account, result: "failed" }),
          )
          .finally(() => connects.delete(effect.account))
      }

      case "disconnect":
        return props.api.setupDisconnectAccount(effect.account)

      case "load-digest":
        return props.api.setupAccountDigest().then(
          (digest) => dispatch({ type: "digest.loaded", digest }),
          () => undefined,
        )

      case "interview.start": {
        const progress = current().progress

        const text =
          effect.kind === "business"
            ? brainDumpPrompt(progress.name)
            : howIWorkPrompt(oneLine(progress.name, progress.documents.brand))

        return createSession(props.sdk, progress.directory, language.t("desktop.setup.title"), signal)
          .then(async (sessionID) => {
            const reply = await send(props.sdk, sessionID, text, signal)
            dispatch({ type: "interview.started", attempt: effect.attempt, sessionID, reply })
          })
          .catch(() => dispatch({ type: "step.failed", attempt: effect.attempt }))
      }

      case "interview.send":
        return interviewSession(effect.kind)
          .then((sessionID) => send(props.sdk, sessionID, effect.text, signal))
          .then(
            (reply) => dispatch({ type: "interview.replied", attempt: effect.attempt, reply }),
            () => dispatch({ type: "step.failed", attempt: effect.attempt }),
          )

      case "check": {
        const state = current()

        const check = await checkAnswer(
          props.sdk,
          state.progress.directory,
          { question: effect.question, answer: effect.answer, digest: state.digest },
          signal,
        )

        return dispatch({ type: "answer.checked", attempt: effect.attempt, check })
      }

      case "draft":
        return interviewSession("business")
          .then((sessionID) => send(props.sdk, sessionID, DRAFT_PROMPT, signal))
          .then(
            (draft) => dispatch({ type: "draft.done", attempt: effect.attempt, draft }),
            () => dispatch({ type: "step.failed", attempt: effect.attempt }),
          )

      case "record.start":
        return startRecording().then(
          (recording) => {
            // The owner stopped or left while the microphone was opening.
            if (selectRecordingAttempt(current()) !== effect.attempt) return recording.cancel()
            active = { attempt: effect.attempt, recording }
          },
          (error) => {
            console.warn(
              "[desktop-setup] microphone unavailable",
              error instanceof MicrophoneError ? error.message : error,
            )
            dispatch({ type: "record.failed", attempt: effect.attempt })
          },
        )

      case "record.stop": {
        const stopping = active

        if (!stopping || stopping.attempt !== effect.attempt)
          return dispatch({ type: "step.failed", attempt: effect.attempt })

        active = undefined

        return stopping.recording
          .stop()
          .then((audio) => props.api.setupTranscribe(audio.audio, audio.mime))
          .then(
            (text) => dispatch({ type: "transcribed", attempt: effect.attempt, text }),
            () => dispatch({ type: "step.failed", attempt: effect.attempt }),
          )
      }

      case "record.cancel":
        active?.recording.cancel()
        active = undefined

        return

      case "upload.pick":
        return pickDocuments(effect.attempt)

      case "finish":
        return finish(effect.skipped, effect.attempt)

      case "save":
        return props.api.setupSaveProgress(JSON.stringify(current().progress))
    }
  }

  const pickDocuments = async (attempt: number) => {
    const picked = await props.api
      .openFilePicker({
        multiple: true,
        title: language.t("desktop.setup.upload.dialogTitle"),
        extensions: [...TEXT_FILES, ...MODEL_FILES.keys()],
      })
      .catch(() => null)

    if (!picked) return dispatch({ type: "upload.read", attempt, files: [] })

    try {
      const directory = current().progress.directory

      // A file that cannot be read is left out; the rest still fill their slots.
      const read = await Promise.all(
        picked.files
          .map(async (file): Promise<UploadFile | undefined> => {
            const bytes = new Uint8Array(await props.api.readPickedFile(picked.token, file.path))
            const extension = file.name.split(".").at(-1)?.toLowerCase() ?? ""
            const mime = MODEL_FILES.get(extension)

            const text = mime
              ? await extractText(props.sdk, directory, { name: file.name, mime, base64: base64(bytes) }, signal)
              : new TextDecoder().decode(bytes)

            return text.trim() ? { name: file.name, text, slot: slotFromName(file.name) } : undefined
          })
          .map((reading) => reading.catch(() => undefined)),
      )

      const files = read.filter((file) => file !== undefined)

      if (picked.files.length && !files.length) return dispatch({ type: "step.failed", attempt })
      const matched = await matchDocuments(props.sdk, directory, files, signal).catch(() => undefined)
      const slotted = matched ? files.map((file, index) => ({ ...file, slot: matched[index] ?? file.slot })) : files

      dispatch({ type: "upload.read", attempt, files: dedupeSlots(slotted) })
    } catch {
      dispatch({ type: "step.failed", attempt })
    } finally {
      void props.api.releasePickedFiles(picked.token)
    }
  }

  const finish = async (skipped: boolean, attempt: number) => {
    const progress = current().progress
    const sessions = [progress.business.sessionID, progress.how.sessionID].filter((id) => id !== undefined)

    // The interview chats go either way, so they never show in the owner's chat list. A skipped setup keeps its
    // answers and documents; its interviews start again if the owner comes back.
    void removeSessions(props.sdk, sessions)

    if (skipped) {
      const kept = {
        ...progress,
        skipped: true,
        business: { turns: progress.business.turns },
        how: { turns: progress.how.turns },
      }

      await props.api.setupSaveProgress(JSON.stringify(kept)).catch(() => undefined)
      dispatch({ type: "finished", attempt })

      return props.onDone("skipped")
    }

    try {
      await props.api.setupFinish(businessFile(progress.name, progress.documents))
    } catch {
      return dispatch({ type: "step.failed", attempt })
    }

    dispatch({ type: "finished", attempt })
    props.onDone("finished")
  }

  onMount(() => {
    void Promise.all([props.api.setupLoadProgress(), props.api.setupGetStatus()]).then(
      ([saved, status]) => {
        const progress = parseProgress(saved)
        dispatch({
          type: "loaded",
          progress: progress && !progress.skipped ? progress : newProgress(props.directory),
          accounts: status.accounts,
          voice: status.voice,
          connected: status.connected,
        })
      },
      () =>
        dispatch({
          type: "loaded",
          progress: newProgress(props.directory),
          accounts: false,
          voice: false,
          connected: [],
        }),
    )
  })

  onCleanup(() => {
    clearInterval(levels)
    controller.abort()
    connects.forEach((abort) => abort.abort())
    active?.recording.cancel()
  })

  const t = language.t
  const screen = () => appState().screen

  const step = () => selectStep(appState())

  const interviewScreen = () => {
    const current = screen()

    return current.type === "interview" ? current : undefined
  }

  const draftingScreen = () => {
    const current = screen()

    return current.type === "drafting" ? current : undefined
  }

  const uploadScreen = () => {
    const current = screen()

    return current.type === "upload" ? current : undefined
  }

  const steps = [
    "desktop.setup.step.connect",
    "desktop.setup.step.business",
    "desktop.setup.step.how",
    "desktop.setup.step.review",
  ] as const

  return (
    <div class="business-setup" role="dialog" aria-modal="true" aria-labelledby="business-setup-title">
      <header class="business-setup__header">
        <span id="business-setup-title" class="business-setup__brand">
          {t("desktop.setup.title")}
        </span>
        <ol class="business-setup__steps" aria-label={t("desktop.setup.stepsLabel")}>
          <For each={steps}>
            {(key, index) => (
              <li
                classList={{
                  "business-setup__step": true,
                  "business-setup__step--current": index() === step(),
                  "business-setup__step--done": index() < step(),
                }}
                aria-current={index() === step() ? "step" : undefined}
              >
                {t(key)}
              </li>
            )}
          </For>
        </ol>
        <button
          type="button"
          class="business-setup__link"
          disabled={screen().type === "finishing"}
          onClick={() => dispatch({ type: "skip" })}
        >
          {t("desktop.setup.skip")}
        </button>
      </header>

      <main class="business-setup__main">
        <Switch>
          <Match when={screen().type === "loading" || screen().type === "done"}>
            <div class="business-setup__center">
              <Loader />
            </div>
          </Match>
          <Match when={screen().type === "welcome"}>
            <Welcome state={appState()} dispatch={dispatch} />
          </Match>
          <Match when={screen().type === "name"}>
            <NameStep dispatch={dispatch} initial={appState().progress.name} />
          </Match>
          <Match when={interviewScreen()} keyed>
            {(interview) => <Interview state={appState()} screen={interview} dispatch={dispatch} level={level()} />}
          </Match>
          <Match when={draftingScreen()} keyed>
            {(drafting) => <Drafting failed={drafting.failed} dispatch={dispatch} />}
          </Match>
          <Match when={screen().type === "review" || screen().type === "finishing"}>
            <Review state={appState()} dispatch={dispatch} />
          </Match>
          <Match when={uploadScreen()} keyed>
            {(upload) => <Upload screen={upload} dispatch={dispatch} />}
          </Match>
        </Switch>
      </main>
    </div>
  )
}

function selectRecordingAttempt(state: SetupState) {
  const screen = state.screen

  if (screen.type === "interview" && screen.turn.phase === "recording") return screen.turn.attempt

  if (screen.type === "review" && screen.gap.phase === "recording") return screen.gap.attempt

  return undefined
}

function dedupeSlots(files: UploadFile[]) {
  const used = new Set<Slot>()

  return files.map((file) => {
    if (!file.slot || used.has(file.slot)) return { ...file, slot: undefined }
    used.add(file.slot)

    return file
  })
}

function base64(bytes: Uint8Array) {
  const chunks: string[] = []

  for (let index = 0; index < bytes.length; index += 0x8000)
    chunks.push(String.fromCharCode(...bytes.subarray(index, index + 0x8000)))

  return btoa(chunks.join(""))
}

type Dispatch = (event: SetupEvent) => void

function MicIcon(props: { size?: number }) {
  return (
    <svg
      width={props.size ?? 22}
      height={props.size ?? 22}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      aria-hidden="true"
    >
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="3"
      stroke-linecap="round"
      aria-hidden="true"
    >
      <path d="M5 12l5 5 9-10" />
    </svg>
  )
}

function AccountIcon(props: { kind: "email" | "calendar" | "files" }) {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <Switch>
        <Match when={props.kind === "email"}>
          <path d="M4 6h16v12H4z" />
          <path d="M4 7l8 6 8-6" />
        </Match>
        <Match when={props.kind === "calendar"}>
          <rect x="4" y="5" width="16" height="15" rx="2" />
          <path d="M4 10h16M9 3v4M15 3v4" />
        </Match>
        <Match when={props.kind === "files"}>
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        </Match>
      </Switch>
    </svg>
  )
}

function Welcome(props: { state: SetupState; dispatch: Dispatch }) {
  const language = useLanguage()
  const t = language.t
  const accounts = () => props.state.accounts

  return (
    <div class="business-setup__welcome">
      <div class="business-setup__intro">
        <h1 class="business-setup__title business-setup__title--hero">{t("desktop.setup.welcome.title")}</h1>
        <p class="business-setup__muted business-setup__lead">{t("desktop.setup.welcome.body")}</p>
      </div>
      <section class="business-setup__panel" aria-labelledby="business-setup-accounts">
        <div class="business-setup__panel-head">
          <h2 id="business-setup-accounts" class="business-setup__h2">
            {t("desktop.setup.accounts.title")}
          </h2>
          <span class="business-setup__chip">
            {language.plural("desktop.setup.accounts.connected", accounts().connected.length)}
          </span>
        </div>
        <Show when={!accounts().available}>
          <p class="business-setup__muted">{t("desktop.setup.accounts.unavailable")}</p>
        </Show>
        <div class="business-setup__tiles">
          <For each={ACCOUNTS}>
            {(account) => {
              const connected = () => accounts().connected.includes(account.id)
              const connecting = () => accounts().connecting.includes(account.id)
              const failed = () => accounts().failed.includes(account.id)

              return (
                <div
                  classList={{
                    "business-setup__tile": true,
                    "business-setup__tile--connected": connected(),
                    "business-setup__tile--failed": failed(),
                  }}
                >
                  <span class="business-setup__tile-icon">
                    <AccountIcon kind={account.kind} />
                  </span>
                  <span class="business-setup__tile-text">
                    <span class="business-setup__tile-name">{account.name}</span>
                    <span class="business-setup__muted business-setup__small">
                      {failed()
                        ? t("desktop.setup.accounts.failed")
                        : connecting()
                          ? t("desktop.setup.accounts.connecting")
                          : t(`desktop.setup.accounts.${account.kind}`)}
                    </span>
                  </span>
                  <Switch>
                    <Match when={connected()}>
                      <button
                        type="button"
                        class="business-setup__connected"
                        aria-label={t("desktop.setup.accounts.disconnect", { name: account.name })}
                        onClick={() => props.dispatch({ type: "account.disconnect", account: account.id })}
                      >
                        <CheckIcon />
                        {t("desktop.setup.accounts.isConnected")}
                      </button>
                    </Match>
                    <Match when={connecting()}>
                      <Loader />
                    </Match>
                    <Match when={true}>
                      <button
                        type="button"
                        class="business-setup__pill"
                        disabled={!accounts().available}
                        onClick={() => props.dispatch({ type: "account.connect", account: account.id })}
                      >
                        {failed() ? t("desktop.setup.accounts.retry") : t("desktop.setup.accounts.connect")}
                      </button>
                    </Match>
                  </Switch>
                </div>
              )
            }}
          </For>
        </div>
        <p class="business-setup__muted business-setup__small business-setup__row">
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z" />
          </svg>
          {t("desktop.setup.accounts.readOnly")}
        </p>
      </section>
      <div class="business-setup__actions">
        <button
          type="button"
          class="business-setup__primary business-setup__primary--large"
          onClick={() => props.dispatch({ type: "talk" })}
        >
          <MicIcon />
          {t("desktop.setup.welcome.talk")}
        </button>
        <button
          type="button"
          class="business-setup__secondary business-setup__primary--large"
          onClick={() => props.dispatch({ type: "upload.open" })}
        >
          {t("desktop.setup.welcome.upload")}
        </button>
      </div>
      <span class="business-setup__muted business-setup__small">{t("desktop.setup.welcome.time")}</span>
    </div>
  )
}

function NameStep(props: { dispatch: Dispatch; initial: string }) {
  const t = useLanguage().t
  const [name, setName] = createSignal(untrack(() => props.initial))
  let input: HTMLInputElement | undefined

  onMount(() => input?.focus())

  return (
    <form
      class="business-setup__center business-setup__name"
      onSubmit={(event) => {
        event.preventDefault()
        props.dispatch({ type: "name.submit", name: name() })
      }}
    >
      <h1 class="business-setup__title">{t("desktop.setup.name.title")}</h1>
      <label class="business-setup__sr" for="business-setup-name">
        {t("desktop.setup.name.label")}
      </label>
      <input
        ref={input}
        id="business-setup-name"
        class="business-setup__input"
        value={name()}
        autocomplete="organization"
        onInput={(event) => setName(event.currentTarget.value)}
      />
      <div class="business-setup__actions">
        <button type="submit" class="business-setup__primary" disabled={!name().trim()}>
          {t("desktop.setup.name.continue")}
        </button>
        <button type="button" class="business-setup__secondary" onClick={() => props.dispatch({ type: "back" })}>
          {t("desktop.setup.back")}
        </button>
      </div>
    </form>
  )
}

function Interview(props: {
  state: SetupState
  screen: Extract<SetupState["screen"], { type: "interview" }>
  dispatch: Dispatch
  level: number
}) {
  const language = useLanguage()
  const t = language.t
  const turn = () => props.screen.turn
  const kind = () => props.screen.kind
  const [typed, setTyped] = createSignal("")

  const question = () => {
    const current = turn()

    return "question" in current ? current.question : undefined
  }

  const typing = () => {
    const current = turn()

    return current.phase === "answering" && current.input.mode === "typing"
  }

  const notice = () => {
    const current = turn()

    if (current.phase !== "answering" || current.input.mode !== "typing") return undefined

    if (current.input.reason === "microphone") return t("desktop.setup.interview.micBlocked")

    if (current.input.reason === "unavailable" || !props.state.voice)
      return t("desktop.setup.interview.voiceUnavailable")

    return undefined
  }

  const checks = createMemo(() => selectChecks(props.state, kind()))
  const hasAccounts = () => props.state.accounts.connected.length > 0

  return (
    <div class="business-setup__split">
      <section class="business-setup__stage" aria-live="polite">
        <Show when={question()} fallback={<StageWaiting turn={turn()} />}>
          {(text) => (
            <>
              <span class="business-setup__chip">
                {t("desktop.setup.interview.count", { count: selectQuestionCount(props.state, kind()) })}
              </span>
              <h1 class="business-setup__title business-setup__question">{text()}</h1>
              <p class="business-setup__muted business-setup__lead">
                {kind() === "business"
                  ? t("desktop.setup.interview.hintBusiness")
                  : t("desktop.setup.interview.hintHow")}
              </p>
            </>
          )}
        </Show>

        <Switch>
          <Match when={turn().phase === "failed"}>
            <p class="business-setup__notice" role="alert">
              {t("desktop.setup.interview.failed")}
            </p>
            <button type="button" class="business-setup__primary" onClick={() => props.dispatch({ type: "retry" })}>
              {t("desktop.setup.interview.retry")}
            </button>
          </Match>
          <Match when={turn().phase === "checking"}>
            <StageWaiting turn={turn()} />
          </Match>
          <Match when={turn().phase === "transcribing"}>
            <div class="business-setup__row">
              <Loader />
              <span>{t("desktop.setup.interview.transcribing")}</span>
            </div>
          </Match>
          <Match when={turn().phase === "recording"}>
            <button
              type="button"
              class="business-setup__mic business-setup__mic--live"
              aria-label={t("desktop.setup.interview.micStop")}
              onClick={() => props.dispatch({ type: "record.stop" })}
            >
              <span class="business-setup__mic-ring" style={{ transform: `scale(${1 + props.level * 0.8})` }} />
              <span class="business-setup__mic-core">
                <MicIcon size={48} />
              </span>
            </button>
            <div class="business-setup__row" aria-hidden="true">
              <span class="business-setup__level">
                <span style={{ width: `${Math.round(props.level * 100)}%` }} />
              </span>
              <span class="business-setup__strong">{t("desktop.setup.interview.listening")}</span>
            </div>
            <div class="business-setup__actions">
              <button
                type="button"
                class="business-setup__primary"
                onClick={() => props.dispatch({ type: "record.stop" })}
              >
                {t("desktop.setup.interview.micStop")}
              </button>
              <button
                type="button"
                class="business-setup__secondary"
                onClick={() => props.dispatch({ type: "record.cancel" })}
              >
                {t("desktop.setup.interview.cancelRecording")}
              </button>
            </div>
          </Match>
          <Match when={turn().phase === "answering" && !typing()}>
            <button
              type="button"
              class="business-setup__mic"
              aria-label={t("desktop.setup.interview.micStart")}
              onClick={() => props.dispatch({ type: "record.start" })}
            >
              <span class="business-setup__mic-core">
                <MicIcon size={48} />
              </span>
            </button>
            <span class="business-setup__muted">{t("desktop.setup.interview.tapToTalk")}</span>
            <div class="business-setup__actions">
              <button
                type="button"
                class="business-setup__link"
                onClick={() => props.dispatch({ type: "input.typing" })}
              >
                {t("desktop.setup.interview.typeInstead")}
              </button>
              <button
                type="button"
                class="business-setup__link"
                onClick={() => props.dispatch({ type: "interview.finish" })}
              >
                {kind() === "business"
                  ? t("desktop.setup.interview.finishBusiness")
                  : t("desktop.setup.interview.finishHow")}
              </button>
            </div>
          </Match>
          <Match when={typing()}>
            <Show when={notice()}>{(text) => <p class="business-setup__notice">{text()}</p>}</Show>
            <form
              class="business-setup__typed"
              onSubmit={(event) => {
                event.preventDefault()
                props.dispatch({ type: "answer.submit", text: typed() })
                setTyped("")
              }}
            >
              <label class="business-setup__muted business-setup__small" for="business-setup-answer">
                {t("desktop.setup.interview.answerLabel")}
              </label>
              <textarea
                id="business-setup-answer"
                class="business-setup__textarea"
                rows={4}
                value={typed()}
                onInput={(event) => setTyped(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey))
                    event.currentTarget.form?.requestSubmit()
                }}
              />
              <div class="business-setup__actions">
                <button type="submit" class="business-setup__primary" disabled={!typed().trim()}>
                  {t("desktop.setup.interview.send")}
                </button>
                <Show when={props.state.voice}>
                  <button
                    type="button"
                    class="business-setup__link"
                    onClick={() => props.dispatch({ type: "input.voice" })}
                  >
                    {t("desktop.setup.interview.talkInstead")}
                  </button>
                </Show>
                <button
                  type="button"
                  class="business-setup__link"
                  onClick={() => props.dispatch({ type: "interview.finish" })}
                >
                  {kind() === "business"
                    ? t("desktop.setup.interview.finishBusiness")
                    : t("desktop.setup.interview.finishHow")}
                </button>
              </div>
            </form>
          </Match>
        </Switch>
      </section>

      <Show when={hasAccounts()}>
        <aside class="business-setup__aside">
          <div class="business-setup__panel">
            <h2 class="business-setup__h3">{t("desktop.setup.checks.title")}</h2>
            <Show
              when={checks().length}
              fallback={<p class="business-setup__muted business-setup__small">{t("desktop.setup.checks.empty")}</p>}
            >
              <For each={checks()}>
                {(check) => (
                  <div
                    classList={{
                      "business-setup__check": true,
                      "business-setup__check--conflict": check.verdict === "conflict",
                    }}
                  >
                    <span class="business-setup__check-label">
                      <span class="business-setup__dot">{check.verdict === "fits" ? <CheckIcon /> : "?"}</span>
                      {check.verdict === "fits" ? t("desktop.setup.checks.fits") : t("desktop.setup.checks.conflict")}
                    </span>
                    <span>{check.note}</span>
                    <Show when={check.source}>
                      <span class="business-setup__small business-setup__check-source">{check.source}</span>
                    </Show>
                  </div>
                )}
              </For>
            </Show>
          </div>
        </aside>
      </Show>
    </div>
  )
}

function StageWaiting(props: { turn: Extract<SetupState["screen"], { type: "interview" }>["turn"] }) {
  const t = useLanguage().t

  return (
    <Show when={props.turn.phase === "thinking" || props.turn.phase === "checking"}>
      <div class="business-setup__row business-setup__waiting">
        <Spinner />
        <span>
          {props.turn.phase === "checking"
            ? t("desktop.setup.interview.checking")
            : "question" in props.turn
              ? t("desktop.setup.interview.thinking")
              : t("desktop.setup.interview.starting")}
        </span>
      </div>
    </Show>
  )
}

function Drafting(props: { failed: boolean; dispatch: Dispatch }) {
  const t = useLanguage().t

  return (
    <div class="business-setup__center business-setup__drafting">
      <span class="business-setup__chip">{t("desktop.setup.drafting.badge")}</span>
      <h1 class="business-setup__title">{t("desktop.setup.drafting.title")}</h1>
      <p class="business-setup__muted business-setup__lead">{t("desktop.setup.drafting.body")}</p>
      <Show
        when={props.failed}
        fallback={
          <ul class="business-setup__progress">
            <For each={["brand", "voice", "priorities", "instructions"] as const}>
              {(slot) => (
                <li>
                  <Spinner />
                  {t(`desktop.setup.doc.${slot}`)}
                </li>
              )}
            </For>
          </ul>
        }
      >
        <p class="business-setup__notice" role="alert">
          {t("desktop.setup.drafting.failed")}
        </p>
        <button type="button" class="business-setup__primary" onClick={() => props.dispatch({ type: "retry" })}>
          {t("desktop.setup.interview.retry")}
        </button>
      </Show>
    </div>
  )
}

function Review(props: { state: SetupState; dispatch: Dispatch }) {
  const language = useLanguage()
  const t = language.t

  const screen = () => {
    const current = props.state.screen

    return current.type === "review" ? current : undefined
  }

  const finishing = () => props.state.screen.type === "finishing"
  const selected = () => screen()?.selected ?? "brand"
  const all = createMemo(() => selectGaps(props.state))
  const documents = () => props.state.progress.documents
  const [answer, setAnswer] = createSignal("")
  const gapState = () => screen()?.gap ?? { phase: "idle" as const }

  // Whether the gap at `index` is the one being answered, in `phase`.
  const answering = (phase: "recording" | "transcribing" | "typing", index: number) => {
    const current = gapState()

    return current.phase === phase && current.gap === index
  }

  return (
    <div class="business-setup__review">
      <div class="business-setup__review-head">
        <div class="business-setup__intro business-setup__intro--left">
          <h1 class="business-setup__title">{t("desktop.setup.review.title")}</h1>
          <p class="business-setup__muted business-setup__lead">{t("desktop.setup.review.body")}</p>
        </div>
        <button
          type="button"
          class="business-setup__primary"
          disabled={finishing()}
          onClick={() => props.dispatch({ type: "finish" })}
        >
          <Show when={finishing()} fallback={t("desktop.setup.review.finish")}>
            <Loader />
            {t("desktop.setup.review.finishing")}
          </Show>
        </button>
      </div>
      <div class="business-setup__split">
        <nav class="business-setup__docnav" aria-label={t("desktop.setup.review.documents")}>
          <For each={SLOTS}>
            {(slot) => {
              const count = () => all().filter((gap) => gap.slot === slot).length

              return (
                <button
                  type="button"
                  classList={{ "business-setup__doc": true, "business-setup__doc--current": slot === selected() }}
                  aria-current={slot === selected() ? "page" : undefined}
                  onClick={() => props.dispatch({ type: "review.select", slot })}
                >
                  <span class="business-setup__strong">{t(`desktop.setup.doc.${slot}`)}</span>
                  <span class="business-setup__small">
                    {!documents()[slot].trim()
                      ? t("desktop.setup.review.empty")
                      : count()
                        ? language.plural("desktop.setup.review.gaps", count())
                        : t("desktop.setup.review.complete")}
                  </span>
                </button>
              )
            }}
          </For>
          <button type="button" class="business-setup__link" onClick={() => props.dispatch({ type: "upload.open" })}>
            {t("desktop.setup.review.swap")}
          </button>
        </nav>
        <article class="business-setup__paper">
          <div class="business-setup__paper-head">
            <h2 class="business-setup__h2">{t(`desktop.setup.doc.${selected()}`)}</h2>
            <button
              type="button"
              class="business-setup__soft"
              onClick={() => props.dispatch({ type: "review.edit", editing: !screen()?.editing })}
            >
              {screen()?.editing ? t("desktop.setup.review.doneEditing") : t("desktop.setup.review.edit")}
            </button>
          </div>
          <Show
            when={screen()?.editing || !documents()[selected()].trim()}
            fallback={<div class="business-setup__doc-text">{documents()[selected()]}</div>}
          >
            <Show when={!documents()[selected()].trim()}>
              <p class="business-setup__paper-muted">{t("desktop.setup.review.emptyDocument")}</p>
            </Show>
            <textarea
              class="business-setup__paper-textarea"
              aria-label={t(`desktop.setup.doc.${selected()}`)}
              value={documents()[selected()]}
              onChange={(event) =>
                props.dispatch({ type: "review.change", slot: selected(), text: event.currentTarget.value })
              }
            />
          </Show>
          <For each={all()}>
            {(gap, index) => (
              <Show when={gap.slot === selected()}>
                <div class="business-setup__gap">
                  <span class="business-setup__tag">{gap.kind}</span>
                  <span class="business-setup__gap-text">{gap.text}</span>
                  <Switch>
                    <Match when={answering("recording", index())}>
                      <button
                        type="button"
                        class="business-setup__primary business-setup__primary--small"
                        onClick={() => props.dispatch({ type: "record.stop" })}
                      >
                        <MicIcon size={18} />
                        {t("desktop.setup.interview.micStop")}
                      </button>
                    </Match>
                    <Match when={answering("transcribing", index())}>
                      <Loader />
                    </Match>
                    <Match when={answering("typing", index())}>
                      <form
                        class="business-setup__gap-form"
                        onSubmit={(event) => {
                          event.preventDefault()
                          props.dispatch({ type: "gap.submit", gap: index(), text: answer() })
                          setAnswer("")
                        }}
                      >
                        <input
                          class="business-setup__gap-input"
                          aria-label={gap.text}
                          value={answer()}
                          onInput={(event) => setAnswer(event.currentTarget.value)}
                        />
                        <button
                          type="submit"
                          class="business-setup__primary business-setup__primary--small"
                          disabled={!answer().trim()}
                        >
                          {t("desktop.setup.review.save")}
                        </button>
                        <button
                          type="button"
                          class="business-setup__soft"
                          onClick={() => props.dispatch({ type: "gap.cancel" })}
                        >
                          {t("desktop.setup.review.cancel")}
                        </button>
                      </form>
                    </Match>
                    <Match when={true}>
                      <Show when={props.state.voice}>
                        <button
                          type="button"
                          class="business-setup__primary business-setup__primary--small"
                          disabled={gapState().phase !== "idle"}
                          onClick={() => props.dispatch({ type: "gap.record", gap: index() })}
                        >
                          <MicIcon size={18} />
                          {t("desktop.setup.review.answer")}
                        </button>
                      </Show>
                      <button
                        type="button"
                        class="business-setup__soft"
                        disabled={gapState().phase !== "idle"}
                        onClick={() => props.dispatch({ type: "gap.type", gap: index() })}
                      >
                        {t("desktop.setup.review.answerTyping")}
                      </button>
                    </Match>
                  </Switch>
                </div>
              </Show>
            )}
          </For>
        </article>
      </div>
    </div>
  )
}

function Upload(props: { screen: Extract<SetupState["screen"], { type: "upload" }>; dispatch: Dispatch }) {
  const t = useLanguage().t
  const reading = () => props.screen.phase === "reading"

  return (
    <div class="business-setup__center business-setup__upload">
      <h1 class="business-setup__title">{t("desktop.setup.upload.title")}</h1>
      <p class="business-setup__muted business-setup__lead">{t("desktop.setup.upload.body")}</p>
      <div class="business-setup__drop">
        <Show
          when={!reading()}
          fallback={
            <div class="business-setup__row">
              <Loader />
              {t("desktop.setup.upload.reading")}
            </div>
          }
        >
          <button type="button" class="business-setup__primary" onClick={() => props.dispatch({ type: "upload.pick" })}>
            {t("desktop.setup.upload.choose")}
          </button>
        </Show>
      </div>
      <Show when={props.screen.phase === "failed"}>
        <p class="business-setup__notice" role="alert">
          {t("desktop.setup.upload.failed")}
        </p>
      </Show>
      <div class="business-setup__slots">
        <For each={SLOTS}>
          {(slot) => {
            const index = () => props.screen.files.findIndex((file) => file.slot === slot)
            const file = () => props.screen.files[index()]

            return (
              <div classList={{ "business-setup__slot": true, "business-setup__slot--full": !!file() }}>
                <span class="business-setup__strong">{t(`desktop.setup.doc.${slot}`)}</span>
                <Show
                  when={file()}
                  fallback={
                    <>
                      <span class="business-setup__muted business-setup__small">
                        {t("desktop.setup.upload.nothing")}
                      </span>
                      <button
                        type="button"
                        class="business-setup__secondary business-setup__primary--small"
                        disabled={reading()}
                        onClick={() => props.dispatch({ type: "upload.talk", slot })}
                      >
                        {t("desktop.setup.upload.talk")}
                      </button>
                    </>
                  }
                >
                  {(current) => (
                    <>
                      <span class="business-setup__small">{current().name}</span>
                      <select
                        class="business-setup__select"
                        aria-label={t("desktop.setup.upload.move", { name: current().name })}
                        value={slot}
                        onChange={(event) => {
                          const value = event.currentTarget.value

                          props.dispatch({
                            type: "upload.move",
                            index: index(),
                            slot: SLOTS.find((item) => item === value),
                          })
                        }}
                      >
                        <For each={SLOTS}>
                          {(option) => <option value={option}>{t(`desktop.setup.doc.${option}`)}</option>}
                        </For>
                        <option value="none">{t("desktop.setup.upload.unmatched")}</option>
                      </select>
                    </>
                  )}
                </Show>
              </div>
            )
          }}
        </For>
      </div>
      <div class="business-setup__actions">
        <button
          type="button"
          class="business-setup__primary"
          disabled={reading()}
          onClick={() => props.dispatch({ type: "upload.continue" })}
        >
          {t("desktop.setup.upload.continue")}
        </button>
        <button
          type="button"
          class="business-setup__secondary"
          disabled={reading()}
          onClick={() => props.dispatch({ type: "back" })}
        >
          {t("desktop.setup.back")}
        </button>
      </div>
    </div>
  )
}
