import { homedir } from "node:os"
import path from "node:path"
import { Effect, FileSystem, Option, Schema } from "effect"
import { scoped } from "../native/logging"
import { getStore } from "../storage/store"

const PROGRESS_KEY = "businessSetupProgress"

const decodeString = Schema.decodeUnknownOption(Schema.String)

export const BUSINESS_FILE = "BUSINESS.md"

/** The global config folder the bundled server reads `AGENTS.md` and `BUSINESS.md` from. */
export function globalConfigDirectory() {
  if (process.env.OPENCODE_CONFIG_DIR) return process.env.OPENCODE_CONFIG_DIR

  return path.join(process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config"), "opencode")
}

export const loadProgress = Effect.fn("Setup.loadProgress")(function* () {
  return Option.getOrNull(decodeString(getStore().get(PROGRESS_KEY)))
})

export const saveProgress = Effect.fn("Setup.saveProgress")(function* (progress: string) {
  getStore().set(PROGRESS_KEY, progress)
})

// Every later chat reads this file (see packages/core/src/config/plugin/instruction.ts). Setup is over once it is
// written, so its saved progress goes too.
export const finish = Effect.fn("Setup.finish")(function* (business: string) {
  const fs = yield* FileSystem.FileSystem
  const directory = globalConfigDirectory()
  const file = path.join(directory, BUSINESS_FILE)

  yield* fs.makeDirectory(directory, { recursive: true })
  yield* fs.writeFileString(`${file}.tmp`, business)
  yield* fs.rename(`${file}.tmp`, file)
  getStore().delete(PROGRESS_KEY)
  yield* scoped("setup", Effect.logInfo("business setup finished", { file }))

  return file
})
