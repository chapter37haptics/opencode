import { Effect } from "effect"
import { SetupRpcs } from "../../shared/ipc-rpc"
import { connect, digest, disconnect, status } from "../setup/accounts"
import { finish, loadProgress, saveProgress } from "../setup/progress"
import { transcribe } from "../setup/transcribe"

export const setupHandlers = SetupRpcs.toLayer(
  Effect.succeed(
    SetupRpcs.of({
      SetupGetStatus: () => status(),
      SetupConnectAccount: ({ account }) => connect(account),
      SetupDisconnectAccount: ({ account }) => disconnect(account),
      SetupAccountDigest: () => digest(),
      SetupTranscribe: ({ audio, mime }) => transcribe(audio, mime),
      SetupLoadProgress: () => loadProgress(),
      SetupSaveProgress: ({ progress }) => saveProgress(progress),
      SetupFinish: ({ business }) => finish(business).pipe(Effect.orDie),
    }),
  ),
)
