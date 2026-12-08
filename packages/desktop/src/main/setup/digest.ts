// Turns an account read into a few short lines for the interview to compare answers with. Only chosen text fields are
// kept: subjects, short previews, names and dates, never whole messages or file contents.

// SAFETY: each tool answers with its own JSON shape, which Composio does not type and which changes between toolkit
// versions. The walk below treats it as untrusted data: it only reads string fields by name, never trusts a shape, and
// caps what it keeps.
/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-object-parameters, anti-slop/no-runtime-typeof -- see SAFETY above */

/** Each account adds at most this much to the digest the interview sees. */
export const DIGEST_SOURCE_CHARS = 4000

// Keeps the fields an interview can check an answer against, as `key: value` lines, capped per account.
const KEEP = new Set([
  "subject",
  "summary",
  "name",
  "from",
  "sender",
  "snippet",
  "bodyPreview",
  "preview",
  "messageText",
  "location",
  "dateTime",
  "date",
  "messageTimestamp",
  "receivedDateTime",
  "modifiedTime",
  "lastModifiedDateTime",
  "address",
])

export function summarize(label: string, data: unknown) {
  const lines: string[] = []
  const size = { chars: 0 }

  // One line per record: its kept strings, including ones a level or two down (`start.dateTime`, `from.emailAddress`).
  const fields = (value: object, prefix: string, depth: number): string[] =>
    Object.entries(value).flatMap(([name, item]) => {
      if (typeof item === "string") return KEEP.has(name) && item.trim() ? [`${prefix}${name}: ${clean(item)}`] : []

      if (item && typeof item === "object" && !Array.isArray(item) && depth < 2)
        return fields(item, `${prefix}${name}.`, depth + 1)

      return []
    })

  const walk = (value: unknown) => {
    if (size.chars >= DIGEST_SOURCE_CHARS || !value || typeof value !== "object") return

    if (Array.isArray(value)) return value.forEach(walk)
    const pairs = fields(value, "", 0)

    if (pairs.length) {
      const line = `- ${pairs.join(" | ")}`
      lines.push(line)
      size.chars += line.length
    }

    // Records sit in lists somewhere inside the tool's response.
    Object.values(value).forEach((item) => {
      if (Array.isArray(item) || (item && typeof item === "object" && !pairs.length)) walk(item)
    })
  }

  walk(data)

  if (!lines.length) return ""

  return `## ${label}\n${lines.join("\n").slice(0, DIGEST_SOURCE_CHARS)}`
}

function clean(value: string) {
  return value.replace(/\s+/g, " ").trim().slice(0, 200)
}
