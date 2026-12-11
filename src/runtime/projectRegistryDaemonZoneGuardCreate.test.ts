import { describe, expect, test } from "bun:test"
import { createResult } from "#result"
import type { CloudflareDnsRecord } from "../cloudflare/CloudflareDnsRecord.js"
import type { Project } from "../project/Project.js"
import type { ProjectRepositoryTransactionOptions } from "../project-store/ProjectRepositoryTransactionOptions.js"
import { projectRegistryDaemonZoneGuardCreate } from "./projectRegistryDaemonZoneGuardCreate.js"

const zone = "fixture.example"

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })
}

function row(name: string, domain: string, networkVisibility?: "public" | "private"): Project {
  return {
    schemaVersion: 2,
    owner: "fixture-owner",
    name,
    services: [
      { id: "web", caddy: { port: 3000, domains: [domain], ...(networkVisibility ? { networkVisibility } : {}) } },
    ],
  } as unknown as Project
}

function harness(options: { records: CloudflareDnsRecord[]; projects: Project[]; caddyHosts: string[] }) {
  const records = [...options.records]
  let projects = [...options.projects]
  let caddyHosts = [...options.caddyHosts]
  const deleted: string[] = []
  const transactions: ProjectRepositoryTransactionOptions[] = []
  const edits: string[] = []
  const caddyCalls: string[] = []
  const guard = projectRegistryDaemonZoneGuardCreate({
    config: {
      zones: [zone],
      allowedHostnames: [],
      reportOnlyHostnames: ["voices.fixture.example"],
      operators: ["fixture-operator"],
    },
    repository: {
      read: async () => createResult({ projects, revision: `rev-${transactions.length}` }),
      transact: async (transaction) => {
        transactions.push(transaction)
        const written = transaction.writes as Project[]
        projects = projects.map((project) => written.find((write) => write.name === project.name) ?? project)
        return createResult({
          action: "transaction",
          changed: true,
          revision: "next",
          localCommit: { status: "committed", revision: "next" },
          push: { requested: false, status: "not-requested" },
          written: written.map((project) => ({ owner: project.owner, name: project.name })),
          removed: [],
        })
      },
    },
    trackingRead: async () => createResult({ version: 1, records: [] }),
    tokenResolve: async () => createResult("fixture-token"),
    publicCaddyAdminUrl: "http://127.0.0.1:2019",
    caddyFetch: async () =>
      json({
        apps: { http: { servers: { srv0: { routes: caddyHosts.map((host) => ({ match: [{ host: [host] }] })) } } } },
      }),
    caddyApplication: {
      regenerate: async () => {
        caddyCalls.push("regenerate")
        caddyHosts = []
        return createResult({}) as never
      },
      projectChange: async () => {
        caddyCalls.push("projectChange")
        return createResult({}) as never
      },
    },
    projectEditAfterPersistence: (_previous, project) => edits.push(project.name),
    timeoutMs: 1_000,
    logger: () => undefined,
    cloudflareFetch: async (input, init) => {
      const url = new URL(input)
      if (url.pathname.endsWith("/zones")) return json({ success: true, result: [{ id: "zone-1", name: zone }] })
      if (url.pathname.endsWith("/dns_records")) return json({ success: true, result: records })
      const id = url.pathname.split("/").at(-1)!
      const index = records.findIndex((entry) => entry.id === id)
      if (index < 0) return json({ success: false }, 404)
      if (init.method === "DELETE") {
        deleted.push(id)
        records.splice(index, 1)
        return json({ success: true, result: { id } })
      }
      return json({ success: true, result: records[index] })
    },
  })
  return { guard, deleted, transactions, edits, caddyCalls, projects: () => projects }
}

const fixtureRecords: CloudflareDnsRecord[] = [
  { id: "stray", name: "stray.fixture.example", type: "A", content: "192.0.2.1", ttl: 1, proxied: false },
  { id: "voices", name: "voices.fixture.example", type: "A", content: "100.100.1.1", ttl: 1, proxied: false },
  { id: "r2", name: "assets.fixture.example", type: "CNAME", content: "public.r2.dev", ttl: 1, proxied: true },
]

describe("projectRegistryDaemonZoneGuardCreate", () => {
  test("refuses non-operators and zones that are not guarded", async () => {
    const { guard } = harness({ records: [], projects: [], caddyHosts: [] })
    const forbidden = await guard.audit({ zone, fix: false, username: "fixture-other" })
    expect(forbidden.success ? undefined : forbidden.code).toBe("zones.forbidden")
    const unguarded = await guard.audit({ zone: "other.example", fix: true, username: "fixture-operator" })
    expect(unguarded.success ? undefined : unguarded.code).toBe("zones.not-guarded")
  })

  test("an audit without --fix reports violations and changes nothing", async () => {
    const h = harness({
      records: fixtureRecords,
      projects: [row("app", "app.fixture.example", "public")],
      caddyHosts: ["app.fixture.example"],
    })
    const audit = await h.guard.audit({ zone, fix: false, username: "fixture-operator" })
    expect(audit.success && audit.data.violations.map((finding) => [finding.source, finding.hostname])).toEqual([
      ["cloudflare", "stray.fixture.example"],
      ["registry", "app.fixture.example"],
      ["caddy", "app.fixture.example"],
    ])
    expect(h.deleted).toEqual([])
    expect(h.transactions).toEqual([])
    expect(h.caddyCalls).toEqual([])
  })

  test("--fix deletes violating records only, privatizes public rows, regenerates Caddy and re-audits clean", async () => {
    const h = harness({
      records: fixtureRecords,
      projects: [row("app", "app.fixture.example", "public"), row("site", "site.other.example", "public")],
      caddyHosts: ["app.fixture.example"],
    })
    const audit = await h.guard.audit({ zone, fix: true, username: "fixture-operator" })
    expect(audit.success).toBe(true)
    if (!audit.success) return
    expect(h.deleted).toEqual(["stray"])
    expect(h.edits).toEqual(["app"])
    expect(h.caddyCalls).toEqual(["regenerate"])
    expect(audit.data.fixed.map((fix) => fix.action)).toEqual([
      "registry-row-privatized",
      "cloudflare-record-deleted",
      "caddy-regenerated",
    ])
    expect(audit.data.violations).toEqual([])
    expect(audit.data.reportOnly.map((finding) => finding.hostname)).toEqual(["voices.fixture.example"])
    expect(audit.data.allowed.map((finding) => finding.hostname)).toEqual(["assets.fixture.example"])
    const site = h.projects().find((project) => project.name === "site") as unknown as {
      services: Array<{ caddy: { networkVisibility?: string } }>
    }
    expect(site.services[0]!.caddy.networkVisibility).toBe("public")
  })

  test("the migration is idempotent: a second run writes nothing", async () => {
    const h = harness({ records: [], projects: [row("app", "app.fixture.example")], caddyHosts: [] })
    const first = await h.guard.migrate("fixture-actor")
    expect(first.success && first.data.map((fix) => fix.hostnames)).toEqual([["app.fixture.example"]])
    const second = await h.guard.migrate("fixture-actor")
    expect(second.success && second.data).toEqual([])
    expect(h.transactions.length).toBe(1)
  })
})
