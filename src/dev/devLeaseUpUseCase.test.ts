import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createResult } from "#result"
import type { Project } from "../project/Project.js"
import type { DevLeaseTracking } from "./DevLeaseTracking.js"
import type { DevProcessRunner } from "./DevProcessRunner.js"
import type { DevProjectFilesystem } from "./DevProjectFilesystem.js"
import type { DevLeaseRecord } from "./devLeaseRecordSchema.js"
import type { DevLeaseTrackingState } from "./devLeaseTrackingState.js"
import { type DevLeaseUpUseCaseOptions, devLeaseUpUseCase } from "./devLeaseUpUseCase.js"

type RunnerCall = { command: string; args: readonly string[]; input: string }

function trackingCreate(initial: DevLeaseRecord[] = []): DevLeaseTracking & { state: DevLeaseTrackingState } {
  const value = {
    state: { version: 1 as const, leases: initial },
    read: async () => createResult(value.state),
    write: async (next: DevLeaseTrackingState) => {
      value.state = next
      return createResult(undefined)
    },
  }
  return value
}

function runnerCreate(
  calls: RunnerCall[],
  behavior: (call: RunnerCall) => { exitCode: number; stdout: string; stderr: string } = () => ({
    exitCode: 0,
    stdout: "",
    stderr: "",
  }),
): DevProcessRunner {
  const stopped = new Set<string>()
  return async (command, args, input) => {
    if (command === "systemctl" && args[0] === "stop") stopped.add(args[1]!)
    if (command === "systemd-run") {
      const unit = args.find((arg) => arg.startsWith("--unit="))?.slice(7)
      if (unit) stopped.delete(unit.endsWith(".service") ? unit : `${unit}.service`)
    }
    calls.push({ command, args, input })
    if (command === "ss") {
      const ports = calls
        .filter((call) => call.command === "systemd-run")
        .map((call) =>
          call.args
            .find((arg) => arg.startsWith("--setenv=PORT="))
            ?.split("=")
            .at(-1),
        )
        .filter(Boolean)
      return createResult({
        exitCode: 0,
        stdout: ports.map((port) => `LISTEN 0 128 127.0.0.1:${port} 0.0.0.0:* cgroup:/test/unit\n`).join(""),
        stderr: "",
      })
    }
    if (command === "systemctl" && args[0] === "show")
      return createResult({ exitCode: 0, stdout: "/test/unit\n", stderr: "" })
    if (command === "systemctl" && args[0] === "is-active") {
      if (stopped.has(args[1]!)) return createResult({ exitCode: 3, stdout: "inactive\n", stderr: "" })
      if (calls.some((call) => call.command === "systemd-run"))
        return createResult({ exitCode: 0, stdout: "active\n", stderr: "" })
      const result = behavior({ command, args, input })
      return createResult(result.stdout === "" && result.exitCode === 0 ? { ...result, stdout: "active\n" } : result)
    }
    return createResult(behavior({ command, args, input }))
  }
}

function filesystemCreate(): DevProjectFilesystem {
  return {
    readFile: async (path) => {
      if (path.endsWith("package.json")) return JSON.stringify({ name: "x", scripts: { dev: "vite" } })
      throw new Error(`ENOENT: ${path}`)
    },
    realpath: async (path) => path,
    stat: async () => ({ isDirectory: () => true }),
  }
}

function clockCreate(start = 1_700_000_000_000): { now: () => number; advance: (ms: number) => void } {
  let now = start
  return {
    now: () => now,
    advance: (ms) => {
      now += ms
    },
  }
}

type Harness = {
  calls: RunnerCall[]
  tracking: DevLeaseTracking & { state: DevLeaseTrackingState }
  clock: { now: () => number; advance: (ms: number) => void }
  fetchCalls: number
  options: (overrides?: Partial<DevLeaseUpUseCaseOptions>) => DevLeaseUpUseCaseOptions
}

function harnessCreate(
  options: {
    leases?: DevLeaseRecord[]
    runnerBehavior?: (call: RunnerCall) => { exitCode: number; stdout: string; stderr: string }
    fetchBehavior?: () => Promise<Response>
    now?: number
  } = {},
): Harness {
  const calls: RunnerCall[] = []
  const tracking = trackingCreate(options.leases ?? [])
  const clock = clockCreate(options.now)
  const fetchBehavior =
    options.fetchBehavior ??
    (async () => {
      harness.fetchCalls += 1
      return new Response("ok", { status: 200 })
    })
  const harness: Harness = {
    calls,
    tracking,
    clock,
    fetchCalls: 0,
    options: (overrides = {}) => ({
      user: "tim",
      name: "akademie",
      projects: [] as Project[],
      portRange: { from: 4400, to: 4402 },
      tracking,
      runner: runnerCreate(calls, options.runnerBehavior),
      userResolve: async () => createResult({ uid: 1002 }),
      projectsRoot: "/projects",
      commandFilesystem: filesystemCreate(),
      pathValue: "/usr/bin",
      fetch: fetchBehavior,
      clock: clock.now,
      wait: async (ms: number) => void clock.advance(ms),
      ...overrides,
    }),
  }
  return harness
}

function projectRow(services: { id: string; dev?: { command: string } }[]): Project {
  return {
    schemaVersion: 2,
    owner: "tim",
    name: "akademie",
    order: 0,
    labels: {},
    services: services.map((service) => ({ units: [], caddy: null, ownership: "registry" as const, ...service })),
  }
}

function leaseCreate(overrides: Partial<DevLeaseRecord> = {}): DevLeaseRecord {
  return {
    projectKey: { owner: "tim", name: "akademie" },
    user: "tim",
    port: 4400,
    unit: "dev-tim-akademie.service",
    state: "active",
    ttlMs: 14_400_000,
    lastSeenAt: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
    ...overrides,
  }
}

describe("devLeaseUpUseCase", () => {
  test("does not hold the reservation lock during health checks and rejects a duplicate start", async () => {
    const harness = harnessCreate()
    let release!: () => void
    let entered!: () => void
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    const ready = new Promise<void>((resolve) => {
      entered = resolve
    })
    const first = devLeaseUpUseCase(
      harness.options({
        fetch: async () => {
          entered()
          await blocked
          return new Response("ok")
        },
      }),
    )
    await ready
    const duplicate = await devLeaseUpUseCase(harness.options())
    expect(duplicate.success).toBe(false)
    if (!duplicate.success) expect(duplicate.errorMessage).toContain("starting")
    const other = await devLeaseUpUseCase(harness.options({ name: "other" }))
    expect(other.success).toBe(true)
    release()
    const result = await first
    expect(result.success).toBe(true)
    expect(harness.tracking.state.leases).toHaveLength(2)
    expect(new Set(harness.tracking.state.leases.map((lease) => lease.port)).size).toBe(2)
  })

  test("rejects an in-flight unit after its record is removed and cleans up without resurrecting it", async () => {
    const harness = harnessCreate()
    let release!: () => void
    let entered!: () => void
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    const ready = new Promise<void>((resolve) => {
      entered = resolve
    })
    const first = devLeaseUpUseCase(
      harness.options({
        fetch: async () => {
          entered()
          await blocked
          return new Response("ok")
        },
      }),
    )
    await ready
    harness.tracking.state = { version: 1, leases: [] }
    const duplicate = await devLeaseUpUseCase(harness.options())
    expect(duplicate.success).toBe(false)
    if (!duplicate.success) expect(duplicate.errorMessage).toContain("starting")
    release()
    const result = await first
    expect(result.success).toBe(false)
    if (!result.success) expect(result.errorMessage).toContain("reservation was removed")
    expect(harness.tracking.state.leases).toEqual([])
    expect(harness.calls.some((call) => call.command === "systemctl" && call.args[0] === "stop")).toBe(true)
  })

  test("does not report success when the final socket check exceeds the deadline", async () => {
    const harness = harnessCreate()
    const runner = runnerCreate(harness.calls)
    const result = await devLeaseUpUseCase(
      harness.options({
        healthTimeoutMs: 100,
        runner: async (command, args, input) => {
          const result = await runner(command, args, input)
          if (command === "systemctl" && args[0] === "show") harness.clock.advance(100)
          return result
        },
      }),
    )
    expect(result.success).toBe(false)
    if (!result.success) expect(result.errorMessage).toContain("timed out")
    expect(harness.tracking.state.leases).toEqual([])
  })

  test("keeps an expired sibling when its unit cannot be stopped", async () => {
    const sibling = leaseCreate({ serviceId: "api", unit: "dev-tim-akademie--api.service", createdAt: 0 })
    const harness = harnessCreate({ leases: [sibling] })
    const runner: DevProcessRunner = async (command, args) =>
      createResult({
        exitCode: command === "systemctl" && args[0] === "stop" ? 1 : 0,
        stdout: command === "systemctl" && args[0] === "is-active" ? "active\n" : "",
        stderr: "",
      })
    const result = await devLeaseUpUseCase(harness.options({ runner }))
    expect(result.success).toBe(false)
    if (!result.success) expect(result.errorMessage).toContain(sibling.unit)
    expect(harness.tracking.state.leases).toEqual([sibling])
  })

  test("aborts an unresponsive health request at its deadline", async () => {
    const harness = harnessCreate()
    const result = await devLeaseUpUseCase(
      harness.options({
        clock: Date.now,
        healthTimeoutMs: 30,
        fetch: async (_input, init) =>
          new Promise((_resolve, reject) =>
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
          ),
      }),
    )
    expect(result.success).toBe(false)
    if (!result.success) expect(result.errorMessage).toContain("timed out")
    expect(harness.tracking.state.leases).toEqual([])
  })
  test("drops an expired sibling service before checking conflicts", async () => {
    const harness = harnessCreate({
      leases: [leaseCreate({ serviceId: "api", unit: "dev-tim-akademie--api.service", createdAt: 0 })],
    })
    const result = await devLeaseUpUseCase(harness.options())
    expect(result.success).toBe(true)
    expect(harness.tracking.state.leases).toHaveLength(1)
    expect(harness.tracking.state.leases[0]?.serviceId).toBeUndefined()
  })

  test("refuses a unit name already tracked by a different lease", async () => {
    const harness = harnessCreate({ leases: [leaseCreate({ projectKey: { owner: "other", name: "other" } })] })
    const result = await devLeaseUpUseCase(harness.options())
    expect(result.success).toBe(false)
    if (!result.success) expect(result.errorMessage).toContain("already in use")
    expect(harness.calls.some((call) => call.command === "systemd-run")).toBe(false)
  })

  test("serializes concurrent starts and persists distinct ports", async () => {
    const harness = harnessCreate()
    const [first, second] = await Promise.all([
      devLeaseUpUseCase(harness.options()),
      devLeaseUpUseCase(harness.options({ name: "other" })),
    ])
    expect(first.success).toBe(true)
    expect(second.success).toBe(true)
    expect(harness.tracking.state.leases).toHaveLength(2)
    expect(new Set(harness.tracking.state.leases.map((lease) => lease.port)).size).toBe(2)
  })
  test("starts the unit with the systemd argv shape and persists the active lease", async () => {
    const harness = harnessCreate()
    const result = await devLeaseUpUseCase(harness.options())

    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data).toMatchObject({
      port: 4400,
      unit: "dev-tim-akademie.service",
      state: "active",
      user: "tim",
    })
    expect(result.data).not.toHaveProperty("hostname")
    expect(harness.tracking.state.leases).toHaveLength(1)
    expect(harness.tracking.state.leases[0]).toMatchObject({ state: "active" })
    const spawn = harness.calls.find((call) => call.command === "systemd-run")
    expect(spawn).toBeDefined()
    expect(spawn!.args).toContain("--property=User=tim")
    expect(spawn!.args).toContain("--property=Slice=user-1002.slice")
    expect(spawn!.args).toContain("--working-directory=/projects/akademie")
    expect(spawn!.args).toContain("--setenv=PORT=4400")
    expect(spawn!.args).toContain("--setenv=HOST=127.0.0.1")
    expect(spawn!.args).toContain("--setenv=DEV_URL=http://127.0.0.1:4400")
    expect(spawn!.args.join("\n")).not.toContain("VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS")
    // `"dev": "vite"` runs the project-local vite binary on the lease port.
    expect(spawn!.args.slice(spawn!.args.indexOf("--") + 1)).toEqual([
      "/projects/akademie/node_modules/.bin/vite",
      "--port",
      "4400",
      "--strictPort",
      "--host",
      "127.0.0.1",
    ])
  })

  test("an idempotent up for the same live lease returns it unchanged without spawning or regenerating", async () => {
    const existing = leaseCreate({ createdAt: 1_700_000_000_000, lastSeenAt: 1_700_000_000_000 })
    const harness = harnessCreate({
      now: 1_700_000_001_000,
      leases: [existing],
      runnerBehavior: (call) =>
        call.command === "systemctl"
          ? { exitCode: 0, stdout: "active\n", stderr: "" }
          : { exitCode: 0, stdout: "", stderr: "" },
    })
    const before = harness.tracking.state
    const result = await devLeaseUpUseCase(harness.options())

    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data).toEqual(existing)
    expect(result.data.port).toBe(4400)
    expect(harness.calls.some((call) => call.command === "systemd-run")).toBe(false)
    expect(harness.tracking.state).toBe(before)
  })

  test("a configured default TTL applies unless a per-lease ttl overrides it", async () => {
    const withDefault = harnessCreate()
    const defaulted = await devLeaseUpUseCase(withDefault.options({ defaultTtlMs: 3_600_000 }))
    expect(defaulted.success).toBe(true)
    if (!defaulted.success) return
    expect(defaulted.data.ttlMs).toBe(3_600_000)
    expect(defaulted.data.createdAt).toBe(1_700_000_000_000)

    const withOverride = harnessCreate()
    const overridden = await devLeaseUpUseCase(withOverride.options({ defaultTtlMs: 3_600_000, ttlMs: 7_200_000 }))
    expect(overridden.success).toBe(true)
    if (!overridden.success) return
    expect(overridden.data.ttlMs).toBe(7_200_000)
  })

  test("a spawn failure stops the unit, deletes the lease, and frees the port", async () => {
    const harness = harnessCreate({
      runnerBehavior: (call) =>
        call.command === "systemd-run"
          ? { exitCode: 1, stdout: "", stderr: "Failed" }
          : { exitCode: 0, stdout: "", stderr: "" },
    })
    const result = await devLeaseUpUseCase(harness.options())

    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.code).toBe("caddy.unavailable")
    expect(harness.tracking.state.leases).toEqual([])
    expect(harness.calls).toContainEqual({
      command: "systemctl",
      args: ["stop", "dev-tim-akademie.service"],
      input: "",
    })
  })

  test("rejects a response from a foreign listener and stops the unit", async () => {
    const harness = harnessCreate()
    let started = false
    const runner: DevProcessRunner = async (command, args, input) => {
      harness.calls.push({ command, args, input })
      if (command === "systemd-run") started = true
      if (command === "systemctl" && args[0] === "stop") started = false
      if (command === "ss")
        return createResult({
          exitCode: 0,
          stdout: started ? "LISTEN 0 128 127.0.0.1:4400 0.0.0.0:* cgroup:/foreign\n" : "",
          stderr: "",
        })
      if (command === "systemctl" && args[0] === "is-active")
        return createResult({ exitCode: started ? 0 : 3, stdout: started ? "active\n" : "inactive\n", stderr: "" })
      if (command === "systemctl" && args[0] === "show")
        return createResult({ exitCode: 0, stdout: "/test/unit\n", stderr: "" })
      return createResult({ exitCode: 0, stdout: "", stderr: "" })
    }
    const result = await devLeaseUpUseCase(harness.options({ runner }))
    expect(result.success).toBe(false)
    if (!result.success) expect(result.errorMessage).toContain("not owned exclusively")
    expect(harness.tracking.state.leases).toEqual([])
    expect(harness.calls.some((call) => call.command === "systemctl" && call.args[0] === "stop")).toBe(true)
  })

  test("rejects a dead unit even if a foreign server responds", async () => {
    const harness = harnessCreate()
    const runner: DevProcessRunner = async (command, args, input) => {
      harness.calls.push({ command, args, input })
      if (command === "systemctl" && args[0] === "is-active")
        return createResult({ exitCode: 3, stdout: "failed\n", stderr: "" })
      return createResult({ exitCode: 0, stdout: "", stderr: "" })
    }
    const result = await devLeaseUpUseCase(harness.options({ runner }))
    expect(result.success).toBe(false)
    if (!result.success) expect(result.errorMessage).toContain("is not active")
    expect(harness.fetchCalls).toBe(0)
    expect(harness.tracking.state.leases).toEqual([])
    expect(harness.calls.some((call) => call.command === "systemctl" && call.args[0] === "stop")).toBe(true)
  })

  test("a health timeout stops the unit and deletes the lease", async () => {
    const harness = harnessCreate({
      now: 0,
      fetchBehavior: async () => {
        throw new Error("ECONNREFUSED")
      },
    })
    const result = await devLeaseUpUseCase(
      harness.options({
        healthTimeoutMs: 2000,
        healthIntervalMs: 500,
        fetch: async () => {
          throw new Error("ECONNREFUSED")
        },
      }),
    )

    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.code).toBe("caddy.unavailable")
    expect(result.errorMessage).toBe("dev server health check timed out")
    expect(harness.tracking.state.leases).toEqual([])
    expect(harness.calls).toContainEqual({
      command: "systemctl",
      args: ["stop", "dev-tim-akademie.service"],
      input: "",
    })
  })

  test("three concurrent leases for one user get distinct ports", async () => {
    const harness = harnessCreate()
    const ports: number[] = []
    for (const name of ["akademie", "werkstatt", "intranet"]) {
      const result = await devLeaseUpUseCase(harness.options({ name }))
      expect(result.success).toBe(true)
      if (!result.success) return
      ports.push(result.data.port)
    }

    expect(new Set(ports).size).toBe(3)
    expect(ports).toEqual([4400, 4401, 4402])
  })

  test("a missing project directory fails without spawning", async () => {
    const harness = harnessCreate()
    const failingFilesystem: DevProjectFilesystem = {
      readFile: async () => {
        throw new Error("ENOENT")
      },
      realpath: async () => {
        throw new Error("ENOENT")
      },
      stat: async () => ({ isDirectory: () => true }),
    }
    const result = await devLeaseUpUseCase(harness.options({ commandFilesystem: failingFilesystem }))

    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.code).toBe("dev.not-found")
    expect(harness.calls).toEqual([])
    expect(harness.tracking.state.leases).toEqual([])
  })

  test("a missing dev script fails without spawning", async () => {
    const harness = harnessCreate()
    const filesystem: DevProjectFilesystem = {
      readFile: async () => JSON.stringify({ name: "akademie" }),
      realpath: async (path) => path,
      stat: async () => ({ isDirectory: () => true }),
    }
    const result = await devLeaseUpUseCase(harness.options({ commandFilesystem: filesystem }))

    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.code).toBe("request.invalid")
    expect(harness.calls.some((call) => call.command === "systemd-run")).toBe(false)
    expect(harness.tracking.state.leases).toEqual([])
  })

  test("an active lease persists without any Caddy regenerate", async () => {
    const harness = harnessCreate()
    const result = await devLeaseUpUseCase(harness.options())

    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.state).toBe("active")
    expect(harness.calls.some((call) => call.command === "systemd-run")).toBe(true)
  })

  test("a row dev.command beats the package.json dev script with substituted placeholders", async () => {
    const harness = harnessCreate()
    const projects: Project[] = [
      projectRow([{ id: "web", dev: { command: "bun run vite --host {host} --port {port}" } }]),
    ]
    const result = await devLeaseUpUseCase(harness.options({ projects }))

    expect(result.success).toBe(true)
    if (!result.success) return
    const spawn = harness.calls.find((call) => call.command === "systemd-run")
    expect(spawn).toBeDefined()
    expect(spawn!.args.slice(-6)).toEqual(["run", "vite", "--host", "127.0.0.1", "--port", "4400"])
    expect(spawn!.args).toContain("--setenv=PORT=4400")
  })

  test("an explicit argv override still beats the row dev.command", async () => {
    const harness = harnessCreate()
    const projects: Project[] = [projectRow([{ id: "web", dev: { command: "bun run vite --port {port}" } }])]
    const result = await devLeaseUpUseCase(
      harness.options({ projects, command: { command: "node", args: ["./server.mjs"] } }),
    )

    expect(result.success).toBe(true)
    if (!result.success) return
    const spawn = harness.calls.find((call) => call.command === "systemd-run")
    expect(spawn!.args.slice(-2)).toEqual(["node", "./server.mjs"])
  })

  test("a service id selects its own dev.command among several services", async () => {
    const harness = harnessCreate()
    const projects: Project[] = [
      projectRow([
        { id: "web", dev: { command: "bun run vite --port {port}" } },
        { id: "api", dev: { command: "bun run ./api.ts --port {port}" } },
      ]),
    ]
    const result = await devLeaseUpUseCase(harness.options({ projects, serviceId: "api" }))

    expect(result.success).toBe(true)
    if (!result.success) return
    const spawn = harness.calls.find((call) => call.command === "systemd-run")
    expect(spawn!.args.slice(-4)).toEqual(["run", "./api.ts", "--port", "4400"])
  })

  test("several services without a service id use the single service that declares dev", async () => {
    const harness = harnessCreate()
    const projects: Project[] = [
      projectRow([{ id: "web" }, { id: "api", dev: { command: "bun run ./api.ts --port {port}" } }, { id: "convex" }]),
    ]
    const result = await devLeaseUpUseCase(harness.options({ projects }))

    expect(result.success).toBe(true)
    if (!result.success) return
    const spawn = harness.calls.find((call) => call.command === "systemd-run")
    expect(spawn!.args.slice(-4)).toEqual(["run", "./api.ts", "--port", "4400"])
  })

  test("several services that all declare dev fall back to the package.json dev script", async () => {
    const harness = harnessCreate()
    const projects: Project[] = [
      projectRow([
        { id: "web", dev: { command: "bun run vite --port {port}" } },
        { id: "api", dev: { command: "bun run ./api.ts --port {port}" } },
      ]),
    ]
    const result = await devLeaseUpUseCase(harness.options({ projects }))

    expect(result.success).toBe(true)
    if (!result.success) return
    const spawn = harness.calls.find((call) => call.command === "systemd-run")
    expect(spawn!.args.at(-6)).toBe("/projects/akademie/node_modules/.bin/vite")
  })

  test("an unknown service id is not found and spawns nothing", async () => {
    const harness = harnessCreate()
    const projects: Project[] = [projectRow([{ id: "web" }])]
    const result = await devLeaseUpUseCase(harness.options({ projects, serviceId: "api" }))

    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.code).toBe("dev.not-found")
    expect(harness.calls).toEqual([])
  })

  test("a lease for another service of the same project is a conflict", async () => {
    const harness = harnessCreate({ leases: [leaseCreate({ serviceId: "web" })] })
    const result = await devLeaseUpUseCase(harness.options({ serviceId: "api" }))

    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.code).toBe("projects.conflict")
  })

  test("no registry row is needed: the directory under an allowed root is enough", async () => {
    const harness = harnessCreate()
    const result = await devLeaseUpUseCase(
      harness.options({
        projectsRoot: undefined,
        roots: [{ path: "/projects", users: ["leo", "david", "tim", "mit"] }],
      }),
    )

    expect(result.success).toBe(true)
    const spawn = harness.calls.find((call) => call.command === "systemd-run")
    expect(spawn!.args).toContain("--working-directory=/projects/akademie")
  })

  test("a caller missing from every root allowlist is forbidden before anything spawns", async () => {
    const harness = harnessCreate()
    const result = await devLeaseUpUseCase(
      harness.options({ projectsRoot: undefined, roots: [{ path: "/projects", users: ["leo", "david"] }] }),
    )

    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.code).toBe("dev.forbidden")
    expect(harness.calls).toEqual([])
    expect(harness.tracking.state.leases).toEqual([])
  })

  test("the default health wait allows 90s for a cold dev server", async () => {
    let attempts = 0
    const harness = harnessCreate({
      fetchBehavior: async () => {
        attempts += 1
        if (harness.clock.now() - 1_700_000_000_000 < 80_000) throw new Error("ECONNREFUSED")
        return new Response("ok")
      },
    })
    const result = await devLeaseUpUseCase(harness.options({ healthIntervalMs: 5_000 }))

    expect(result.success).toBe(true)
    expect(attempts).toBeGreaterThan(1)
  })

  test("neither row nor manifest reports the project in the missing-contract error", async () => {
    const harness = harnessCreate()
    const filesystem: DevProjectFilesystem = {
      readFile: async () => JSON.stringify({ name: "akademie" }),
      realpath: async (path) => path,
      stat: async () => ({ isDirectory: () => true }),
    }
    const projects: Project[] = [projectRow([])]
    const result = await devLeaseUpUseCase(harness.options({ projects, commandFilesystem: filesystem }))

    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.code).toBe("request.invalid")
    expect(result.errorMessage).toBe(
      "dev command for project tim/akademie is not configured (dev package.json has no dev script)",
    )
    expect(harness.calls.some((call) => call.command === "systemd-run")).toBe(false)
  })

  test("an expired live lease is cleaned up and replaced with a fresh lease", async () => {
    const expired = leaseCreate({ createdAt: 1_700_000_000_000, lastSeenAt: 1_700_000_000_000, ttlMs: 1_000 })
    const harness = harnessCreate({
      now: 1_700_000_010_000,
      leases: [expired],
      runnerBehavior: (call) =>
        call.command === "systemctl"
          ? { exitCode: 0, stdout: "active\n", stderr: "" }
          : { exitCode: 0, stdout: "", stderr: "" },
    })
    const result = await devLeaseUpUseCase(harness.options())

    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.state).toBe("active")
    expect(result.data.createdAt).toBe(1_700_000_010_000)
    expect(result.data.ttlMs).toBe(14_400_000)
    expect(harness.tracking.state.leases).toHaveLength(1)
    expect(harness.calls).toContainEqual({
      command: "systemctl",
      args: ["stop", "dev-tim-akademie.service"],
      input: "",
    })
    expect(harness.calls).toContainEqual({
      command: "systemctl",
      args: ["reset-failed", "dev-tim-akademie.service"],
      input: "",
    })
    expect(harness.calls.some((call) => call.command === "systemd-run")).toBe(true)
  })

  test("worktrees select their matching root and have independent leases", async () => {
    const temp = await mkdtemp(join(tmpdir(), "registry-instances-"))
    try {
      const a = join(temp, "a")
      const b = join(temp, "b")
      const main = join(b, "akademie")
      const wt = join(temp, "wt")
      await mkdir(join(a, "akademie"), { recursive: true })
      await mkdir(main, { recursive: true })
      for (const dir of [join(a, "akademie"), main]) {
        execFileSync("git", ["init", "-q", dir])
        execFileSync("git", [
          "-C",
          dir,
          "-c",
          "user.name=test",
          "-c",
          "user.email=test@example.com",
          "commit",
          "-q",
          "--allow-empty",
          "-m",
          "initial",
        ])
      }
      execFileSync("git", ["-C", main, "worktree", "add", "-q", "-b", "test", wt])
      const harness = harnessCreate()
      const common = {
        roots: [{ path: a }, { path: b }],
        userResolve: async () => createResult({ uid: process.getuid?.() ?? 0 }),
      }
      const first = await devLeaseUpUseCase(harness.options({ ...common, directory: main }))
      const capped = await devLeaseUpUseCase(harness.options({ ...common, directory: wt, maxLeasesPerUser: 1 }))
      expect(capped.success).toBe(false)
      if (!capped.success) expect(capped.errorMessage).toContain("limit 1")
      const second = await devLeaseUpUseCase(harness.options({ ...common, directory: wt }))
      expect(first.success).toBe(true)
      expect(second.success).toBe(true)
      if (!first.success || !second.success) return
      expect(first.data.directory).toBe(await realpath(main))
      expect(second.data.directory).toBe(await realpath(wt))
      expect(second.data.unit).not.toBe(first.data.unit)
      expect(second.data.port).not.toBe(first.data.port)
      const again = await devLeaseUpUseCase(harness.options({ ...common, directory: wt }))
      expect(again.success && again.data.unit).toBe(second.data.unit)
      const conflict = await devLeaseUpUseCase(harness.options({ ...common, directory: wt, serviceId: "api" }))
      expect(conflict.success).toBe(false)
      const forbidden = await devLeaseUpUseCase(
        harness.options({ ...common, roots: [{ path: a }, { path: b, users: ["other"] }], directory: wt }),
      )
      expect(forbidden.success).toBe(false)
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
  })

  test("a stale lease with a dead unit is replaced instead of touched", async () => {
    const harness = harnessCreate({
      now: 1_700_000_001_000,
      leases: [leaseCreate({ lastSeenAt: 1_700_000_000_000 })],
      runnerBehavior: (call) => {
        if (call.command === "systemctl" && call.args[0] === "is-active") {
          return { exitCode: 3, stdout: "inactive\n", stderr: "" }
        }
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    })
    const result = await devLeaseUpUseCase(harness.options())

    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.state).toBe("active")
    expect(harness.tracking.state.leases).toHaveLength(1)
    expect(harness.calls.some((call) => call.command === "systemd-run")).toBe(true)
  })
})
