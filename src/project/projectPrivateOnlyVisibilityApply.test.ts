import { describe, expect, test } from "bun:test"
import { projectPrivateOnlyVisibilityApply } from "./projectPrivateOnlyVisibilityApply.js"

describe("projectPrivateOnlyVisibilityApply", () => {
  test("defaults an unset route on a wonder1.de host to private for any owner", () => {
    const input = {
      schemaVersion: 2,
      owner: "shared",
      name: "agency-skyline",
      services: [{ id: "preview-web", caddy: { domains: ["agency-skyline.wonder1.de"], port: 3000 } }],
    }
    expect(projectPrivateOnlyVisibilityApply(input)).toMatchObject({
      services: [{ caddy: { domains: ["agency-skyline.wonder1.de"], port: 3000, networkVisibility: "private" } }],
    })
  })

  test("applies to a top-level caddy record too", () => {
    const applied: unknown = projectPrivateOnlyVisibilityApply({ caddy: { domains: ["app.wonder1.de"] } })
    expect(applied).toEqual({
      caddy: { domains: ["app.wonder1.de"], networkVisibility: "private" },
    })
  })

  test("leaves explicit visibility, other zones, and domain-less routes unchanged", () => {
    const explicitPublic: unknown = { caddy: { domains: ["app.wonder1.de"], networkVisibility: "public" } }
    expect(projectPrivateOnlyVisibilityApply(explicitPublic)).toBe(explicitPublic)
    const otherZone: unknown = { caddy: { domains: ["app.contentoren.de"] } }
    expect(projectPrivateOnlyVisibilityApply(otherZone)).toBe(otherZone)
    const noDomains: unknown = { caddy: { port: 3000 } }
    expect(projectPrivateOnlyVisibilityApply(noDomains)).toBe(noDomains)
  })

  test("passes malformed input through", () => {
    expect(projectPrivateOnlyVisibilityApply(undefined)).toBeUndefined()
    expect(projectPrivateOnlyVisibilityApply([])).toEqual([])
  })
})
