import { describe, expect, test } from "bun:test"
import { cloudflareZonesList } from "./cloudflareZonesList.js"

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })
}

describe("cloudflareZonesList", () => {
  test("collects zone names across pages with the bearer token", async () => {
    const calls: { url: URL; authorization: string | null }[] = []
    const result = await cloudflareZonesList({
      token: "fixture-token",
      fetch: async (input, init) => {
        const url = new URL(input)
        calls.push({ url, authorization: new Headers(init.headers).get("authorization") })
        const page = Number(url.searchParams.get("page"))
        return json({
          success: true,
          result: [{ name: page === 1 ? "Example.COM" : "other.org" }],
          result_info: { total_pages: 2 },
        })
      },
    })
    expect(result).toEqual({ success: true, data: ["example.com", "other.org"] })
    expect(calls.map((call) => call.url.pathname)).toEqual(["/client/v4/zones", "/client/v4/zones"])
    expect(calls.every((call) => call.authorization === "Bearer fixture-token")).toBe(true)
  })

  test("reports HTTP and malformed responses without leaking the token or body", async () => {
    const denied = await cloudflareZonesList({
      token: "fixture-secret-token",
      fetch: async () => json({ success: false, errors: [{ message: "fixture-secret-token" }] }, 403),
    })
    expect(denied.success).toBe(false)
    expect(JSON.stringify(denied)).not.toContain("fixture-secret-token")
    expect(denied.success ? "" : denied.errorMessage).toContain("403")

    const malformed = await cloudflareZonesList({ token: "t", fetch: async () => json({ success: true, result: "x" }) })
    expect(malformed.success).toBe(false)
  })

  test("times out a hanging request", async () => {
    const result = await cloudflareZonesList({ token: "t", timeoutMs: 10, fetch: () => new Promise(() => undefined) })
    expect(result.success).toBe(false)
  })
})
