// The owner's five business documents: pure helpers for splitting a draft, finding gaps, filling one in and writing
// the single BUSINESS.md every later chat reads.

export const SLOTS = ["brand", "voice", "priorities", "instructions", "work"] as const

export type Slot = (typeof SLOTS)[number]

export type Documents = Record<Slot, string>

/** Document titles as the model writes them; also the headings in BUSINESS.md. */
export const SLOT_TITLES: Record<Slot, string> = {
  brand: "Brand context",
  voice: "Voice and tone",
  priorities: "Current priorities",
  instructions: "AI instruction guide",
  work: "How I work",
}

export const emptyDocuments = (): Documents => ({ brand: "", voice: "", priorities: "", instructions: "", work: "" })

type Drafted = Exclude<Slot, "work">

const DRAFTED: readonly Drafted[] = ["brand", "voice", "priorities", "instructions"]

// A heading line that names one of the four drafted documents: `## 1. Brand context`, `**Voice and tone**`, `3) Current
// priorities:`. Matching is by title, so the model's numbering and markup do not matter.
const titleLine = (slot: Drafted) =>
  new RegExp(`^[#>*_\\s]*(?:\\d+[.)]\\s*)?[*_]*${SLOT_TITLES[slot].replace(/ /g, "\\s+")}\\b[^\\n]*$`, "im")

/** Splits the four-document draft by its titles. A title the model left out yields an empty document. */
export function splitDraft(text: string): Pick<Documents, Drafted> {
  const found = DRAFTED.flatMap((slot) => {
    const match = titleLine(slot).exec(text)

    return match ? [{ slot, start: match.index, body: match.index + match[0].length }] : []
  }).toSorted((a, b) => a.start - b.start)

  const parts: Pick<Documents, Drafted> = { brand: "", voice: "", priorities: "", instructions: "" }

  // Nothing recognizable: keep the whole draft rather than lose it.
  if (!found.length) return { ...parts, brand: text.trim() }

  found.forEach((item, index) => {
    parts[item.slot] = text.slice(item.body, found[index + 1]?.start ?? text.length).trim()
  })

  return parts
}

const GAP = /\[(ASK ME|CHECK)\]/

export type Gap = {
  readonly slot: Slot
  readonly line: number
  readonly kind: "ASK ME" | "CHECK"
  readonly text: string
}

/** Each line still marked [ASK ME] or [CHECK], in document order. */
export function gaps(documents: Documents): Gap[] {
  return SLOTS.flatMap((slot) =>
    documents[slot].split("\n").flatMap((text, line) => {
      const match = GAP.exec(text)

      return match
        ? [{ slot, line, kind: match[1] === "CHECK" ? "CHECK" : "ASK ME", text: text.replace(/^[\s*-]+/, "").trim() }]
        : []
    }),
  )
}

/** Answers one gap in place: [ASK ME] becomes the answer; a [CHECK] line keeps its claim and notes the answer. */
export function fillGap(documents: Documents, gap: Gap, answer: string): Documents {
  const lines = documents[gap.slot].split("\n")
  const current = lines[gap.line]
  const value = answer.trim()

  if (current === undefined || !value || !GAP.test(current)) return documents

  lines[gap.line] =
    gap.kind === "ASK ME"
      ? current.replace("[ASK ME]", value)
      : `${current.replace(/\s*\[CHECK\]\s*/, " ").trimEnd()} (${value})`

  return { ...documents, [gap.slot]: lines.join("\n") }
}

/** The one file the assistant reads in every later chat. */
export function businessFile(name: string, documents: Documents) {
  const heading = name.trim() ? `# ${name.trim()}: business notes` : "# Business notes"

  const intro =
    "These notes describe the business I run and how I want you to work with me. Use them in every conversation."

  return [
    heading,
    intro,
    ...SLOTS.flatMap((slot) =>
      documents[slot].trim() ? [`## ${SLOT_TITLES[slot]}\n\n${documents[slot].trim()}`] : [],
    ),
  ].join("\n\n")
}

// A first guess from the file name; the model's match replaces it when it answers.
export function slotFromName(name: string): Slot | undefined {
  const value = name.toLowerCase()

  if (/brand|about|company|context|one[- ]?pager/.test(value)) return "brand"

  if (/(?<![a-z])(voice|tone)|style|fingerprint/.test(value)) return "voice"

  if (/priorit|goal|plan|focus|okr/.test(value)) return "priorities"

  if (/instruction|assistant|\bai\b|rules|prompt/.test(value)) return "instructions"

  if (/how[- _]?i[- _]?work|work|habit|schedule|routine/.test(value)) return "work"

  return undefined
}

/** A short line about the business for the how-I-work prompt, from its name and brand context. */
export function oneLine(name: string, brand: string) {
  const first = brand
    .split("\n")
    .map((line) => line.replace(/^[\s#*>-]+/, "").trim())
    .find((line) => line && !GAP.test(line) && !/:$/.test(line))

  return [name.trim(), first].filter(Boolean).join(", ").slice(0, 200)
}
