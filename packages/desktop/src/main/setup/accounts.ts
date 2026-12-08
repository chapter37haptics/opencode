import { randomUUID } from "node:crypto"
import { Composio } from "@composio/core"
import { Effect, Option, Schema } from "effect"
import { SetupAccountID, type SetupConnectResult } from "../../shared/ipc-rpc/setup"
import { openExternalURL } from "../files"
import { scoped } from "../native/logging"
import { getStore } from "../storage/store"
import { summarize } from "./digest"
import { readSetupEnv } from "./env"

const USER_KEY = "businessSetupUser"

const ACCOUNTS_KEY = "businessSetupAccounts"

const CONNECT_TIMEOUT_MS = 5 * 60_000

const READ_TIMEOUT_MS = 20_000

const TOOLKITS: Record<SetupAccountID, string> = {
  gmail: "gmail",
  outlook: "outlook",
  googlecalendar: "googlecalendar",
  outlookcalendar: "outlook",
  googledrive: "googledrive",
  onedrive: "one_drive",
}

const LABELS: Record<SetupAccountID, string> = {
  gmail: "Gmail",
  outlook: "Outlook",
  googlecalendar: "Google Calendar",
  outlookcalendar: "Outlook Calendar",
  googledrive: "Google Drive",
  onedrive: "OneDrive",
}

/**
 * The only tools setup ever runs: one fixed read per account. The renderer cannot name a tool or its arguments, so
 * nothing here can send, change or delete anything in the owner's accounts.
 */
type ToolArgument = string | number | boolean | readonly string[]

export const DIGEST_READS: Record<SetupAccountID, (now: Date) => { slug: string; args: Record<string, ToolArgument> }> =
  {
    gmail: () => ({
      slug: "GMAIL_FETCH_EMAILS",
      args: { query: "newer_than:60d -category:promotions", max_results: 25, verbose: false, include_payload: false },
    }),
    outlook: () => ({
      slug: "OUTLOOK_LIST_MESSAGES",
      args: { top: 25, select: ["subject", "from", "receivedDateTime", "bodyPreview"] },
    }),
    googlecalendar: (now) => ({
      slug: "GOOGLECALENDAR_EVENTS_LIST",
      args: {
        timeMin: days(now, -30),
        timeMax: days(now, 30),
        singleEvents: true,
        orderBy: "startTime",
        maxResults: 60,
        fields: "items(summary,start,end,location)",
      },
    }),
    outlookcalendar: (now) => ({
      slug: "OUTLOOK_GET_CALENDAR_VIEW",
      args: {
        start_datetime: days(now, -30),
        end_datetime: days(now, 30),
        top: 60,
        select: ["subject", "start", "end"],
      },
    }),
    googledrive: () => ({
      slug: "GOOGLEDRIVE_FIND_FILE",
      args: { q: "trashed = false", orderBy: "modifiedTime desc", pageSize: 30, fields: "files(name,modifiedTime)" },
    }),
    onedrive: () => ({
      slug: "ONE_DRIVE_ONEDRIVE_LIST_ITEMS",
      args: { top: 30, select: ["name", "lastModifiedDateTime"] },
    }),
  }

const Connections = Schema.Record(SetupAccountID, Schema.String)

const decodeConnections = Schema.decodeUnknownOption(Connections)

const decodeString = Schema.decodeUnknownOption(Schema.String)

function days(now: Date, offset: number) {
  return new Date(now.getTime() + offset * 86_400_000).toISOString()
}

function connections(): Partial<Record<SetupAccountID, string>> {
  return Option.getOrElse(decodeConnections(getStore().get(ACCOUNTS_KEY)), () => ({}))
}

function setConnection(account: SetupAccountID, id: string | undefined) {
  const { [account]: _, ...rest } = connections()
  getStore().set(ACCOUNTS_KEY, id ? { ...rest, [account]: id } : rest)
}

// One random id per install. Composio only uses it to group this machine's connections.
function userID() {
  const current = Option.getOrUndefined(decodeString(getStore().get(USER_KEY)))

  if (current) return current
  const next = `setup-${randomUUID()}`
  getStore().set(USER_KEY, next)

  return next
}

function client() {
  const key = readSetupEnv().composioKey

  return key ? new Composio({ apiKey: key }) : undefined
}

export const status = Effect.fn("Setup.status")(function* () {
  const env = readSetupEnv()

  return {
    accounts: !!env.composioKey,
    voice: !!env.openaiKey,
    connected: Object.keys(connections()).filter(Schema.is(SetupAccountID)),
  }
})

export const connect = Effect.fn("Setup.connect")(function* (
  account: SetupAccountID,
): Effect.fn.Return<SetupConnectResult> {
  const composio = client()

  if (!composio) return "failed"
  const config = readSetupEnv().authConfigs[account]
  const user = userID()

  const request = yield* Effect.tryPromise(() =>
    config ? composio.connectedAccounts.link(user, config) : composio.toolkits.authorize(user, TOOLKITS[account]),
  ).pipe(Effect.option)

  const started = Option.getOrUndefined(request)

  if (!started?.redirectUrl) {
    yield* scoped("setup", Effect.logWarning("account sign-in could not start", { account }))

    return "failed"
  }

  const opened = yield* openExternalURL(started.redirectUrl)

  if (!opened) return "failed"
  const id = started.id

  return yield* Effect.tryPromise({
    // The SDK polls until the sign-in finishes; interrupting this call (the renderer cancelled) stops waiting.
    try: () => composio.connectedAccounts.waitForConnection(id, CONNECT_TIMEOUT_MS),
    catch: (error) => error,
  }).pipe(
    Effect.map((connected): SetupConnectResult => {
      setConnection(account, connected.id)

      return "connected"
    }),
    Effect.catch((error) =>
      scoped("setup", Effect.logWarning("account sign-in did not finish", { account, error })).pipe(
        Effect.as<SetupConnectResult>(String(error).toLowerCase().includes("timeout") ? "timeout" : "failed"),
      ),
    ),
  )
})

export const disconnect = Effect.fn("Setup.disconnect")(function* (account: SetupAccountID) {
  const id = connections()[account]

  if (!id) return
  setConnection(account, undefined)
  const composio = client()

  // Forgotten here first, so a failed delete still leaves nothing for setup to read from.
  if (composio)
    yield* Effect.tryPromise(() => composio.connectedAccounts.delete(id)).pipe(
      Effect.catch((error) => scoped("setup", Effect.logWarning("account delete failed", { account, error }))),
    )
})

export const digest = Effect.fn("Setup.digest")(function* () {
  const composio = client()

  if (!composio) return ""
  const user = userID()
  const now = new Date()

  const parts = yield* Effect.forEach(
    Object.entries(connections()).flatMap(([account, id]) =>
      Schema.is(SetupAccountID)(account) && id ? [[account, id] as const] : [],
    ),
    ([account, id]) => {
      const read = DIGEST_READS[account](now)

      return Effect.tryPromise(() =>
        composio.tools.execute(
          read.slug,
          { userId: user, connectedAccountId: id, arguments: read.args, dangerouslySkipVersionCheck: true },
          { signal: AbortSignal.timeout(READ_TIMEOUT_MS) },
        ),
      ).pipe(
        Effect.map((result) => (result.successful ? summarize(LABELS[account], result.data) : "")),
        Effect.catch((error) =>
          scoped("setup", Effect.logWarning("account read failed", { account, error })).pipe(Effect.as("")),
        ),
      )
    },
    { concurrency: "unbounded" },
  )

  return parts.filter(Boolean).join("\n\n")
})
