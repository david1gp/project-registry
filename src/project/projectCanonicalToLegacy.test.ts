import { describe, expect, test } from "bun:test"
import { projectCanonicalToLegacy } from "./projectCanonicalToLegacy.js"

describe("projectCanonicalToLegacy", () => {
  test("converts a canonical project with pagesDomains to legacy form without them", () => {
    const result = projectCanonicalToLegacy({
      schemaVersion: 2,
      owner: "shared",
      name: "freewebkatalog",
      services: [],
      pagesDomains: [{ hostname: "freewebkatalog.contentoren.de", pagesProject: "freewebkatalog", purpose: "primary" }],
    })
    expect(result).toMatchObject({ success: true, data: { schemaVersion: 1, owner: "shared", name: "freewebkatalog" } })
    if (!result.success) return
    expect(result.data).not.toHaveProperty("pagesDomains")
  })
})
