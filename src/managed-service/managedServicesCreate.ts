import { join } from "node:path"
import { createResult, createResultErrorCode, type PromiseResult, type Result } from "#result"
import type { Actor } from "../access/Actor.js"
import type { DevProcessRunner } from "../dev/DevProcessRunner.js"
import type { DevProjectFilesystem } from "../dev/DevProjectFilesystem.js"
import type { Project } from "../project/Project.js"
import type { ManagedServiceAction } from "./ManagedServiceAction.js"
import type { ManagedServiceAotFilesystem } from "./ManagedServiceAotFilesystem.js"
import type { ManagedServiceAotRebuildResult } from "./ManagedServiceAotRebuildResult.js"
import type { ManagedServiceAotRunAs } from "./ManagedServiceAotRunAs.js"
import type { ManagedServiceConfig } from "./ManagedServiceConfig.js"
import type { ManagedServiceEntry } from "./ManagedServiceEntry.js"
import type { ManagedServiceFilesystem } from "./ManagedServiceFilesystem.js"
import type { ManagedServiceLogStreamer } from "./ManagedServiceLogStreamer.js"
import type { ManagedServiceStatus } from "./ManagedServiceStatus.js"
import type { ManagedServices, ManagedServiceTarget } from "./ManagedServices.js"
import { managedServiceAotFilesystemDefault } from "./managedServiceAotFilesystemDefault.js"
import {
  type ManagedServiceAotPrepared,
  managedServiceAotCandidate,
  managedServiceAotDeclarable,
  managedServiceAotPrepare,
} from "./managedServiceAotPrepare.js"
import { managedServiceAuditAppend } from "./managedServiceAuditAppend.js"
import { managedServiceAuthorize } from "./managedServiceAuthorize.js"
import { managedServiceEntriesList } from "./managedServiceEntriesList.js"
import { managedServiceLogsArgs } from "./managedServiceLogsArgs.js"
import { type ManagedServiceReconcileSummary, managedServiceReconcile } from "./managedServiceReconcile.js"
import { managedServiceSelect } from "./managedServiceSelect.js"
import { managedServiceStatusRead } from "./managedServiceStatusRead.js"
import { managedServiceSystemctl } from "./managedServiceSystemctl.js"
import { managedServiceUnitMarker } from "./managedServiceUnitMarker.js"

export type ManagedServicesCreateOptions = {
  config: ManagedServiceConfig
  projectsRead: () => PromiseResult<readonly Project[]>
  runner: DevProcessRunner
  filesystem: ManagedServiceFilesystem
  projectFilesystem: DevProjectFilesystem
  logStreamer: ManagedServiceLogStreamer
  clock?: () => number
  logger?: (message: string) => void
  /** AOT compile reads; defaults to the real filesystem. */
  aotFilesystem?: ManagedServiceAotFilesystem
  /**
   * Identity AOT compiles run as. Defaults to the configured service user when
   * the daemon runs as root (the unit's identity); undefined runs as the daemon user.
   */
  aotRunAs?: ManagedServiceAotRunAs | undefined
}

/**
 * Registry-managed permanent services: the reconcile queue plus the `svc`
 * verbs. Every entry point is gated by `config.enabled`; disabled, nothing is
 * read from or written to disk and no systemctl/journalctl runs.
 */
export function managedServicesCreate(options: ManagedServicesCreateOptions): ManagedServices {
  const { config, runner } = options
  const clock = options.clock ?? Date.now
  const aotFilesystem = options.aotFilesystem ?? managedServiceAotFilesystemDefault()
  const aotRunAs: ManagedServiceAotRunAs | undefined =
    options.aotRunAs !== undefined
      ? options.aotRunAs
      : process.getuid?.() === 0
        ? {
            user: config.user,
            group: config.group,
            homeDirectory: config.homeDirectory,
            pathValue: config.pathValue,
          }
        : undefined
  let running: Promise<Result<ManagedServiceReconcileSummary>> | undefined
  let pending: Promise<Result<ManagedServiceReconcileSummary>> | undefined
  let pendingStartup = false
  let last: Result<ManagedServiceReconcileSummary> | undefined

  function disabled<T>(op: string): Result<T> {
    return createResultErrorCode(op, "Managed services are disabled.", "services.disabled")
  }

  async function reconcileOnce(startup: boolean): Promise<Result<ManagedServiceReconcileSummary>> {
    const projectsR = await options.projectsRead()
    if (!projectsR.success) return projectsR
    const summaryR = await managedServiceReconcile({
      config,
      projects: projectsR.data,
      runner,
      filesystem: options.filesystem,
      projectFilesystem: options.projectFilesystem,
      startup,
    })
    if (summaryR.success) {
      const { written, removed, failures } = summaryR.data
      if (written.length > 0 || removed.length > 0 || failures.length > 0) {
        options.logger?.(
          `managed services: written=${written.join(",") || "-"} removed=${removed.join(",") || "-"} failures=${failures.join("; ") || "-"}`,
        )
      }
    }
    return summaryR
  }

  function reconcile(startup = false): PromiseResult<ManagedServiceReconcileSummary> {
    if (!config.enabled) return Promise.resolve(disabled("managedServicesReconcile"))
    if (running === undefined) {
      running = reconcileOnce(startup).finally(() => {
        running = undefined
      })
      void running.then((result) => {
        last = result
      })
      return running
    }
    // One follow-up pass covers every request that arrived mid-run.
    pendingStartup ||= startup
    if (pending === undefined) {
      pending = running.then(() => {
        pending = undefined
        const nextStartup = pendingStartup
        pendingStartup = false
        return reconcile(nextStartup)
      })
    }
    return pending
  }

  async function select(
    op: string,
    actor: Actor,
    target: ManagedServiceTarget,
    many: boolean,
  ): PromiseResult<ManagedServiceEntry[]> {
    if (!config.enabled) return disabled(op)
    const authorizationR = managedServiceAuthorize(actor, config.allowedUsers)
    if (!authorizationR.success) return authorizationR
    const projectsR = await options.projectsRead()
    if (!projectsR.success) return projectsR
    return managedServiceSelect(managedServiceEntriesList(projectsR.data), target.project, target.service, many)
  }

  async function legacyEntryResolve(entry: ManagedServiceEntry): PromiseResult<ManagedServiceEntry> {
    try {
      for (const unit of [entry.unit, entry.unit.replace(/\.service$/, ".timer")]) {
        const content = await options.filesystem.readPrefix(
          join(config.unitDirectory, `proj-${unit}`),
          Buffer.byteLength(managedServiceUnitMarker) + 1,
        )
        if (content === managedServiceUnitMarker || content === `${managedServiceUnitMarker}\n`)
          return createResult({ ...entry, unit: `proj-${entry.unit}` })
      }
      return createResult(entry)
    } catch {
      return createResultErrorCode(
        "managedServicesLegacyResolve",
        "Could not check legacy unit state.",
        "services.unavailable",
      )
    }
  }

  function aotPrepare(entry: ManagedServiceEntry, force: boolean): PromiseResult<ManagedServiceAotPrepared> {
    return managedServiceAotPrepare({
      entry,
      projectsRoot: config.projectsRoot,
      projectFilesystem: options.projectFilesystem,
      aotFilesystem,
      runner,
      ...(aotRunAs === undefined ? {} : { runAs: aotRunAs }),
      force,
    })
  }

  async function act(
    actor: Actor,
    action: ManagedServiceAction,
    target: ManagedServiceTarget,
  ): PromiseResult<ManagedServiceStatus> {
    const op = "managedServicesAct"
    const selectedR = await select(op, actor, target, false)
    if (!selectedR.success) return selectedR
    const resolved = await legacyEntryResolve(selectedR.data[0]!)
    if (!resolved.success) return resolved
    const entry = resolved.data
    const pendingRename = entry.unit !== selectedR.data[0]!.unit
    if (pendingRename && (action === "start" || action === "restart" || action === "enable"))
      return createResultErrorCode(op, `${entry.unit}: pending rename`, "services.unavailable")
    // AOT previews compile before anything touches the unit: reconcile can itself
    // restart it, and a failed compile must leave the running process untouched.
    // Always forced: start|restart is the deploy path, and a stamp/mtime check would
    // miss changes in other dist chunks.
    if (action === "start" || action === "restart") {
      const aotR = await aotPrepare(entry, true)
      if (!aotR.success) return createResultErrorCode(op, aotR.errorMessage, "services.unavailable")
    }
    // The unit file must exist before systemd can act on it.
    const reconcileR = await reconcile()
    if (!reconcileR.success) return reconcileR
    const { written, unchanged, failures } = reconcileR.data
    if (!pendingRename && !written.includes(entry.unit) && !unchanged.includes(entry.unit)) {
      const failure = failures.find((line) => line.startsWith(`${entry.unit}:`)) ?? `${entry.unit}: unit not rendered`
      return createResultErrorCode(op, failure, "services.unavailable")
    }
    if (!pendingRename && (action === "start" || action === "restart" || action === "enable")) {
      const failure = failures.find((line) => line.startsWith(`${entry.unit}:`) || line.startsWith("daemon-reload:"))
      if (failure !== undefined) return createResultErrorCode(op, failure, "services.unavailable")
    }
    const systemAction = entry.managed.schedule !== undefined && action === "restart" ? "start" : action
    const systemUnit =
      entry.managed.schedule !== undefined && (action === "enable" || action === "disable")
        ? entry.unit.replace(/\.service$/, ".timer")
        : entry.unit
    const actionR = await managedServiceSystemctl(runner, [systemAction, systemUnit])
    const auditR = await managedServiceAuditAppend(options.filesystem, config.auditLogPath, {
      at: new Date(clock()).toISOString(),
      actor: actor.username,
      action,
      owner: entry.owner,
      project: entry.project,
      service: entry.serviceId,
      unit: entry.unit,
      success: actionR.success,
      ...(actionR.success ? {} : { error: actionR.errorMessage }),
    })
    // Fail closed: an action that cannot be audited is reported as failed
    // even though systemd already ran it.
    if (!auditR.success) return auditR
    if (!actionR.success) return actionR
    const statusR = await managedServiceStatusRead(runner, [entry])
    if (!statusR.success) return statusR
    return createResult(statusR.data[0]!)
  }

  return {
    enabled: config.enabled,
    reconcile,
    async status(actor, target) {
      const selectedR = await select("managedServicesStatus", actor, target, true)
      if (!selectedR.success) return selectedR
      const entries: ManagedServiceEntry[] = []
      for (const entry of selectedR.data) {
        const resolved = await legacyEntryResolve(entry)
        if (!resolved.success) return resolved
        entries.push(resolved.data)
      }
      return managedServiceStatusRead(runner, entries)
    },
    act,
    async logs(actor, target, lines, follow) {
      const selectedR = await select("managedServicesLogs", actor, target, false)
      if (!selectedR.success) return selectedR
      const resolved = await legacyEntryResolve(selectedR.data[0]!)
      if (!resolved.success) return resolved
      const spawned = options.logStreamer(managedServiceLogsArgs(resolved.data.unit, lines, follow))
      return createResult({ stream: spawned.stdout, cancel: spawned.cancel })
    },
    async aotRebuild(actor, input) {
      const op = "managedServicesAotRebuild"
      if (!config.enabled) return disabled(op)
      const authorizationR = managedServiceAuthorize(actor, config.allowedUsers)
      if (!authorizationR.success) return authorizationR
      const projectsR = await options.projectsRead()
      if (!projectsR.success) return projectsR
      const listed = managedServiceEntriesList(projectsR.data)
      const selectedR =
        input.project === undefined
          ? createResult(listed.entries)
          : managedServiceSelect(listed, input.project, undefined, true)
      if (!selectedR.success) return selectedR
      const results: ManagedServiceAotRebuildResult[] = []
      for (const entry of selectedR.data.filter(
        (e) => managedServiceAotCandidate(e) || managedServiceAotDeclarable(e),
      )) {
        const line = { project: entry.project, service: entry.serviceId }
        const preparedR = await aotPrepare(entry, input.force)
        if (!preparedR.success) {
          results.push({ ...line, status: "failed", detail: preparedR.errorMessage })
          continue
        }
        const prepared = preparedR.data
        if (!prepared.aot) continue
        if (prepared.status === "skipped") {
          results.push({ ...line, status: "skipped", detail: `up to date (${prepared.output})` })
          continue
        }
        const restartR = await act(actor, "restart", { project: entry.project, service: entry.serviceId })
        results.push(
          restartR.success
            ? { ...line, status: "ok", detail: `compiled ${prepared.output} and restarted` }
            : {
                ...line,
                status: "failed",
                detail: `compiled ${prepared.output}; restart failed: ${restartR.errorMessage}`,
              },
        )
      }
      return createResult(results)
    },
    lastReconcile: () => last,
  }
}
