import { Effect } from "effect"
import { scoped } from "../native/logging"
import { readSetupEnv } from "./env"

const TRANSCRIBE_URL = "https://api.openai.com/v1/audio/transcriptions"

const TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe"

const TRANSCRIBE_TIMEOUT_MS = 60_000
/** About ten minutes of compressed speech; a longer answer is refused rather than sent. */

const MAX_AUDIO_BYTES = 24 * 1024 * 1024

const EXTENSIONS = new Map([
  ["audio/webm", "webm"],
  ["audio/ogg", "ogg"],
  ["audio/mp4", "m4a"],
])

export class TranscribeError extends Error {}

// One spoken answer to text, with the OpenAI key from `setup.env`. The audio never leaves main except to OpenAI.
export const transcribe = Effect.fn("Setup.transcribe")(function* (audio: Uint8Array, mime: string) {
  const key = readSetupEnv().openaiKey

  if (!key) return yield* Effect.die(new TranscribeError("voice is not set up"))

  if (audio.byteLength === 0) return ""

  if (audio.byteLength > MAX_AUDIO_BYTES) return yield* Effect.die(new TranscribeError("answer too long"))
  const type = mime.split(";")[0] ?? "audio/webm"
  const form = new FormData()
  form.append("model", TRANSCRIBE_MODEL)
  form.append("response_format", "text")
  form.append("file", new Blob([new Uint8Array(audio)], { type }), `answer.${EXTENSIONS.get(type) ?? "webm"}`)

  const response = yield* Effect.tryPromise(() =>
    fetch(TRANSCRIBE_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
    }),
  ).pipe(Effect.orDie)

  if (!response.ok) {
    yield* scoped("setup", Effect.logWarning("transcription failed", { status: response.status }))

    return yield* Effect.die(new TranscribeError(`transcription failed (${response.status})`))
  }

  return (yield* Effect.tryPromise(() => response.text()).pipe(Effect.orDie)).trim()
})
