import { describe, expect, test } from "bun:test"
import { managedServiceAotIsStale } from "./managedServiceAotIsStale.js"

describe("managedServiceAotIsStale", () => {
  const fresh = { outputMtimeMs: 2000, stamp: "1.3.1+abc", entryMtimeMs: 1000, revision: "1.3.1+abc" }

  test("a binary newer than its entry with a matching stamp is fresh", () => {
    expect(managedServiceAotIsStale(fresh)).toBe(false)
  })

  test("a missing binary is stale", () => {
    expect(managedServiceAotIsStale({ ...fresh, outputMtimeMs: undefined })).toBe(true)
  })

  test("a missing or different revision stamp is stale (Bun was upgraded)", () => {
    expect(managedServiceAotIsStale({ ...fresh, stamp: undefined })).toBe(true)
    expect(managedServiceAotIsStale({ ...fresh, stamp: "1.3.0+old" })).toBe(true)
  })

  test("an entry written after the binary is stale", () => {
    expect(managedServiceAotIsStale({ ...fresh, entryMtimeMs: 3000 })).toBe(true)
  })

  test("an entry with the same mtime as the binary is still fresh", () => {
    expect(managedServiceAotIsStale({ ...fresh, entryMtimeMs: 2000 })).toBe(false)
  })
})
