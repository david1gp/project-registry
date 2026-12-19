import { describe, expect, test } from "bun:test"
import { caddyPagesHeadersParse } from "./caddyPagesHeadersParse.js"

describe("caddyPagesHeadersParse", () => {
  test("parses path blocks with set and detach lines", () => {
    const parsed = caddyPagesHeadersParse(
      [
        "# Private event routes",
        "/ifa2026*",
        "  X-Robots-Tag: noindex, nofollow, noarchive",
        "",
        "/assets/*",
        "\tCache-Control: public, max-age=31536000, immutable",
        "  ! ETag",
        "/llms.txt",
        "  Content-Type: text/plain; charset=utf-8",
        "  Link: <https://example.com/a>; rel=preload",
        "/users/:id",
        "  X-User: :id",
      ].join("\n"),
    )
    expect(parsed.warnings).toEqual([])
    expect(parsed.headers).toEqual([
      { pattern: "/ifa2026*", set: [["X-Robots-Tag", "noindex, nofollow, noarchive"]], detach: [] },
      { pattern: "/assets/*", set: [["Cache-Control", "public, max-age=31536000, immutable"]], detach: ["ETag"] },
      {
        pattern: "/llms.txt",
        set: [
          ["Content-Type", "text/plain; charset=utf-8"],
          ["Link", "<https://example.com/a>; rel=preload"],
        ],
        detach: [],
      },
      { pattern: "/users/:id", set: [["X-User", ":id"]], detach: [] },
    ])
  })

  test("skips invalid lines and whole blocks of invalid patterns", () => {
    const parsed = caddyPagesHeadersParse(
      [
        "  X-Orphan: 1",
        "https://example.com/*",
        "  X-Host: 1",
        "/ok",
        "  no separator",
        "  Bad Name: 1",
        "  : empty",
        "  !",
        "  X-Fine: yes",
        "/empty",
      ].join("\n"),
    )
    expect(parsed.headers).toEqual([{ pattern: "/ok", set: [["X-Fine", "yes"]], detach: [] }])
    expect(parsed.warnings).toEqual([
      { line: 1, reason: "header line before any path pattern" },
      { line: 2, reason: "unsupported path pattern" },
      { line: 5, reason: "expected `Name: value`" },
      { line: 6, reason: "invalid header name" },
      { line: 7, reason: "expected `Name: value`" },
      { line: 8, reason: "invalid header name" },
    ])
  })

  test("caps rules at 100", () => {
    const lines: string[] = []
    for (let index = 0; index < 102; index += 1) lines.push(`/p${index}`, "  X-A: 1")
    const parsed = caddyPagesHeadersParse(lines.join("\n"))
    expect(parsed.headers).toHaveLength(100)
    expect(parsed.warnings).toHaveLength(2)
    expect(parsed.warnings[0]?.reason).toBe("more than 100 header rules")
  })
})
