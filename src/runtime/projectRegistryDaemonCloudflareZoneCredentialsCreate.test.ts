import { describe, expect, test } from "bun:test"
import { createResult } from "#result"
import type { Project } from "../project/Project.js"
import type { ProjectRegistryDaemonCloudflareDnsTrackingState } from "./ProjectRegistryDaemonCloudflareDnsTrackingState.js"
import { projectRegistryCredentialOwnerAliasWrap } from "./projectRegistryCredentialOwnerAliasWrap.js"
import { projectRegistryDaemonCloudflareDnsCreate } from "./projectRegistryDaemonCloudflareDnsCreate.js"
import { projectRegistryDaemonCloudflareZoneCredentialsCreate } from "./projectRegistryDaemonCloudflareZoneCredentialsCreate.js"

const aliases = { shared: "leo" }
const owners = ["leo", "david", "musa", "shared"]

type Fixture = {
  tokens: Map<string, string>
  zonesByToken: Map<string, string[]>
  listings: string[]
  fail: Set<string>
}

function fixtureCreate(): Fixture {
  return {
    tokens: new Map([
      ["leo", "fixture-leo-token"],
      ["david", "fixture-david-token"],
    ]),
    zonesByToken: new Map([
      ["fixture-leo-token", ["wonder1.de", "contentoren.de"]],
      ["fixture-david-token", ["david-siewert.com", "authworks.org", "codeline.work"]],
    ]),
    listings: [],
    fail: new Set(),
  }
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })
}

function fetchCreate(fixture: Fixture) {
  return async (input: string, init: RequestInit): Promise<Response> => {
    const url = new URL(input)
    const token = new Headers(init.headers).get("authorization")?.replace("Bearer ", "") ?? ""
    if (url.pathname.endsWith("/zones") && !url.searchParams.has("name")) {
      fixture.listings.push(token)
      if (fixture.fail.has(token)) return json({ success: false }, 500)
      return json({ success: true, result: (fixture.zonesByToken.get(token) ?? []).map((name) => ({ name })) })
    }
    throw new Error(`unexpected request ${url.pathname}`)
  }
}

function resolverCreate(fixture: Fixture, extra: { clock?: () => number } = {}) {
  const resolverR = projectRegistryDaemonCloudflareZoneCredentialsCreate({
    tokenResolve: async (credential) => createResult(fixture.tokens.get(credential)),
    aliases,
    candidates: owners,
    timeoutMs: 1000,
    fetch: fetchCreate(fixture),
    logger: () => undefined,
    ...extra,
  })
  if (!resolverR.success) throw new Error(resolverR.errorMessage)
  return resolverR.data
}

describe("projectRegistryDaemonCloudflareZoneCredentialsCreate", () => {
  test("picks the credential whose zones contain the hostname, falling back to the owner alias", async () => {
    const resolver = resolverCreate(fixtureCreate())
    expect(await resolver.tokenResolve("shared", "app.david-siewert.com")).toEqual(createResult("fixture-david-token"))
    expect(await resolver.tokenResolve("shared", "deep.sub.codeline.work")).toEqual(createResult("fixture-david-token"))
    expect(await resolver.tokenResolve("shared", "docs.wonder1.de")).toEqual(createResult("fixture-leo-token"))
    // Unknown zone: today's owner or alias credential.
    expect(await resolver.tokenResolve("shared", "app.unknown-zone.example")).toEqual(createResult("fixture-leo-token"))
    expect(await resolver.tokenResolve("david", "app.unknown-zone.example")).toEqual(
      createResult("fixture-david-token"),
    )
    // A suffix look-alike is not the zone.
    expect(await resolver.tokenResolve("shared", "notdavid-siewert.com")).toEqual(createResult("fixture-leo-token"))
  })

  test("matches the longest zone suffix across credentials", async () => {
    const fixture = fixtureCreate()
    fixture.zonesByToken.set("fixture-david-token", ["david-siewert.com", "sub.wonder1.de"])
    const resolver = resolverCreate(fixture)
    expect(await resolver.tokenResolve("shared", "app.sub.wonder1.de")).toEqual(createResult("fixture-david-token"))
    expect(await resolver.tokenResolve("shared", "app.wonder1.de")).toEqual(createResult("fixture-leo-token"))
  })

  test("prefers the owner's own or aliased credential when two credentials claim the same zone", async () => {
    const fixture = fixtureCreate()
    fixture.zonesByToken.set("fixture-leo-token", ["wonder1.de", "shared-zone.example"])
    fixture.zonesByToken.set("fixture-david-token", ["shared-zone.example"])
    const resolver = resolverCreate(fixture)
    expect(await resolver.tokenResolve("shared", "a.shared-zone.example")).toEqual(createResult("fixture-leo-token"))
    expect(await resolver.tokenResolve("leo", "a.shared-zone.example")).toEqual(createResult("fixture-leo-token"))
    expect(await resolver.tokenResolve("david", "a.shared-zone.example")).toEqual(createResult("fixture-david-token"))
    // Neither is the owner's: credential name order decides, deterministically.
    expect(await resolver.tokenResolve("musa", "a.shared-zone.example")).toEqual(createResult("fixture-david-token"))
  })

  test("lists zones once per credential and refreshes after the TTL or a token change", async () => {
    const fixture = fixtureCreate()
    let now = 0
    const resolver = resolverCreate(fixture, { clock: () => now })
    await resolver.tokenResolve("shared", "a.david-siewert.com")
    await resolver.tokenResolve("shared", "b.wonder1.de")
    expect(fixture.listings.sort()).toEqual(["fixture-david-token", "fixture-leo-token"])

    now = 11 * 60_000
    await resolver.tokenResolve("shared", "a.david-siewert.com")
    expect(fixture.listings).toHaveLength(4)

    fixture.tokens.set("david", "fixture-david-token-2")
    fixture.zonesByToken.set("fixture-david-token-2", ["authworks.org"])
    expect(await resolver.tokenResolve("shared", "a.authworks.org")).toEqual(createResult("fixture-david-token-2"))
    expect(await resolver.tokenResolve("shared", "a.david-siewert.com")).toEqual(createResult("fixture-leo-token"))
  })

  test("skips zone discovery without a second credential and never lists zones for it", async () => {
    const fixture = fixtureCreate()
    fixture.tokens.delete("david")
    const resolver = resolverCreate(fixture)
    expect(await resolver.tokenResolve("shared", "a.david-siewert.com")).toEqual(createResult("fixture-leo-token"))
    expect(fixture.listings).toEqual([])
  })

  test("keeps the last known zones when a refresh fails and falls back without them on a cold failure", async () => {
    const fixture = fixtureCreate()
    let now = 0
    const messages: string[] = []
    const resolverR = projectRegistryDaemonCloudflareZoneCredentialsCreate({
      tokenResolve: async (credential) => createResult(fixture.tokens.get(credential)),
      aliases,
      candidates: owners,
      timeoutMs: 1000,
      fetch: fetchCreate(fixture),
      logger: (message) => messages.push(message),
      clock: () => now,
    })
    if (!resolverR.success) throw new Error(resolverR.errorMessage)
    const resolver = resolverR.data
    expect(await resolver.tokenResolve("shared", "a.david-siewert.com")).toEqual(createResult("fixture-david-token"))

    fixture.fail.add("fixture-david-token")
    now = 11 * 60_000
    expect(await resolver.tokenResolve("shared", "a.david-siewert.com")).toEqual(createResult("fixture-david-token"))
    expect(messages.join("\n")).toContain("outcome=failure credential=david")
    expect(messages.join("\n")).not.toContain("fixture-david-token")

    const cold = resolverCreate({ ...fixture, fail: new Set(["fixture-david-token"]), listings: [] })
    expect(await cold.tokenResolve("shared", "a.david-siewert.com")).toEqual(createResult("fixture-leo-token"))
  })
})

type CloudflareRecord = { id: string; name: string; type: string; content: string; ttl: number; proxied: boolean }

function dnsFetchCreate(fixture: Fixture, zones: Map<string, string>, records: Map<string, CloudflareRecord>) {
  const requests: { method: string; path: string; token: string }[] = []
  let nextId = 1
  const fetch = async (input: string, init: RequestInit): Promise<Response> => {
    const url = new URL(input)
    const token = new Headers(init.headers).get("authorization")?.replace("Bearer ", "") ?? ""
    const method = init.method ?? "GET"
    if (url.pathname.endsWith("/zones")) {
      const name = url.searchParams.get("name")
      if (name === null) return fetchCreate(fixture)(input, init)
      const visible = (fixture.zonesByToken.get(token) ?? []).includes(name)
      requests.push({ method, path: `zones?name=${name}`, token })
      return json({ success: true, result: visible ? [{ id: `zone-${name}`, name }] : [] })
    }
    if (url.pathname.includes("/settings/")) return json({ success: true, result: {} })
    const zoneId = url.pathname.split("/")[4] ?? ""
    requests.push({ method, path: url.pathname, token })
    if (!(fixture.zonesByToken.get(token) ?? []).includes(zones.get(zoneId) ?? "")) {
      return json({ success: false, errors: [{ code: 9109 }] }, 403)
    }
    if (method === "GET" && !url.searchParams.has("name")) {
      const record = records.get(url.pathname.split("/").pop()!)
      return record === undefined ? json({ success: false }, 404) : json({ success: true, result: record })
    }
    if (method === "GET") {
      const record = [...records.values()].find((entry) => entry.name === url.searchParams.get("name"))
      return json({ success: true, result: record === undefined ? [] : [record] })
    }
    if (method === "DELETE") {
      records.delete(url.pathname.split("/").pop()!)
      return json({ success: true, result: {} })
    }
    const body = JSON.parse(String(init.body)) as Omit<CloudflareRecord, "id">
    const id = method === "POST" ? `record-${nextId++}` : url.pathname.split("/").pop()!
    const record = { ...body, id }
    records.set(id, record)
    return json({ success: true, result: record })
  }
  return { fetch, requests }
}

function projectCreate(owner: string, name: string, domains: string[]): Project {
  return {
    schemaVersion: 2,
    owner,
    name,
    order: 0,
    services: [
      {
        id: "default",
        units: [],
        ownership: "registry",
        caddy: {
          port: 4300,
          domains,
          path: "",
          access: "external",
          kind: "proxy",
          docs: true,
          browse: false,
          headerUp: {},
          disabled: false,
          denyDotfiles: false,
          spa: false,
        },
      },
    ],
    labels: {},
  }
}

async function settle(): Promise<void> {
  for (let index = 0; index < 4; index += 1) await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0))
}

describe("Cloudflare DNS queue with zone credentials", () => {
  test("reconciles and deletes each hostname with the credential that sees its zone", async () => {
    const fixture = fixtureCreate()
    const zones = new Map([
      ["zone-david-siewert.com", "david-siewert.com"],
      ["zone-wonder1.de", "wonder1.de"],
    ])
    const records = new Map<string, CloudflareRecord>()
    const dns = dnsFetchCreate(fixture, zones, records)
    const rawResolve = async (credential: string) => createResult(fixture.tokens.get(credential))
    const zoneR = projectRegistryDaemonCloudflareZoneCredentialsCreate({
      tokenResolve: rawResolve,
      aliases,
      candidates: owners,
      timeoutMs: 1000,
      fetch: dns.fetch,
      logger: () => undefined,
    })
    if (!zoneR.success) throw new Error(zoneR.errorMessage)
    let projects: Project[] = []
    let tracked: ProjectRegistryDaemonCloudflareDnsTrackingState = { version: 1, records: [] }
    const queueR = projectRegistryDaemonCloudflareDnsCreate({
      enabled: true,
      credentialResolve: projectRegistryCredentialOwnerAliasWrap(rawResolve, aliases),
      hostnameCredentialResolve: zoneR.data.tokenResolve,
      timeoutMs: 1000,
      serverIpCurrent: () => "203.0.113.10",
      timer: { setInterval: () => 0, clearInterval: () => undefined },
      fetch: dns.fetch,
      tracking: {
        read: async () => createResult(structuredClone(tracked)),
        write: async (next) => {
          tracked = structuredClone(next)
          return createResult(undefined)
        },
      },
      repositoryProjectsCurrent: async () => createResult(projects),
      logger: () => undefined,
    })
    if (!queueR.success) throw new Error(queueR.errorMessage)
    expect(queueR.data.start().success).toBe(true)
    await settle()

    const shared = projectCreate("shared", "mixed", ["app.david-siewert.com", "app.wonder1.de"])
    projects = [shared]
    queueR.data.projectCreateAfterPersistence(shared, { noDns: false })
    await settle()

    const writes = dns.requests.filter((request) => request.method === "POST")
    expect(writes.map((request) => [request.path.split("/")[4], request.token])).toEqual([
      ["zone-david-siewert.com", "fixture-david-token"],
      ["zone-wonder1.de", "fixture-leo-token"],
    ])
    expect(queueR.data.status().errors).toEqual([])

    // Removing the david-zone hostname deletes its record with the credential that sees that zone.
    const edited = projectCreate("shared", "mixed", ["app.wonder1.de"])
    projects = [edited]
    queueR.data.projectEditAfterPersistence(shared, edited)
    await settle()
    const deletes = dns.requests.filter((request) => request.method === "DELETE")
    expect(deletes.map((request) => [request.path.split("/")[4], request.token])).toEqual([
      ["zone-david-siewert.com", "fixture-david-token"],
    ])
    expect(queueR.data.status().errors).toEqual([])
    await queueR.data.shutdown()
  })
})
