import { describe, expect, test } from "bun:test"
import { projectRegistryCliArgumentsParse } from "./projectRegistryCliArgumentsParse.js"
import { projectRegistryCliRun } from "./projectRegistryCliRun.js"

const violation = {
  source: "cloudflare",
  classification: "violation",
  hostname: "stray.fixture.example",
  reason: "untracked A record",
  record: { id: "stray", type: "A", content: "192.0.2.1", ttl: 1, proxied: false },
}

function audit(violations: unknown[]) {
  return {
    zone: "fixture.example",
    fix: true,
    violations,
    fixed: [],
    reportOnly: [],
    allowed: [],
    registryPrivate: [],
    errors: [],
  }
}

async function run(args: string[], data: unknown) {
  const requests: Array<{ path: string; method: string }> = []
  const stdout: string[] = []
  const exitCode = await projectRegistryCliRun(args, {
    environment: { USER: "fixture-operator" },
    requestFetch: async (input, init) => {
      requests.push({ path: new URL(String(input)).pathname, method: init?.method ?? "GET" })
      return Response.json({ success: true, data })
    },
    stdout: (text) => stdout.push(text),
    stderr: () => undefined,
  })
  return { exitCode, requests, stdout: stdout.join("") }
}

describe("zone audit CLI", () => {
  test("parses zone audit and accepts --fix only there", () => {
    expect(projectRegistryCliArgumentsParse(["zone", "audit", "Fixture.Example", "--fix", "--json"])).toEqual({
      success: true,
      data: { command: { kind: "zone-audit", zone: "fixture.example", fix: true }, json: true, socket: undefined },
    })
    expect(projectRegistryCliArgumentsParse(["status", "--fix"]).success).toBe(false)
    expect(projectRegistryCliArgumentsParse(["zone", "audit"]).success).toBe(false)
  })

  test("audits read-only with GET and --fix with POST", async () => {
    const readOnly = await run(["zone", "audit", "fixture.example"], audit([]))
    const fixing = await run(["zone", "audit", "fixture.example", "--fix"], audit([]))
    expect([...readOnly.requests, ...fixing.requests]).toEqual([
      { path: "/api/v1/zones/fixture.example/audit", method: "GET" },
      { path: "/api/v1/zones/fixture.example/audit", method: "POST" },
    ])
  })

  test("exits 3 while violations remain and 0 when the zone is clean", async () => {
    const dirty = await run(["zone", "audit", "fixture.example", "--json"], audit([violation]))
    expect(dirty.exitCode).toBe(3)
    expect(JSON.parse(dirty.stdout).data.violations).toHaveLength(1)
    const clean = await run(["zone", "audit", "fixture.example"], audit([]))
    expect(clean.exitCode).toBe(0)
    expect(clean.stdout).toContain("0 violation(s)")
  })
})
