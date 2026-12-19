import { describe, expect, test } from "bun:test"
import { caddyPagesRedirectsParse } from "./caddyPagesRedirectsParse.js"

describe("caddyPagesRedirectsParse", () => {
  test("parses static rules with explicit and default status, skipping comments and blanks", () => {
    const parsed = caddyPagesRedirectsParse(
      [
        "# comment",
        "",
        "/leistungen/online-marketing/linkedin-ads /leistungen/online-marketing/social-media-advertising 301",
        "   /old   /new   ",
        "/preise/design-video https://contentoren.de/preise#design-video 301",
        "/favicon.ico /favicon.svg 302\r",
      ].join("\n"),
    )
    expect(parsed.warnings).toEqual([])
    expect(parsed.redirects).toEqual([
      {
        from: "/leistungen/online-marketing/linkedin-ads",
        to: "/leistungen/online-marketing/social-media-advertising",
        status: 301,
      },
      { from: "/old", to: "/new", status: 302 },
      { from: "/preise/design-video", to: "https://contentoren.de/preise#design-video", status: 301 },
      { from: "/favicon.ico", to: "/favicon.svg", status: 302 },
    ])
  })

  test("accepts splats, placeholders, every redirect status and 200 rewrites", () => {
    const parsed = caddyPagesRedirectsParse(
      [
        "/en/courses/* /de/kurse/:splat 301",
        "/blog/:year/:slug /posts/:slug 308",
        "/a /b 303",
        "/c /d 307",
        "/customers/* /spa 200",
      ].join("\n"),
    )
    expect(parsed.warnings).toEqual([])
    expect(parsed.redirects.map((redirect) => redirect.status)).toEqual([301, 308, 303, 307, 200])
  })

  test("skips invalid lines with line numbers and reasons, never content", () => {
    const parsed = caddyPagesRedirectsParse(
      [
        "/only-one-field",
        "/a /b 301 extra",
        "/a /b 404",
        "/a /b 3o1",
        "relative /b 301",
        "/a?x=1 /b 301",
        "/a /b{env.HOME} 301",
        "/x/*/y/* /z 301",
        "/a https://example.com/spa 200",
        "/a spa 200",
        "/a //evil.example 301",
        "/a ftp://example.com 301",
        "/{x} /b 301",
        "/:a/:a /b 301",
      ].join("\n"),
    )
    expect(parsed.redirects).toEqual([{ from: "/a", to: "/b{env.HOME}", status: 301 }])
    expect(parsed.warnings.map((warning) => warning.line)).toEqual([1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14])
    for (const warning of parsed.warnings) expect(warning.reason).not.toContain("/a")
  })

  test("caps static and dynamic rules like Pages", () => {
    const lines: string[] = []
    for (let index = 0; index < 2_005; index += 1) lines.push(`/s${index} /t 301`)
    for (let index = 0; index < 105; index += 1) lines.push(`/d${index}/* /t 301`)
    lines.push(`/${"x".repeat(1_001)} /t 301`)
    const parsed = caddyPagesRedirectsParse(lines.join("\n"))
    expect(parsed.redirects.filter((redirect) => redirect.from.includes("*"))).toHaveLength(100)
    expect(parsed.redirects.filter((redirect) => !redirect.from.includes("*"))).toHaveLength(2_000)
    expect(parsed.warnings).toHaveLength(11)
    expect(parsed.warnings.at(-1)?.reason).toBe("rule longer than 1000 characters")
  })
})
