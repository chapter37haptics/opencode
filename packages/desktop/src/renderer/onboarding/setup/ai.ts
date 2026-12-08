import type { OpenCodeClient, SessionMessageInfo } from "@opencode/client/promise"
import { Option, Schema } from "effect"
import { checkPrompt, matchPrompt, EXTRACT_PROMPT } from "./prompts"
import { SLOTS, type Slot } from "./documents"

const REPLY_TIMEOUT_MS = 5 * 60_000

// Setup's model calls run in sessions on the bundled server, with the owner's default model and every tool denied:
// the interviewer only talks. The sessions are removed once setup ends.
const NO_TOOLS = [{ action: "*", resource: "*", effect: "deny" as const }]

export type SetupApi = OpenCodeClient

export async function createSession(api: SetupApi, directory: string, title: string, signal?: AbortSignal) {
  const session = await api.session.create(
    { location: { directory }, title, metadata: { businessSetup: true }, permissions: NO_TOOLS },
    { signal },
  )

  return session.id
}

/** Sends one message and returns the model's reply once the session settles. An empty reply is an error. */
export async function send(
  api: SetupApi,
  sessionID: string,
  text: string,
  signal?: AbortSignal,
  files?: { uri: string; name: string }[],
) {
  const options = { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(REPLY_TIMEOUT_MS)]) : undefined }
  await api.session.prompt({ sessionID, text, files }, options)
  await api.experimental.session.wait({ sessionID }, options)
  const reply = latestReply((await api.message.list({ sessionID, order: "desc", limit: 10 }, options)).data)

  if (!reply) throw new Error("The assistant did not answer.")

  return reply
}

/** The newest finished assistant text, newest first in `messages`. */
export function latestReply(messages: readonly SessionMessageInfo[]) {
  for (const message of messages) {
    if (message.type === "user") return undefined

    if (message.type !== "assistant") continue

    const text = message.content
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("\n")
      .trim()

    if (text) return text
  }

  return undefined
}

export async function removeSessions(api: SetupApi, ids: readonly string[]) {
  await Promise.allSettled(ids.map((sessionID) => api.session.remove({ sessionID })))
}

const Check = Schema.Struct({
  verdict: Schema.Literals(["fits", "conflict", "none"]),
  note: Schema.String,
  source: Schema.String,
})

export type Check = typeof Check.Type

const decodeCheck = Schema.decodeUnknownOption(Schema.fromJsonString(Check))

/** The first `{...}` in a reply, so a model that wraps its JSON in prose or a code fence still parses. */
export function jsonObject(text: string) {
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")

  return start >= 0 && end > start ? text.slice(start, end + 1) : ""
}

export function parseCheck(text: string): Check | undefined {
  const value = Option.getOrUndefined(decodeCheck(jsonObject(text)))

  return value && value.verdict !== "none" && value.note.trim() ? value : undefined
}

/** Compares one answer with the owner's accounts in a throwaway session. Never fails the interview. */
export async function checkAnswer(
  api: SetupApi,
  directory: string,
  input: { question: string; answer: string; digest: string },
  signal?: AbortSignal,
) {
  if (!input.digest.trim()) return undefined

  try {
    const session = await createSession(api, directory, "Business setup check", signal)

    const reply = await send(api, session, checkPrompt(input), signal).finally(() => removeSessions(api, [session]))

    return parseCheck(reply)
  } catch {
    return undefined
  }
}

const decodeMatch = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Literals([...SLOTS, "none"]))),
)

export function parseMatch(text: string, count: number) {
  const value = Option.getOrUndefined(decodeMatch(jsonObject(text))) ?? {}
  const used = new Set<Slot>()

  return Array.from({ length: count }, (_, index) => {
    const slot = value[String(index)]

    if (!slot || slot === "none" || used.has(slot)) return undefined
    used.add(slot)

    return slot
  })
}

export async function matchDocuments(
  api: SetupApi,
  directory: string,
  files: readonly { name: string; text: string }[],
  signal?: AbortSignal,
) {
  const session = await createSession(api, directory, "Business setup documents", signal)

  try {
    return parseMatch(await send(api, session, matchPrompt(files), signal), files.length)
  } finally {
    await removeSessions(api, [session])
  }
}

/** Text from a PDF or Word file, read by the model; plain text files never come here. */
export async function extractText(
  api: SetupApi,
  directory: string,
  file: { name: string; mime: string; base64: string },
  signal?: AbortSignal,
) {
  const session = await createSession(api, directory, "Business setup documents", signal)

  try {
    return await send(api, session, EXTRACT_PROMPT, signal, [
      { uri: `data:${file.mime};base64,${file.base64}`, name: file.name },
    ])
  } finally {
    await removeSessions(api, [session])
  }
}
