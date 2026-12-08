import { describe, expect, test } from "bun:test"
import { parseCheck, parseMatch, latestReply } from "./ai"
import { businessFile, emptyDocuments, fillGap, gaps, oneLine, slotFromName, splitDraft, type Slot } from "./documents"

describe("business documents", () => {
  test.each([
    [
      "markdown headings",
      "## 1. Brand context\nA\n## 2. Voice and tone\nB\n## 3. Current priorities\nC\n## 4. AI instruction guide\nD",
    ],
    [
      "bold titles",
      "**Brand context**\nA\n\n**Voice and tone**\nB\n\n**Current priorities**\nC\n\n**AI instruction guide**\nD",
    ],
    [
      "numbered lines, out of order",
      "2) Voice and tone:\nB\n1) Brand context:\nA\n4) AI instruction guide\nD\n3) Current priorities\nC",
    ],
  ])("splits a draft written with %s", (_name, text) => {
    expect(splitDraft(text)).toEqual({ brand: "A", voice: "B", priorities: "C", instructions: "D" })
  })

  test("keeps a draft with no recognizable titles whole", () => {
    expect(splitDraft("  Just one note.  ")).toEqual({
      brand: "Just one note.",
      voice: "",
      priorities: "",
      instructions: "",
    })
  })

  test("finds gaps and answers each in place", () => {
    const documents = { ...emptyDocuments(), brand: "Founded 2019 [CHECK]\n- Team size: [ASK ME]" }
    const [check, ask] = gaps(documents)

    expect(gaps(documents).map((gap) => [gap.kind, gap.line])).toEqual([
      ["CHECK", 0],
      ["ASK ME", 1],
    ])
    expect(fillGap(documents, ask!, " four ").brand).toBe("Founded 2019 [CHECK]\n- Team size: four")
    expect(fillGap(documents, check!, "yes, March").brand).toBe("Founded 2019 (yes, March)\n- Team size: [ASK ME]")
    expect(fillGap(documents, ask!, "   ")).toBe(documents)
  })

  test("writes one notes file with only the filled documents", () => {
    const file = businessFile(" Crumb & Co ", { ...emptyDocuments(), brand: "We bake.", work: "Mornings." })

    expect(file).toBe(
      "# Crumb & Co: business notes\n\nThese notes describe the business I run and how I want you to work with me. Use them in every conversation.\n\n## Brand context\n\nWe bake.\n\n## How I work\n\nMornings.",
    )
  })

  test.each([
    ["Brand one-pager.pdf", "brand"],
    ["tone-of-voice.docx", "voice"],
    ["Q3 goals.md", "priorities"],
    ["assistant rules.txt", "instructions"],
    ["how_i_work.md", "work"],
    ["invoice.pdf", undefined],
  ] satisfies [string, Slot | undefined][])("guesses the slot of %s from its name", (name, slot) => {
    expect(slotFromName(name)).toBe(slot)
  })

  test("describes the business in one line from its name and brand context", () => {
    expect(oneLine("Crumb", "## About:\n[ASK ME] size\n- We bake sourdough for cafes.")).toBe(
      "Crumb, We bake sourdough for cafes.",
    )
  })
})

describe("model replies", () => {
  test.each([
    ["plain JSON", '{"verdict":"fits","note":"Matches your calendar.","source":"Google Calendar"}', "fits"],
    [
      "a code fence",
      'Sure:\n```json\n{"verdict":"conflict","note":"Email says otherwise.","source":"Gmail"}\n```',
      "conflict",
    ],
  ] as const)("reads a check from %s", (_name, text, verdict) => {
    expect(parseCheck(text)?.verdict).toBe(verdict)
  })

  test.each([
    ["no verdict", '{"verdict":"none","note":"","source":""}'],
    ["an empty note", '{"verdict":"fits","note":"  ","source":"Gmail"}'],
    ["prose", "I could not tell."],
  ])("shows no check for %s", (_name, text) => {
    expect(parseCheck(text)).toBeUndefined()
  })

  test("matches each file to at most one slot", () => {
    expect(parseMatch('{"0":"brand","1":"brand","2":"none","3":"work"}', 5)).toEqual([
      "brand",
      undefined,
      undefined,
      "work",
      undefined,
    ])
    expect(parseMatch("no idea", 2)).toEqual([undefined, undefined])
  })

  test("takes the newest assistant text, not one from before the last message", () => {
    const text = (value: string) => [{ type: "text", text: value }]

    const messages = [
      { type: "assistant", content: text("  ") },
      { type: "assistant", content: text("New question?") },
      { type: "user", content: text("answer") },
      { type: "assistant", content: text("Old question?") },
    ]

    // SAFETY: latestReply reads only each message's type and its text parts, which these carry.
    expect(latestReply(messages as never)).toBe("New question?")
    // SAFETY: as above.
    expect(latestReply([messages[2], messages[3]] as never)).toBeUndefined()
  })
})
