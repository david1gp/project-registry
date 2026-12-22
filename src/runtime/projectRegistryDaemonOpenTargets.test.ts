import { expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createResult, createResultError } from "#result"
import { caddyConfigGenerateFixtures } from "../../test/fixtures/caddyConfigGenerateFixtures.js"
import type { CaddyConfig } from "../caddy/CaddyConfig.js"
import { caddyConfigHostnames } from "../caddy/caddyConfigHostnames.js"
import { caddyInstanceTargetsResolve } from "../caddy/caddyInstanceTargetsResolve.js"
import type { DevLeaseRecord } from "../dev/devLeaseRecordSchema.js"
import { devLeaseTrackingCreate } from "../dev/devLeaseTrackingCreate.js"
import { devLeaseTrackingPath } from "../dev/devLeaseTrackingPath.js"
import type { Project } from "../project/Project.js"
import type { ProjectRepository } from "../project-store/ProjectRepository.js"
import { projectRegistryDaemonCaddyTargetCreate } from "./projectRegistryDaemonCaddyTargetCreate.js"
import { projectRegistryDaemonConfigValidate } from "./projectRegistryDaemonConfigValidate.js"
import { projectRegistryDaemonOpen } from "./projectRegistryDaemonOpen.js"

function dependencies(initial: Project[] = []) {
  let projects = initial
  let revision = 1
  const unused = async () => createResultError("test", "unused")
  const readiness = async () => createResult({ ready: true, clean: true, revision: String(revision) })
  const repository: ProjectRepository = {
    read: async () => createResult({ revision: String(revision), projects }),
    get: unused,
    getUserDefaultDomain: unused,
    create: unused,
    edit: unused,
    delete: unused,
    transact: unused,
    migrate: unused,
    setUserDefaultDomain: unused,
    history: unused,
    ownerHistory: unused,
    readiness,
    recover: readiness,
  }
  const loaded: Array<{ url: string; config: CaddyConfig }> = []
  const validated: Array<{ binary: string; config: CaddyConfig }> = []
  return {
    loaded,
    validated,
    change(next: Project[]) {
      projects = next
      revision++
    },
    options: {
      repository,
      requireRoot: false,
      timer: { wait: async () => undefined, setInterval: () => 1, clearInterval: () => undefined },
      caddyProcessRunner: async (binary: string, _args: readonly string[], body: string) => {
        validated.push({ binary, config: JSON.parse(body) })
        return createResult({ exitCode: 0, stdout: "", stderr: "" })
      },
      caddyFetch: async (url: string, init: RequestInit) => {
        if (init.method === "GET") return Response.json(null)
        loaded.push({ url, config: JSON.parse(init.body as string) })
        return new Response("", { status: 200 })
      },
    },
  }
}

function project(visibility: "public" | "private"): Project {
  return {
    ...structuredClone(caddyConfigGenerateFixtures.proxy),
    name: visibility,
    caddy: {
      ...caddyConfigGenerateFixtures.proxy.caddy,
      domains: [`${visibility}.example`],
      networkVisibility: visibility,
    },
  }
}

test("daemon loads both admin URLs, preserves zero-route private baseline admin/TLS, and reconciles changes separately", async () => {
  const root = await mkdtemp(join(tmpdir(), "registry-targets-"))
  const privateBase = {
    admin: { listen: "127.0.0.1:2020" },
    apps: {
      tls: {
        automation: {
          policies: [
            {
              issuers: [
                {
                  module: "acme",
                  challenges: { dns: { provider: { name: "cloudflare", api_token: "{env.CLOUDFLARE_API_TOKEN}" } } },
                },
              ],
            },
          ],
        },
      },
      http: { servers: { srv0: { listen: ["100.122.200.114:443"], routes: [] } } },
    },
  }
  const privatePath = join(root, "private.json")
  const publicPath = join(root, "public.json")
  const publicBase = {
    admin: { listen: "127.0.0.1:2019" },
    apps: {
      http: {
        servers: {
          srv0: {
            listen: ["203.0.113.10:443"],
            routes: [
              { match: [{ host: ["preserved.example"] }], handle: [{ handler: "static_response", body: "kept" }] },
            ],
          },
        },
      },
    },
  }
  try {
    await writeFile(privatePath, JSON.stringify(privateBase))
    await writeFile(publicPath, JSON.stringify(publicBase))
    for (const baseline of [undefined, publicPath]) {
      const harness = dependencies([project("public"), project("private")])
      const daemonR = await projectRegistryDaemonOpen({
        ...harness.options,
        config: {
          repositoryPath: root,
          caddyBinary: "/validation/plugin-superset-wrapper",
          initializeFromGeneratedConfig: true,
          cloudflareDns: { enabled: false },
          caddyInstances: {
            public: {
              adminUrl: "http://127.0.0.1:2019",
              httpsListeners: ["203.0.113.10:443"],
              ...(baseline === undefined ? {} : { baseConfigPath: baseline }),
            },
            private: {
              adminUrl: "http://127.0.0.1:2020",
              httpsListeners: ["100.122.200.114:443"],
              baseConfigPath: privatePath,
            },
          },
        },
      })
      expect(daemonR.success).toBe(true)
      if (!daemonR.success) return
      try {
        expect((await daemonR.data.caddyApplication.startup()).success).toBe(true)
        expect(harness.loaded.map((entry) => entry.url)).toEqual([
          "http://127.0.0.1:2019/load",
          "http://127.0.0.1:2020/load",
        ])
        const [publicLoad, privateLoad] = harness.loaded
        expect(caddyConfigHostnames(publicLoad!.config)).toEqual(
          baseline === undefined ? ["public.example"] : ["preserved.example", "public.example"],
        )
        expect(caddyConfigHostnames(privateLoad!.config)).toEqual(["private.example"])
        expect(privateLoad!.config).toMatchObject({ admin: privateBase.admin, apps: { tls: privateBase.apps.tls } })
        expect(publicLoad!.config.apps.http.servers.srv0.listen).toEqual(["203.0.113.10:443"])
        expect(privateLoad!.config.apps.http.servers.srv0.listen).toEqual(["100.122.200.114:443"])
        expect(harness.validated.map((entry) => entry.binary)).toEqual([
          "/validation/plugin-superset-wrapper",
          "/validation/plugin-superset-wrapper",
        ])
        harness.change([project("public")])
        expect((await daemonR.data.caddyApplication.projectChange()).success).toBe(true)
        expect(harness.loaded).toHaveLength(3)
        expect(harness.loaded[2]!.url).toBe("http://127.0.0.1:2020/load")
        // The default TLS minimum (tls1.3) is applied to the private TLS server on every load.
        expect(harness.loaded[2]!.config as unknown).toEqual({
          ...privateBase,
          apps: {
            ...privateBase.apps,
            http: {
              servers: {
                srv0: { ...privateBase.apps.http.servers.srv0, tls_connection_policies: [{ protocol_min: "tls1.3" }] },
              },
            },
          },
        })
      } finally {
        await daemonR.data.caddyApplication.stop()
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("daemon fails closed for private projects without a configured private target, including legacy mode", async () => {
  for (const caddyInstances of [undefined, { public: { httpsListeners: ["203.0.113.10:443"] } }]) {
    const harness = dependencies([project("private")])
    const daemonR = await projectRegistryDaemonOpen({
      ...harness.options,
      config: { repositoryPath: "/tmp/opencode/registry-targets", caddyInstances },
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    try {
      const startupR = await daemonR.data.caddyApplication.startup()
      expect(startupR.success).toBe(false)
      if (!startupR.success) expect(startupR.errorMessage).toContain("private")
      expect(harness.loaded).toEqual([])
      expect(harness.validated).toEqual([])
    } finally {
      await daemonR.data.caddyApplication.stop()
    }
  }
})

test("daemon reads required private baseline before opening repository or loading either target", async () => {
  const harness = dependencies()
  expect(
    await projectRegistryDaemonOpen({
      ...harness.options,
      config: {
        repositoryPath: "/tmp/opencode/registry-targets",
        caddyInstances: {
          public: { httpsListeners: ["203.0.113.10:443"] },
          private: {
            adminUrl: "http://localhost:2020",
            httpsListeners: ["100.122.200.114:443"],
            baseConfigPath: "/tmp/opencode/missing-private-baseline.json",
          },
        },
      },
    }),
  ).toMatchObject({ success: false, op: "caddyConfigBaseRead" })
  expect(harness.loaded).toEqual([])
})

test("private target ignores active dev leases: no routes, no logger", async () => {
  const files = new Map<string, string>()
  const leaseFilesystem = {
    async readFile(path: string) {
      const value = files.get(path)
      if (value === undefined) throw Object.assign(new Error("missing"), { code: "ENOENT" })
      return value
    },
    async mkdir() {},
    async writeFile(path: string, value: string) {
      files.set(path, value)
    },
    async rename(source: string, destination: string) {
      const value = files.get(source)
      if (value === undefined) throw new Error("missing rename source")
      files.set(destination, value)
      files.delete(source)
    },
    async unlink(path: string) {
      files.delete(path)
    },
  }
  const lease: DevLeaseRecord = {
    projectKey: { owner: "tim", name: "akademie" },
    user: "tim",
    port: 4400,
    unit: "dev-tim-akademie.service",
    state: "active",
    ttlMs: 14_400_000,
    lastSeenAt: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
  }
  // The daemon derives the sidecar path from the server-IP cache path; the
  // writer below must use the same derived path (shared helper, not a copy).
  const writerR = devLeaseTrackingCreate({
    path: devLeaseTrackingPath("/var/lib/project-registry/server-ip"),
    filesystem: leaseFilesystem,
  })
  expect(writerR.success).toBe(true)
  if (!writerR.success) return
  await expect(writerR.data.write({ version: 1, leases: [lease] })).resolves.toMatchObject({ success: true })

  const root = await mkdtemp(join(tmpdir(), "registry-targets-dev-"))
  const privatePath = join(root, "private.json")
  const privateBase = {
    admin: { listen: "127.0.0.1:2020" },
    apps: { http: { servers: { srv0: { listen: ["100.122.200.114:443"], routes: [] } } } },
  }
  try {
    await writeFile(privatePath, JSON.stringify(privateBase))
    const harness = dependencies([project("private")])
    const daemonR = await projectRegistryDaemonOpen({
      ...harness.options,
      devTrackingFilesystem: leaseFilesystem,
      config: {
        repositoryPath: "/tmp/opencode/registry-targets",
        caddyBinary: "/validation/plugin-superset-wrapper",
        dev: { enabled: true },
        caddyInstances: {
          public: { adminUrl: "http://127.0.0.1:2019", httpsListeners: ["203.0.113.10:443"] },
          private: {
            adminUrl: "http://127.0.0.1:2020",
            httpsListeners: ["100.122.200.114:443"],
            baseConfigPath: privatePath,
          },
        },
      },
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    expect((await daemonR.data.caddyApplication.startup()).success).toBe(true)
    const privateLoad = harness.loaded.find((entry) => entry.url === "http://127.0.0.1:2020/load")
    const publicLoad = harness.loaded.find((entry) => entry.url === "http://127.0.0.1:2019/load")
    expect(privateLoad).toBeDefined()
    expect(publicLoad).toBeDefined()
    // Localhost-only: the tracked lease injects nothing anywhere. Hostnames
    // stay exactly the project rows, the lease port never appears as an
    // upstream, and no dev-lease logger exists.
    expect(caddyConfigHostnames(privateLoad!.config)).toEqual(["private.example"])
    expect(caddyConfigHostnames(publicLoad!.config)).toEqual([])
    expect(JSON.stringify(privateLoad!.config)).not.toContain("127.0.0.1:4400")
    expect(JSON.stringify(privateLoad!.config)).not.toContain("dev-leases")
    expect(JSON.stringify(publicLoad!.config)).not.toContain("dev-leases")
    await daemonR.data.caddyApplication.stop()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("private target emits no dev-lease logger even with an access-log root", async () => {
  const files = new Map<string, string>()
  const lease: DevLeaseRecord = {
    projectKey: { owner: "tim", name: "akademie" },
    user: "tim",
    port: 4400,
    unit: "dev-tim-akademie.service",
    state: "active",
    ttlMs: 14_400_000,
    lastSeenAt: Date.now(),
    createdAt: Date.now(),
  }
  const accessLogRoot = "/var/lib/project-registry/caddy-access-logs"
  const root = await mkdtemp(join(tmpdir(), "registry-targets-dev-log-"))
  const privatePath = join(root, "private.json")
  try {
    await writeFile(
      privatePath,
      JSON.stringify({
        admin: { listen: "127.0.0.1:2020" },
        apps: { http: { servers: { srv0: { listen: ["100.122.200.114:443"], routes: [] } } } },
      }),
    )
    const harness = dependencies([project("private")])
    const daemonR = await projectRegistryDaemonOpen({
      ...harness.options,
      // The unit is alive and the lease is fresh, so the startup reconcile
      // keeps it on any machine, with or without systemd.
      devProcessRunner: async () => createResult({ exitCode: 0, stdout: "active\n", stderr: "" }),
      devTrackingFilesystem: {
        async readFile(path: string) {
          if (path.endsWith(".dev-leases.json")) return JSON.stringify({ version: 1, leases: [lease] })
          const value = files.get(path)
          if (value === undefined) throw Object.assign(new Error("missing"), { code: "ENOENT" })
          return value
        },
        async mkdir() {},
        async writeFile(path: string, value: string) {
          files.set(path, value)
        },
        async rename(source: string, destination: string) {
          const value = files.get(source)
          if (value === undefined) throw new Error("missing rename source")
          files.set(destination, value)
          files.delete(source)
        },
        async unlink(path: string) {
          files.delete(path)
        },
      },
      config: {
        repositoryPath: "/tmp/opencode/registry-targets",
        caddyBinary: "/validation/plugin-superset-wrapper",
        caddyAccessLogRoot: accessLogRoot,
        dev: { enabled: true },
        caddyInstances: {
          public: { adminUrl: "http://127.0.0.1:2019", httpsListeners: ["203.0.113.10:443"] },
          private: {
            adminUrl: "http://127.0.0.1:2020",
            httpsListeners: ["100.122.200.114:443"],
            baseConfigPath: privatePath,
          },
        },
      },
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    expect((await daemonR.data.caddyApplication.startup()).success).toBe(true)
    const privateLoad = harness.loaded.find((entry) => entry.url === "http://127.0.0.1:2020/load")
    const publicLoad = harness.loaded.find((entry) => entry.url === "http://127.0.0.1:2019/load")
    expect(privateLoad).toBeDefined()
    expect(publicLoad).toBeDefined()
    // Localhost-only: even with an access-log root configured, an active
    // dev lease adds no shared logger and no logger_names entry.
    const logs = (privateLoad!.config.logging?.logs ?? {}) as Record<string, unknown>
    expect(logs).not.toHaveProperty("dev-leases")
    expect(JSON.stringify(privateLoad!.config)).not.toContain("dev-leases")
    expect(JSON.stringify(publicLoad!.config)).not.toContain("dev-leases")
    expect(privateLoad!.config.apps.http.servers.srv0.logs?.logger_names ?? {}).toEqual({})
    await daemonR.data.caddyApplication.stop()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("target construction inherits global OIDC and binary but uses each target's listeners and log root", async () => {
  const configR = projectRegistryDaemonConfigValidate({
    repositoryPath: "/tmp/registry-target-options",
    oidc: caddyConfigGenerateFixtures.oidcOptions,
    caddyBinary: "/validation/wrapper",
    caddyAccessLogRoot: "/var/log/registry-public",
  })
  expect(configR.success).toBe(true)
  if (!configR.success) return
  const publicTarget = caddyInstanceTargetsResolve(configR.data).public
  for (const target of [
    publicTarget,
    {
      adminUrl: "http://localhost:2020",
      httpsListeners: ["100.122.200.114:443"],
      accessLogRoot: "/var/log/registry-private",
    },
  ]) {
    const targetR = await projectRegistryDaemonCaddyTargetCreate(target, configR.data)
    expect(targetR).toMatchObject({
      success: true,
      data: {
        adminUrl: target.adminUrl,
        caddyBin: "/validation/wrapper",
        configOptions: {
          httpsListeners: target.httpsListeners,
          oidc: caddyConfigGenerateFixtures.oidcOptions,
          caddyAccessLogRoot: target.accessLogRoot,
        },
      },
    })
  }
})

test("private target re-reads its baseline on each reconcile so a post-open apps.pki edit is not dropped", async () => {
  const root = await mkdtemp(join(tmpdir(), "registry-target-baseline-"))
  try {
    const path = join(root, "caddy.json")
    const baseline = { apps: { http: { servers: { srv0: { listen: ["100.122.200.114:443"], routes: [] } } } } }
    await writeFile(path, JSON.stringify(baseline))
    const configR = projectRegistryDaemonConfigValidate({ repositoryPath: "/tmp/registry-target-reread" })
    expect(configR.success).toBe(true)
    if (!configR.success) return
    const targetR = await projectRegistryDaemonCaddyTargetCreate(
      { adminUrl: "http://127.0.0.1:2020", httpsListeners: ["100.122.200.114:443"], baseConfigPath: path },
      configR.data,
    )
    if (!targetR.success) throw new Error(targetR.errorMessage)
    const generated = { apps: { http: { servers: { srv0: { listen: ["100.122.200.114:443"], routes: [] } } } } }

    await writeFile(
      path,
      JSON.stringify({
        ...baseline,
        apps: { ...baseline.apps, pki: { certificate_authorities: { local: { install_trust: false } } } },
      }),
    )
    const reconciledR = await targetR.data.configReconcile!(generated as never, [])
    expect(reconciledR).toMatchObject({
      success: true,
      data: { apps: { pki: { certificate_authorities: { local: { install_trust: false } } } } },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
