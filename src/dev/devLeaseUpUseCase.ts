import { createHash } from "node:crypto"
import { createResult, createResultError, createResultErrorCode, type PromiseResult } from "#result"
import type { Project } from "../project/Project.js"
import type { ProjectPortRange } from "../project/projectPortNext.js"
import type { ProjectService } from "../project/projectServiceSchema.js"
import type { DevCommandOverride } from "./DevCommandOverride.js"
import type { DevLeaseTracking } from "./DevLeaseTracking.js"
import type { DevProcessRunner } from "./DevProcessRunner.js"
import type { DevProjectFilesystem } from "./DevProjectFilesystem.js"
import type { DevRoot } from "./DevRoot.js"
import { devCheckoutRootResolve } from "./devCheckoutRootResolve.js"
import { devCommandResolve } from "./devCommandResolve.js"
import { devLeaseCleanup } from "./devLeaseCleanup.js"
import { devLeaseExclusive } from "./devLeaseExclusive.js"
import type { DevLeaseRecord } from "./devLeaseRecordSchema.js"
import { devLeaseStartingGraceMs } from "./devLeaseStartingGraceMs.js"
import { devLeaseStartsInFlight } from "./devLeaseStartsInFlight.js"
import { devListeningSockets } from "./devListeningSockets.js"
import { devPortAllocate } from "./devPortAllocate.js"
import { devUnitAlive } from "./devUnitAlive.js"
import { devUnitName } from "./devUnitName.js"
import { devUnitStart } from "./devUnitStart.js"

export const devLeaseDefaultTtlMs = 14_400_000
// Cold vite/rsbuild starts (dependency pre-bundling) routinely exceed 30s.
export const devLeaseDefaultHealthTimeoutMs = 90_000
const devLeaseDefaultHealthIntervalMs = 250

export type DevLeaseUpUseCaseOptions = {
  user: string
  name: string
  ttlMs?: number
  serviceId?: string
  projects: readonly Project[]
  portRange?: ProjectPortRange
  tracking: DevLeaseTracking
  runner: DevProcessRunner
  userResolve: (username: string) => PromiseResult<{ uid: number }>
  /** Allowed dev roots; `projectsRoot` is the legacy all-users single root. */
  roots?: readonly DevRoot[]
  rootPath?: string
  directory?: string
  directoryExplicit?: boolean
  maxLeasesPerUser?: number
  projectsRoot?: string
  commandFilesystem?: DevProjectFilesystem
  command?: DevCommandOverride
  pathValue?: string
  fetch?: (input: string, init?: RequestInit) => Promise<Response>
  clock?: () => number
  wait?: (ms: number) => Promise<void>
  defaultTtlMs?: number
  healthTimeoutMs?: number
  healthIntervalMs?: number
}

const devLeaseLoopbackHost = "127.0.0.1"

type RowDevCommand = { kind: "none" } | { kind: "command"; command: string } | { kind: "service-missing" }

/**
 * The caller's own registry row may pin a per-service `dev.command`. With
 * `serviceId` that service is used (unknown service → error); without it the
 * single service carrying `dev` is used, so multi-service rows (web + api +
 * convex) work as long as exactly one service declares a dev command.
 */
function rowDevCommandFind(
  projects: readonly Project[],
  user: string,
  name: string,
  serviceId?: string,
): RowDevCommand {
  const row = projects.find((project) => project.owner === user && project.name === name)
  const services = row?.services
  const candidates = Array.isArray(services)
    ? services.filter((service): service is ProjectService => typeof service === "object" && service !== null)
    : []
  if (serviceId !== undefined) {
    const picked = candidates.find((service) => service.id === serviceId)
    if (picked === undefined) return { kind: "service-missing" }
    const command = picked.dev?.command
    return typeof command === "string" ? { kind: "command", command } : { kind: "none" }
  }
  const withDev = candidates.filter((service) => typeof service.dev?.command === "string")
  const only = withDev.length === 1 ? withDev[0]?.dev?.command : undefined
  return typeof only === "string" ? { kind: "command", command: only } : { kind: "none" }
}

function leaseKeyMatch(lease: DevLeaseRecord, user: string, name: string, serviceId?: string): boolean {
  return (
    lease.projectKey.owner === user &&
    lease.projectKey.name === name &&
    (lease.serviceId ?? undefined) === (serviceId ?? undefined)
  )
}

async function healthWait(options: {
  fetch: (input: string, init?: RequestInit) => Promise<Response>
  clock: () => number
  wait: (ms: number) => Promise<void>
  port: number
  deadline: number
  intervalMs: number
  runner: DevProcessRunner
  unit: string
}): PromiseResult<void> {
  const op = "devLeaseUp"
  for (;;) {
    const alive = await devUnitAlive({ runner: options.runner, unit: options.unit })
    if (!alive.success) return alive
    if (!alive.data) return createResultErrorCode(op, `dev unit ${options.unit} is not active`, "caddy.unavailable")
    const remaining = options.deadline - options.clock()
    if (remaining <= 0) return createResultErrorCode(op, "dev server health check timed out", "caddy.unavailable")
    try {
      const signal = AbortSignal.timeout(Math.max(1, Math.ceil(remaining)))
      const response = await options.fetch(`http://127.0.0.1:${options.port}/`, { signal })
      try {
        await response.arrayBuffer()
      } catch {
        if (signal.aborted) throw new Error("health check timed out")
        // An unreadable body still proves the server is up.
      }
      let group: Awaited<ReturnType<DevProcessRunner>>
      try {
        group = await options.runner("systemctl", ["show", options.unit, "--property=ControlGroup", "--value"], "")
      } catch {
        return createResultErrorCode(op, `cannot determine cgroup for dev unit ${options.unit}`, "caddy.unavailable")
      }
      if (!group.success) return group
      const cgroup = group.data.stdout.trim()
      if (group.data.exitCode !== 0 || !cgroup.startsWith("/") || cgroup === "/") {
        return createResultErrorCode(op, `cannot determine cgroup for dev unit ${options.unit}`, "caddy.unavailable")
      }
      const sockets = await devListeningSockets(options.runner)
      if (!sockets.success) return sockets
      const listeners = sockets.data.filter((socket) => socket.port === options.port)
      if (
        listeners.length === 0 ||
        listeners.some((socket) => socket.cgroup !== cgroup && !socket.cgroup?.startsWith(`${cgroup}/`))
      ) {
        return createResultErrorCode(
          op,
          `port ${options.port} is not owned exclusively by dev unit ${options.unit}`,
          "caddy.unavailable",
        )
      }
      const stillAlive = await devUnitAlive({ runner: options.runner, unit: options.unit })
      if (!stillAlive.success) return stillAlive
      if (!stillAlive.data)
        return createResultErrorCode(op, `dev unit ${options.unit} is not active`, "caddy.unavailable")
      if (options.clock() >= options.deadline)
        return createResultErrorCode(op, "dev server health check timed out", "caddy.unavailable")
      return createResult(undefined)
    } catch {
      if (options.clock() >= options.deadline) {
        return createResultErrorCode(op, "dev server health check timed out", "caddy.unavailable")
      }
      await options.wait(Math.min(options.intervalMs, Math.max(0, options.deadline - options.clock())))
    }
  }
}

export function devLeaseUpUseCase(options: DevLeaseUpUseCaseOptions): PromiseResult<DevLeaseRecord> {
  const op = "devLeaseUp"
  if (typeof options !== "object" || options === null) {
    return Promise.resolve(createResultError(op, "dev up options are required"))
  }
  return upInternal(options, op)
}

async function upInternal(options: DevLeaseUpUseCaseOptions, op: string): PromiseResult<DevLeaseRecord> {
  if (options.tracking === undefined || options.runner === undefined) {
    return createResultError(op, "dev up dependencies are unavailable")
  }
  if (typeof options.user !== "string" || typeof options.name !== "string" || !Array.isArray(options.projects)) {
    return createResultError(op, "dev up options are invalid")
  }
  if (typeof options.userResolve !== "function") return createResultError(op, "dev user resolution is unavailable")
  const ttlMs = options.ttlMs ?? options.defaultTtlMs ?? devLeaseDefaultTtlMs
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) return createResultError(op, "dev TTL is invalid")
  const clock = options.clock ?? Date.now
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => globalThis.setTimeout(resolve, ms)))
  const fetch = options.fetch ?? ((input: string, init?: RequestInit) => globalThis.fetch(input, init))
  const healthTimeoutMs = options.healthTimeoutMs ?? devLeaseDefaultHealthTimeoutMs
  const healthIntervalMs = options.healthIntervalMs ?? devLeaseDefaultHealthIntervalMs
  const pathValue = options.pathValue ?? process.env.PATH ?? ""
  if (pathValue.trim() === "") return createResultError(op, "dev PATH is not configured")

  const reserved = await devLeaseExclusive(
    async (): PromiseResult<
      { lease: DevLeaseRecord; uid: number; command: string; args: readonly string[] } | { existing: DevLeaseRecord }
    > => {
      const roots: readonly DevRoot[] =
        options.roots ?? (options.projectsRoot === undefined ? [] : [{ path: options.projectsRoot }])
      let userR: Awaited<ReturnType<DevLeaseUpUseCaseOptions["userResolve"]>>
      try {
        userR = await options.userResolve(options.user)
      } catch {
        return createResultError(op, "dev user resolution is unavailable")
      }
      if (!userR.success) return userR
      const directoryR = await devCheckoutRootResolve({
        roots,
        user: options.user,
        project: options.name,
        uid: userR.data.uid,
        ...(options.rootPath === undefined ? {} : { rootPath: options.rootPath }),
        ...(options.directory === undefined ? {} : { directory: options.directory }),
        ...(options.directoryExplicit === undefined ? {} : { directoryExplicit: options.directoryExplicit }),
        ...(options.commandFilesystem === undefined ? {} : { filesystem: options.commandFilesystem }),
      })
      if (!directoryR.success) return directoryR
      const directory = directoryR.data.checkout
      const instance =
        directory === directoryR.data.directory
          ? "main"
          : `wt${createHash("sha256").update(directory).digest("hex").slice(0, 8)}`

      const unitR = devUnitName({
        user: options.user,
        project: options.name,
        ...(options.serviceId === undefined ? {} : { serviceId: options.serviceId }),
        instance,
      })
      if (!unitR.success) return unitR
      if (devLeaseStartsInFlight.has(unitR.data))
        return createResultErrorCode(op, `dev unit ${unitR.data} is starting`, "projects.conflict")

      const stateR = await options.tracking.read()
      if (!stateR.success) return stateR
      let leases = stateR.data.leases
      const now = clock()

      // Prune stale sibling services before deciding whether they conflict.
      for (const lease of [...leases]) {
        if (
          lease.projectKey.owner !== options.user ||
          lease.projectKey.name !== options.name ||
          (lease.directory ?? directoryR.data.directory) !== directory ||
          leaseKeyMatch(lease, options.user, options.name, options.serviceId)
        )
          continue
        const aliveR = await devUnitAlive({ runner: options.runner, unit: lease.unit })
        if (!aliveR.success) return aliveR
        if (
          (lease.state === "starting" &&
            (devLeaseStartsInFlight.has(lease.unit) ||
              now <
                (lease.startingDeadline ?? lease.createdAt + devLeaseDefaultHealthTimeoutMs) +
                  devLeaseStartingGraceMs)) ||
          (aliveR.data && now < lease.createdAt + lease.ttlMs && lease.state === "active")
        )
          continue
        await devLeaseCleanup({ runner: options.runner, unit: lease.unit })
        const stopped = await devUnitAlive({ runner: options.runner, unit: lease.unit })
        if (!stopped.success || stopped.data)
          return createResultErrorCode(op, `dev sibling unit ${lease.unit} could not be stopped`, "projects.conflict")
        leases = leases.filter((entry) => entry !== lease)
        const dropR = await options.tracking.write({ version: 1, leases })
        if (!dropR.success) return dropR
      }

      const sibling = leases.find(
        (lease) =>
          lease.projectKey.owner === options.user &&
          lease.projectKey.name === options.name &&
          (lease.directory ?? directoryR.data.directory) === directory &&
          !leaseKeyMatch(lease, options.user, options.name, options.serviceId),
      )
      if (sibling !== undefined) {
        // One lease per project: a second service needs `dev down` first.
        return createResultErrorCode(
          op,
          `dev project ${options.user}/${options.name} already runs ${sibling.serviceId === undefined ? "without a service" : `service ${sibling.serviceId}`}; run dev down first`,
          "projects.conflict",
        )
      }
      const existing = leases.find(
        (lease) =>
          leaseKeyMatch(lease, options.user, options.name, options.serviceId) &&
          (lease.directory ?? directoryR.data.directory) === directory,
      )
      const collision = leases.find(
        (lease) =>
          lease.projectKey.owner === options.user &&
          lease.projectKey.name === options.name &&
          (lease.instance ?? "main") === instance &&
          lease.directory !== undefined &&
          lease.directory !== directory,
      )
      if (collision !== undefined)
        return createResultErrorCode(
          op,
          `dev instance ${instance} is already in use by ${collision.directory}; run dev down first`,
          "projects.conflict",
        )
      let base = leases
      if (existing !== undefined) {
        if (
          existing.state === "starting" &&
          (devLeaseStartsInFlight.has(existing.unit) ||
            now <
              (existing.startingDeadline ?? existing.createdAt + devLeaseDefaultHealthTimeoutMs) +
                devLeaseStartingGraceMs)
        )
          return createResultErrorCode(op, `dev unit ${existing.unit} is starting`, "projects.conflict")
        const aliveR = await devUnitAlive({ runner: options.runner, unit: existing.unit })
        if (!aliveR.success) return aliveR
        if (existing.state === "active" && aliveR.data && now < existing.createdAt + existing.ttlMs) {
          // Hard expiry: a re-run on a live unexpired lease changes nothing, not
          // even lastSeenAt, so the lease keeps its original createdAt + ttlMs.
          return createResult({ existing })
        }
        // A dead unit or a live lease already past its hard expiry is cleaned up
        // and replaced with a fresh lease below instead of being returned: the
        // reaper would drop an expired lease on its next tick anyway.
        await devLeaseCleanup({ runner: options.runner, unit: existing.unit })
        const stopped = await devUnitAlive({ runner: options.runner, unit: existing.unit })
        if (!stopped.success || stopped.data)
          return createResultErrorCode(op, `dev unit ${existing.unit} could not be stopped`, "projects.conflict")
        base = leases.filter((lease) => lease !== existing)
        const dropR = await options.tracking.write({ version: 1, leases: base })
        if (!dropR.success) return dropR
      }

      const maxLeases = options.maxLeasesPerUser ?? Number(process.env.PROJECT_REGISTRY_DEV_MAX_LEASES_PER_USER ?? 8)
      if (!Number.isSafeInteger(maxLeases) || maxLeases < 1) return createResultError(op, "dev lease limit is invalid")
      let liveCount = 0
      for (const lease of base.filter(
        (entry) =>
          entry.projectKey.owner === options.user &&
          (entry.state === "starting" || now < entry.createdAt + entry.ttlMs),
      )) {
        if (
          lease.state === "starting" &&
          (devLeaseStartsInFlight.has(lease.unit) ||
            now <
              (lease.startingDeadline ?? lease.createdAt + devLeaseDefaultHealthTimeoutMs) + devLeaseStartingGraceMs)
        ) {
          liveCount++
          continue
        }
        const aliveR = await devUnitAlive({ runner: options.runner, unit: lease.unit })
        if (!aliveR.success) return aliveR
        if (aliveR.data) liveCount++
      }
      if (liveCount >= maxLeases)
        return createResultErrorCode(
          op,
          `dev lease limit ${maxLeases} reached; run dev down first`,
          "projects.conflict",
        )

      const rowCommand = rowDevCommandFind(options.projects, options.user, options.name, options.serviceId)
      if (rowCommand.kind === "service-missing") {
        return createResultErrorCode(
          op,
          `service ${options.serviceId} is not registered for ${options.user}/${options.name}`,
          "dev.not-found",
        )
      }
      const socketsR = await devListeningSockets(options.runner)
      if (!socketsR.success) return socketsR
      const portR = devPortAllocate(
        options.projects,
        base,
        options.portRange,
        socketsR.data.map((socket) => socket.port),
      )
      if (!portR.success) return portR
      const commandR = await devCommandResolve({
        directory,
        projectsRoot: directory === directoryR.data.directory ? directoryR.data.root : directory,
        ...(options.commandFilesystem === undefined ? {} : { filesystem: options.commandFilesystem }),
        ...(options.command === undefined ? {} : { override: options.command }),
        ...(rowCommand.kind === "command" ? { rowCommand: rowCommand.command } : {}),
        port: portR.data,
        host: devLeaseLoopbackHost,
        project: `${options.user}/${options.name}`,
      })
      if (!commandR.success) return commandR
      if (base.some((entry) => entry.unit === unitR.data)) {
        return createResultErrorCode(
          op,
          `dev unit ${unitR.data} is already in use; run dev down first`,
          "projects.conflict",
        )
      }

      const lease: DevLeaseRecord = {
        projectKey: { owner: options.user, name: options.name },
        ...(options.serviceId === undefined ? {} : { serviceId: options.serviceId }),
        user: options.user,
        directory,
        instance,
        port: portR.data,
        unit: unitR.data,
        state: "starting",
        startingDeadline: now + healthTimeoutMs,
        ttlMs,
        lastSeenAt: now,
        createdAt: now,
      }
      const startingR = await options.tracking.write({ version: 1, leases: [...base, lease] })
      if (!startingR.success) return startingR
      devLeaseStartsInFlight.add(lease.unit)

      return createResult({ lease, uid: userR.data.uid, command: commandR.data.command, args: commandR.data.args })
    },
  )
  if (!reserved.success) return reserved
  if ("existing" in reserved.data) return createResult(reserved.data.existing)
  const { lease, uid, command, args } = reserved.data
  async function cleanup(): Promise<void> {
    await devLeaseExclusive(async () => {
      const state = await options.tracking.read()
      await devLeaseCleanup({ runner: options.runner, unit: lease.unit })
      if (!state.success) return
      const current = state.data.leases.find((entry) => entry.unit === lease.unit)
      const alive = await devUnitAlive({ runner: options.runner, unit: lease.unit })
      if (
        current !== undefined &&
        current.createdAt === lease.createdAt &&
        current.state === "starting" &&
        alive.success &&
        !alive.data
      )
        await options.tracking.write({
          version: 1,
          leases: state.data.leases.filter((entry) => entry.unit !== lease.unit),
        })
    })
  }

  try {
    const startR = await devUnitStart({
      runner: options.runner,
      spec: {
        unit: lease.unit,
        user: options.user,
        uid,
        workingDirectory: lease.directory!,
        instance: lease.instance!,
        port: lease.port,
        pathValue,
        command,
        args,
      },
    })
    if (!startR.success) {
      await cleanup()
      return startR
    }
    const healthR = await healthWait({
      fetch,
      clock,
      wait,
      port: lease.port,
      deadline: lease.startingDeadline!,
      intervalMs: healthIntervalMs,
      runner: options.runner,
      unit: lease.unit,
    })
    if (!healthR.success) {
      await cleanup()
      return healthR
    }
    const { startingDeadline: _startingDeadline, ...leaseWithoutDeadline } = lease
    const active: DevLeaseRecord = { ...leaseWithoutDeadline, state: "active", lastSeenAt: clock() }
    const activeR = await devLeaseExclusive(async () => {
      const state = await options.tracking.read()
      if (!state.success) return state
      if (
        !state.data.leases.some(
          (entry) => entry.unit === lease.unit && entry.createdAt === lease.createdAt && entry.state === "starting",
        )
      )
        return createResultErrorCode(op, `dev unit ${lease.unit} reservation was removed`, "projects.conflict")
      if (clock() >= lease.startingDeadline!)
        return createResultErrorCode(op, "dev server health check timed out", "caddy.unavailable")
      return options.tracking.write({
        version: 1,
        leases: state.data.leases.map((entry) => (entry.unit === lease.unit ? active : entry)),
      })
    })
    if (!activeR.success) {
      await cleanup()
      return activeR
    }
    // Localhost-only: nothing is injected into the Caddy config, so no
    // regenerate is needed. The first post-deploy reconcile writes a config
    // without dev-lease routes, which drops any previously generated ones.
    return createResult(active)
  } catch {
    await cleanup()
    return createResultError(op, `dev unit ${lease.unit} start failed unexpectedly`)
  } finally {
    devLeaseStartsInFlight.delete(lease.unit)
  }
}
