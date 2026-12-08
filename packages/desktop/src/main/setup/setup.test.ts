import { describe, expect, test } from "bun:test"
import { DIGEST_SOURCE_CHARS, summarize } from "./digest"
import { parseEnv, setupEnvFromValues } from "./env"

describe("setup.env", () => {
  test("reads keys, ignoring comments, blanks, quotes and export", () => {
    const values = parseEnv(
      [
        "# keys for setup",
        "",
        "export COMPOSIO_API_KEY='ck_1'",
        'OPENAI_API_KEY = "sk_2" ',
        "EMPTY=",
        "not a line",
      ].join("\n"),
    )

    expect(values).toEqual({ COMPOSIO_API_KEY: "ck_1", OPENAI_API_KEY: "sk_2" })
  })

  test("maps auth configs to accounts and leaves missing keys unset", () => {
    expect(setupEnvFromValues({ COMPOSIO_AUTH_CONFIG_OUTLOOK_CALENDAR: "ac_1", OPENAI_API_KEY: "" })).toEqual({
      composioKey: undefined,
      openaiKey: undefined,
      authConfigs: { outlookcalendar: "ac_1" },
    })
  })
})

describe("account digest", () => {
  test("keeps one line of chosen fields per record, including nested ones", () => {
    const data = {
      data: {
        messages: [
          { subject: "Wholesale order", from: { emailAddress: { address: "cafe@example.com" } }, body: "secret" },
          { subject: "Market stall", id: "2" },
        ],
      },
    }

    expect(summarize("Gmail", data)).toBe(
      "## Gmail\n- subject: Wholesale order | from.emailAddress.address: cafe@example.com\n- subject: Market stall",
    )
  })

  test("caps each account and returns nothing when no record is readable", () => {
    const many = { items: Array.from({ length: 500 }, (_, index) => ({ name: `File ${index} `.repeat(10) })) }

    expect(summarize("Drive", many).length).toBeLessThanOrEqual(DIGEST_SOURCE_CHARS + "## Drive\n".length)
    expect(summarize("Drive", { items: [{ id: "1" }] })).toBe("")
  })
})
