import { Schema } from "effect"
import { Rpc, RpcGroup } from "effect/rpc"
import { Transferable } from "effect/workers"

// Business setup: the voice-first first-launch flow. Keys and account tokens stay in main; the renderer only names an
// account and gets back plain results.

export const SetupAccountID = Schema.Literals([
  "gmail",
  "outlook",
  "googlecalendar",
  "outlookcalendar",
  "googledrive",
  "onedrive",
])

export type SetupAccountID = typeof SetupAccountID.Type

export const SetupStatus = Schema.Struct({
  /** Composio is set up on this machine, so accounts can be connected. */
  accounts: Schema.Boolean,
  /** A speech-to-text key is set up, so answers can be spoken. */
  voice: Schema.Boolean,
  connected: Schema.Array(SetupAccountID),
})

export type SetupStatus = typeof SetupStatus.Type

export const SetupConnectResult = Schema.Literals(["connected", "failed", "timeout"])

export type SetupConnectResult = typeof SetupConnectResult.Type

export const SetupGetStatus = Rpc.make("SetupGetStatus", { success: SetupStatus })

// Opens the provider's sign-in in the browser and answers once it finishes. The renderer cancels the call to stop
// waiting.
export const SetupConnectAccount = Rpc.make("SetupConnectAccount", {
  payload: { account: SetupAccountID },
  success: SetupConnectResult,
})

export const SetupDisconnectAccount = Rpc.make("SetupDisconnectAccount", { payload: { account: SetupAccountID } })

// A short, capped summary of recent email, calendar and files from every connected account. Read-only.
export const SetupAccountDigest = Rpc.make("SetupAccountDigest", { success: Schema.String })

export const SetupTranscribe = Rpc.make("SetupTranscribe", {
  payload: { audio: Transferable.Uint8Array, mime: Schema.String },
  success: Schema.String,
})

// The renderer owns the shape of its saved progress; main keeps it as text so a quit resumes where it stopped.
export const SetupLoadProgress = Rpc.make("SetupLoadProgress", { success: Schema.NullOr(Schema.String) })

export const SetupSaveProgress = Rpc.make("SetupSaveProgress", { payload: { progress: Schema.String } })

// Writes the owner's documents where every later chat reads them, and ends setup.
export const SetupFinish = Rpc.make("SetupFinish", {
  payload: { business: Schema.String },
  success: Schema.String,
})

export const SetupRpcs = RpcGroup.make(
  SetupGetStatus,
  SetupConnectAccount,
  SetupDisconnectAccount,
  SetupAccountDigest,
  SetupTranscribe,
  SetupLoadProgress,
  SetupSaveProgress,
  SetupFinish,
)
