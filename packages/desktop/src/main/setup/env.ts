import { readFileSync } from "node:fs"
import path from "node:path"
import electron from "electron"
import type { SetupAccountID } from "../../shared/ipc-rpc/setup"

/** The secrets business setup needs, read from `setup.env` in the app's data folder (never logged). */
export type SetupEnv = {
  readonly composioKey?: string
  readonly openaiKey?: string
  /** Read-only auth configs made in the Composio dashboard; without one, Composio's managed sign-in is used. */
  readonly authConfigs: Partial<Record<SetupAccountID, string>>
}

export const SETUP_ENV_FILE = "setup.env"

const AUTH_CONFIG_VARS: Record<SetupAccountID, string> = {
  gmail: "COMPOSIO_AUTH_CONFIG_GMAIL",
  outlook: "COMPOSIO_AUTH_CONFIG_OUTLOOK",
  googlecalendar: "COMPOSIO_AUTH_CONFIG_GOOGLECALENDAR",
  outlookcalendar: "COMPOSIO_AUTH_CONFIG_OUTLOOK_CALENDAR",
  googledrive: "COMPOSIO_AUTH_CONFIG_GOOGLEDRIVE",
  onedrive: "COMPOSIO_AUTH_CONFIG_ONEDRIVE",
}

/** `KEY=value` lines; `#` comments, blank lines, `export ` and surrounding quotes are allowed. */
export function parseEnv(text: string) {
  return Object.fromEntries(
    text.split(/\r?\n/).flatMap((line) => {
      const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line)

      if (!match || line.trimStart().startsWith("#")) return []
      const value = match[2].replace(/^(['"])(.*)\1$/, "$2")

      return value ? [[match[1], value] as const] : []
    }),
  )
}

export function setupEnvFromValues(values: Readonly<Record<string, string | undefined>>): SetupEnv {
  const entries = Object.entries(AUTH_CONFIG_VARS).flatMap(([account, name]) =>
    values[name] ? [[account, values[name]] as const] : [],
  )

  return {
    composioKey: values.COMPOSIO_API_KEY || undefined,
    openaiKey: values.OPENAI_API_KEY || undefined,
    authConfigs: Object.fromEntries(entries),
  }
}

// Read on each use, so a file the owner adds while the app runs works without a restart. The file wins over the
// process environment.
export function readSetupEnv(): SetupEnv {
  const file = path.join(electron.app.getPath("userData"), SETUP_ENV_FILE)

  const text = (() => {
    try {
      return readFileSync(file, "utf8")
    } catch {
      return ""
    }
  })()

  return setupEnvFromValues({ ...process.env, ...parseEnv(text) })
}
