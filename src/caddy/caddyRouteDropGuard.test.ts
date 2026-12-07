import { describe, expect, test } from "bun:test"
import { createResult } from "#result"
import { caddyConfigGenerateFixtures } from "../../test/fixtures/caddyConfigGenerateFixtures.js"
import type { Project } from "../project/Project.js"
import { caddyAdminConfigRead } from "./caddyAdminConfigRead.js"
import { caddyApplicationCreate } from "./caddyApplicationCreate.js"
import {
  caddyConfigRouteCount,
  caddyRouteDropMinPreviousRoutes,
  caddyRouteDropMinRetainedRatio,
  caddyRouteDropRefusal,
} from "./caddyRouteDropGuard.js"

function site(index: number): Project {
  return {
    ...structuredClone(caddyConfigGenerateFixtures.proxy),
    name: `site-${index}`,
    caddy: { ...caddyConfigGenerateFixtures.proxy.caddy, domains: [`site-${index}.example`] },
  }
}

function sites(count: number): Project[] {
  return Array.from({ length: count }, (_, index) => site(index))
}

/** A fake Caddy admin: records every POST /load and answers GET /config/ from the last loaded config. */
function caddyAdminFake(options: { readStatus?: number } = {}) {
  let live: unknown = null
  const loads: unknown[] = []
  let reads = 0
  return {
    loads,
    reads: () => reads,
    live: () => live,
    fetch: async (_url: string, init: RequestInit) => {
      if (init.method === "GET") {
        reads += 1
        if (options.readStatus !== undefined) return new Response("unavailable", { status: options.readStatus })
        return Response.json(live)
      }
      const config = JSON.parse(init.body as string)
      loads.push(config)
      live = config
      return new Response("", { status: 200 })
    },
  }
}

function applicationFixture(initial: Project[], admin: ReturnType<typeof caddyAdminFake>) {
  let projects = initial
  let revision = 1
  let validations = 0
  const application = caddyApplicationCreate({
    repository: {
      read: async () => createResult({ revision: String(revision), projects: structuredClone(projects) }),
    },
    clock: () => 100,
    timer: { wait: async () => undefined, setInterval: () => 1, clearInterval: () => undefined },
    processRunner: async () => {
      validations += 1
      return createResult({ exitCode: 0, stdout: "", stderr: "" })
    },
    adminUrl: "http://caddy.test",
    fetch: admin.fetch,
  })
  if (!application.success) throw new Error(application.errorMessage)
  return {
    application: application.data,
    validations: () => validations,
    change(next: Project[]) {
      projects = next
      revision += 1
    },
  }
}

describe("caddyConfigRouteCount", () => {
  test("counts top-level routes across every HTTP server", () => {
    expect(
      caddyConfigRouteCount({
        apps: {
          http: {
            servers: {
              a: { routes: [{}, {}] },
              b: { routes: [{}] },
              c: { listen: [":443"] },
            },
          },
        },
      }),
    ).toBe(3)
  })

  test("counts an empty, null, or unrelated config as zero routes", () => {
    expect(caddyConfigRouteCount(null)).toBe(0)
    expect(caddyConfigRouteCount({})).toBe(0)
    expect(caddyConfigRouteCount({ apps: { http: { servers: [] } } })).toBe(0)
    expect(caddyConfigRouteCount({ apps: { http: { servers: { a: { routes: null } } } } })).toBe(0)
  })
})

describe("caddyAdminConfigRead", () => {
  test("refuses to read without an admin URL or injected fetch instead of reaching the global fetch", async () => {
    const result = await caddyAdminConfigRead({ adminUrl: undefined, fetch: undefined })
    expect(result).toEqual({
      success: false,
      op: "caddyAdminConfigRead",
      errorMessage: "Caddy admin config read requires an admin URL or injected fetch",
    })
  })

  test("uses the global fetch only for an explicit admin URL, as production loads do", async () => {
    const original = globalThis.fetch
    const requested: string[] = []
    globalThis.fetch = (async (input: string | URL | Request) => {
      requested.push(String(input))
      return Response.json({ apps: { http: { servers: { srv0: { routes: [{}, {}, {}] } } } } })
    }) as typeof fetch
    try {
      const result = await caddyAdminConfigRead({ adminUrl: "http://caddy.test:2019/", fetch: undefined })
      expect(result.success).toBe(true)
      if (result.success) expect(caddyConfigRouteCount(result.data)).toBe(3)
      expect(requested).toEqual(["http://caddy.test:2019/config/"])
    } finally {
      globalThis.fetch = original
    }
  })
})

describe("caddyRouteDropRefusal", () => {
  test("refuses a sharp drop from a non-trivial previous count", () => {
    expect(caddyRouteDropRefusal(10, 4)).toContain("route-drop guard refused")
    expect(caddyRouteDropRefusal(3, 1)).toContain("route count fell from 3 to 1")
  })

  test("allows a change that keeps at least the retained ratio", () => {
    expect(caddyRouteDropRefusal(10, 5)).toBeUndefined()
    expect(caddyRouteDropRefusal(10, 12)).toBeUndefined()
    expect(caddyRouteDropRefusal(4, 3)).toBeUndefined()
  })

  test("allows small or empty previous configs", () => {
    expect(caddyRouteDropRefusal(caddyRouteDropMinPreviousRoutes - 1, 0)).toBeUndefined()
    expect(caddyRouteDropRefusal(0, 0)).toBeUndefined()
    expect(caddyRouteDropRefusal(0, 50)).toBeUndefined()
  })

  test("uses the documented threshold constants", () => {
    expect(caddyRouteDropMinPreviousRoutes).toBe(3)
    expect(caddyRouteDropMinRetainedRatio).toBe(0.5)
  })
})

describe("caddyApplication route-drop guard", () => {
  test("refuses a sharp drop before loading, keeps the live config, and does not retry", async () => {
    const admin = caddyAdminFake()
    const fixture = applicationFixture(sites(4), admin)
    expect((await fixture.application.startup()).success).toBe(true)
    const liveRoutes = caddyConfigRouteCount(admin.live())
    expect(liveRoutes).toBeGreaterThanOrEqual(caddyRouteDropMinPreviousRoutes)
    const loadsBefore = admin.loads.length
    const validationsBefore = fixture.validations()

    fixture.change(sites(1))
    const refusedR = await fixture.application.projectChange()

    expect(refusedR.success).toBe(false)
    if (!refusedR.success) expect(refusedR.errorMessage).toContain("route-drop guard refused")
    expect(admin.loads.length).toBe(loadsBefore)
    expect(fixture.validations() - validationsBefore).toBe(1)
    expect(caddyConfigRouteCount(admin.live())).toBe(liveRoutes)
    const status = fixture.application.status()
    expect(status.error).toContain("route-drop guard refused")
    expect(status.pending).toBe(true)
  })

  test("allows a normal change that keeps most routes", async () => {
    const admin = caddyAdminFake()
    const fixture = applicationFixture(sites(4), admin)
    expect((await fixture.application.startup()).success).toBe(true)
    const loadsBefore = admin.loads.length

    fixture.change(sites(3))
    expect((await fixture.application.projectChange()).success).toBe(true)

    expect(admin.loads.length).toBe(loadsBefore + 1)
  })

  test("allows a drop when the previous config is small", async () => {
    const admin = caddyAdminFake()
    const fixture = applicationFixture(sites(2), admin)
    expect((await fixture.application.startup()).success).toBe(true)
    expect(caddyConfigRouteCount(admin.live())).toBeLessThan(caddyRouteDropMinPreviousRoutes)
    const loadsBefore = admin.loads.length

    fixture.change([])
    expect((await fixture.application.projectChange()).success).toBe(true)

    expect(admin.loads.length).toBe(loadsBefore + 1)
  })

  test("allows the first load of a fresh instance with an empty live config", async () => {
    const admin = caddyAdminFake()
    const fixture = applicationFixture(sites(4), admin)

    expect((await fixture.application.startup()).success).toBe(true)

    expect(admin.reads()).toBe(1)
    expect(admin.loads.length).toBe(1)
  })

  test("refuses a fresh load while the live config cannot be read, and regenerate --force still applies", async () => {
    const admin = caddyAdminFake({ readStatus: 503 })
    const fixture = applicationFixture(sites(4), admin)

    const startupR = await fixture.application.startup()

    expect(startupR).toEqual({ success: true, data: expect.objectContaining({ applied: false }) })
    expect(fixture.application.status().error).toContain("live config is unreadable")
    expect(admin.reads()).toBe(1)
    expect(admin.loads.length).toBe(0)

    expect((await fixture.application.regenerate({ allowRouteDrop: true })).success).toBe(true)
    expect(admin.loads.length).toBe(1)
  })

  test("an empty live config (null) is a readable previous count of zero and applies normally", async () => {
    const admin = caddyAdminFake()
    const fixture = applicationFixture(sites(4), admin)

    expect((await fixture.application.startup()).success).toBe(true)
    expect(admin.loads.length).toBe(1)
  })

  test("reads the live config once a fresh instance has no acknowledged load yet", async () => {
    const admin = caddyAdminFake()
    const seeded = { apps: { http: { servers: { srv0: { routes: [{}, {}, {}, {}, {}] } } } } }
    await admin.fetch("http://caddy.test/load", { method: "POST", body: JSON.stringify(seeded) })
    const fixture = applicationFixture(sites(1), admin)

    const startupR = await fixture.application.startup()

    // A refused startup stays up (live but not ready) so the refusal is visible and regenerate --force is reachable.
    expect(startupR).toEqual({ success: true, data: expect.objectContaining({ applied: false, changed: false }) })
    expect(fixture.application.status().error).toContain("route count fell from 5 to")
    expect(admin.reads()).toBe(1)
    expect(admin.loads.length).toBe(1)

    const forcedR = await fixture.application.regenerate({ allowRouteDrop: true })
    expect(forcedR.success).toBe(true)
    expect(admin.loads.length).toBe(2)
    expect(fixture.application.status().error).toBeUndefined()
  })

  test("regenerate with allowRouteDrop bypasses the guard for one deliberate load", async () => {
    const admin = caddyAdminFake()
    const fixture = applicationFixture(sites(4), admin)
    expect((await fixture.application.startup()).success).toBe(true)
    const loadsBefore = admin.loads.length

    fixture.change(sites(1))
    expect((await fixture.application.regenerate({ allowRouteDrop: true })).success).toBe(true)

    expect(admin.loads.length).toBe(loadsBefore + 1)
    expect(caddyConfigRouteCount(admin.live())).toBeLessThan(4)
    expect(fixture.application.status().error).toBeUndefined()
  })
})
