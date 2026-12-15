import { describe, expect, test } from "bun:test"
import * as a from "valibot"
import { projectCanonicalSerialize } from "./projectCanonicalSerialize.js"
import { projectMigrate } from "./projectMigrate.js"
import { projectPagesDomainsSchema } from "./projectPagesDomainsSchema.js"

describe("managed Pages domains", () => {
  const domain = { hostname: "example.test", pagesProject: "fixture-project", purpose: "primary" } as const

  test("persist and reload explicit desired domains", () => {
    const serialized = projectCanonicalSerialize({
      schemaVersion: 2,
      owner: "shared",
      name: "fixture",
      pagesDomains: [domain],
    })
    expect(serialized.success).toBe(true)
    if (!serialized.success) return
    const reloaded = projectMigrate(JSON.parse(serialized.data))
    expect(reloaded.success && reloaded.data.pagesDomains).toEqual([domain])
  })

  test("reject unsafe targets, hostnames, and duplicate ownership", () => {
    for (const domains of [
      [{ ...domain, pagesProject: "other.pages.dev" }],
      [{ ...domain, hostname: "*.example.test" }],
      [{ ...domain, hostname: "EXAMPLE.test" }],
      [{ ...domain, hostname: "fixture-project.pages.dev" }],
      [domain, { ...domain, purpose: "www-redirect" }],
    ])
      expect(a.safeParse(projectPagesDomainsSchema, domains).success).toBe(false)
  })
})
