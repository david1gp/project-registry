import { describe, expect, test } from "bun:test"
import { projectPrivateOnlyDomainIs } from "./projectPrivateOnlyDomainIs.js"

describe("projectPrivateOnlyDomainIs", () => {
  test("matches the wonder1.de apex and any host under it, case and trailing dot insensitive", () => {
    expect(projectPrivateOnlyDomainIs("wonder1.de")).toBe(true)
    expect(projectPrivateOnlyDomainIs("agency-skyline.wonder1.de")).toBe(true)
    expect(projectPrivateOnlyDomainIs("Preview.Filmschauspielschule.WONDER1.de.")).toBe(true)
  })

  test("does not match other zones or look-alike suffixes", () => {
    expect(projectPrivateOnlyDomainIs("agency-skyline.contentoren.de")).toBe(false)
    expect(projectPrivateOnlyDomainIs("notwonder1.de")).toBe(false)
    expect(projectPrivateOnlyDomainIs("wonder1.de.example.com")).toBe(false)
  })

  test("rejects non-string input", () => {
    expect(projectPrivateOnlyDomainIs(undefined)).toBe(false)
    expect(projectPrivateOnlyDomainIs(42)).toBe(false)
  })
})
