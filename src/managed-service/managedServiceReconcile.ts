import { join } from "node:path"
import { createResult, createResultError, type PromiseResult, type Result } from "#result"
import type { DevProcessRunner } from "../dev/DevProcessRunner.js"
import type { DevProjectFilesystem } from "../dev/DevProjectFilesystem.js"
import type { Project } from "../project/Project.js"
import type { ManagedServiceConfig } from "./ManagedServiceConfig.js"
import type { ManagedServiceContainerSpec } from "./ManagedServiceContainerSpec.js"
import type { ManagedServiceFilesystem } from "./ManagedServiceFilesystem.js"
import { managedServiceCommandResolve } from "./managedServiceCommandResolve.js"
import { managedServiceEntriesList } from "./managedServiceEntriesList.js"
import { managedServicePasswdPath } from "./managedServicePasswdPath.js"
import { managedServicePasswdUserIdParse } from "./managedServicePasswdUserIdParse.js"
import { managedServiceSystemctl } from "./managedServiceSystemctl.js"
import { managedServiceTimerRender } from "./managedServiceTimerRender.js"
import { managedServiceUnitMarker } from "./managedServiceUnitMarker.js"
import { managedServiceUnitRender } from "./managedServiceUnitRender.js"

const managedUnitFilePattern = /^[^.].*\.(?:service|timer)$/

export type ManagedServiceReconcileSummary = {
  written: string[]
  removed: string[]
  started: string[]
  unchanged: string[]
  /** `<unit or owner/project/service>: <reason>`; reconcile continues past each. */
  failures: string[]
}

export type ManagedServiceReconcileOptions = {
  config: ManagedServiceConfig
  projects: readonly Project[]
  runner: DevProcessRunner
  filesystem: ManagedServiceFilesystem
  projectFilesystem: DevProjectFilesystem
  /** Daemon start: also enable+start unchanged autostart units. */
  startup?: boolean
}

function failureMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Converge marker-owned service and timer units to the registry rows. Disabled
 * config is a strict no-op (no reads, writes, or systemctl calls). Changed
 * units are written atomically, one daemon-reload covers all writes and
 * removals, changed autostart units are enabled and restarted, unchanged
 * autostart units are started at daemon startup, changed non-autostart units are
 * disabled (never stopped), and marker-bearing units whose row or definition vanished
 * are stopped, disabled, deleted, and reset-failed. Files without the marker are never
 * touched. A row that fails to resolve keeps its existing unit untouched.
 */
export async function managedServiceReconcile(
  options: ManagedServiceReconcileOptions,
): PromiseResult<ManagedServiceReconcileSummary> {
  const summary: ManagedServiceReconcileSummary = { written: [], removed: [], started: [], unchanged: [], failures: [] }
  const { config, runner, filesystem } = options
  if (!config.enabled) return createResult(summary)

  const listed = managedServiceEntriesList(options.projects)
  for (const unit of listed.conflicts) summary.failures.push(`${unit}: claimed by more than one registry service`)
  for (const label of listed.invalid)
    summary.failures.push(`${label}: managed service needs registry ownership and a unit-safe name`)

  let existingNames: string[]
  try {
    existingNames = (await filesystem.list(config.unitDirectory)).filter((name) => managedUnitFilePattern.test(name))
  } catch (error) {
    summary.failures.push(`${config.unitDirectory}: ${failureMessage(error)}`)
    return createResult(summary)
  }

  // Units that should exist (or must be kept because their row failed to
  // resolve or collides): removal never touches these.
  const keep = new Set<string>(listed.conflicts.flatMap((unit) => [unit, unit.replace(/\.service$/, ".timer")]))
  const changed = new Set<string>()
  const stopSettingsOnly = new Set<string>()
  const migrating = new Set<string>()
  // Container units need the service user's uid (/run/user/<uid>); resolved
  // once, only when some row asks for a container.
  let userIdR: Result<number> | undefined
  async function userIdResolve(): Promise<Result<number>> {
    try {
      const passwd = await filesystem.read(managedServicePasswdPath)
      return managedServicePasswdUserIdParse(passwd ?? "", config.user)
    } catch (error) {
      return createResultError("managedServiceReconcile", `${managedServicePasswdPath}: ${failureMessage(error)}`)
    }
  }
  for (const entry of listed.entries) {
    keep.add(entry.unit)
    const timerUnit = entry.unit.replace(/\.service$/, ".timer")
    // Retain the timer on resolution failures; only release it once the service is ready.
    keep.add(timerUnit)
    const legacy = `proj-${entry.unit}`
    const legacyTimer = `proj-${timerUnit}`
    keep.add(legacy)
    keep.add(legacyTimer)
    let legacyMarked = false
    let legacyTimerMarked = false
    try {
      const content = await filesystem.readPrefix(
        join(config.unitDirectory, legacy),
        Buffer.byteLength(managedServiceUnitMarker) + 1,
      )
      legacyMarked = content === managedServiceUnitMarker || content === `${managedServiceUnitMarker}\n`
      const timerContent = await filesystem.readPrefix(
        join(config.unitDirectory, legacyTimer),
        Buffer.byteLength(managedServiceUnitMarker) + 1,
      )
      legacyTimerMarked = timerContent === managedServiceUnitMarker || timerContent === `${managedServiceUnitMarker}\n`
    } catch (error) {
      summary.failures.push(`${entry.unit}: ${failureMessage(error)}`)
      continue
    }
    if (legacyMarked || legacyTimerMarked) {
      migrating.add(entry.unit)
      summary.failures.push(`${entry.unit}: pending rename; legacy unit is still installed`)
    }
    const path = join(config.unitDirectory, entry.unit)
    const commandR = await managedServiceCommandResolve({
      entry,
      projectsRoot: config.projectsRoot,
      filesystem: options.projectFilesystem,
    })
    if (!commandR.success) {
      summary.failures.push(`${entry.unit}: ${commandR.errorMessage}`)
      continue
    }
    let container: ManagedServiceContainerSpec | undefined
    if (entry.managed.container !== undefined) {
      userIdR ??= await userIdResolve()
      if (!userIdR.success) {
        summary.failures.push(`${entry.unit}: ${userIdR.errorMessage}`)
        continue
      }
      const runtimeDirectory = `/run/user/${userIdR.data}`
      container = {
        engine: entry.managed.container,
        name: entry.unit.replace(/\.service$/, ""),
        userId: userIdR.data,
        runtimeDirectory,
        storageRoot: join(config.homeDirectory, ".local/share/containers/storage"),
      }
    }
    const renderR = managedServiceUnitRender({
      owner: entry.owner,
      project: entry.project,
      service: entry.serviceId,
      user: config.user,
      group: config.group,
      homeDirectory: config.homeDirectory,
      projectsRoot: config.projectsRoot,
      workingDirectory: commandR.data.workingDirectory,
      slice: config.slice,
      pathValue: config.pathValue,
      ...(entry.port === undefined ? {} : { port: entry.port }),
      domains: entry.domains,
      ...(commandR.data.envFile === undefined ? {} : { envFile: commandR.data.envFile }),
      command: commandR.data.command,
      args: commandR.data.args,
      ...(container === undefined ? {} : { container }),
      ...(entry.managed.schedule === undefined ? {} : { schedule: entry.managed.schedule }),
      ...(entry.managed.killMode === undefined ? {} : { killMode: entry.managed.killMode }),
      ...(entry.managed.timeoutStopSec === undefined ? {} : { timeoutStopSec: entry.managed.timeoutStopSec }),
    })
    if (!renderR.success) {
      summary.failures.push(`${entry.unit}: ${renderR.errorMessage}`)
      continue
    }
    try {
      const current = await filesystem.read(path)
      if (current !== undefined && current.split("\n", 1)[0] !== managedServiceUnitMarker) {
        summary.failures.push(`${entry.unit}: an unmanaged unit with this name exists`)
        continue
      }
      const timerPath = join(config.unitDirectory, timerUnit)
      const timerCurrent = await filesystem.read(timerPath)
      let timerContent: string | undefined
      if (entry.managed.schedule !== undefined) {
        const timerR = managedServiceTimerRender(entry.unit, entry.managed.schedule, entry.managed.autostart)
        if (!timerR.success) {
          summary.failures.push(`${entry.unit}: ${timerR.errorMessage}`)
          continue
        }
        if (timerCurrent !== undefined && timerCurrent.split("\n", 1)[0] !== managedServiceUnitMarker) {
          summary.failures.push(`${entry.unit}: an unmanaged timer with this name exists`)
          continue
        }
        if (!migrating.has(entry.unit) && current !== undefined && !current.includes("Type=oneshot\n")) {
          const stopR = await managedServiceSystemctl(runner, ["disable", "--now", entry.unit], true)
          if (!stopR.success) {
            summary.failures.push(`${entry.unit}: ${stopR.errorMessage}`)
            continue
          }
        }
        timerContent = timerR.data
      }
      if (current === renderR.data) {
        await filesystem.normalizeUnitMode(path)
        summary.unchanged.push(entry.unit)
      } else {
        // These systemd stop properties take effect after daemon-reload; avoid
        // disrupting a running service solely to apply them.
        const withoutStopSettings = (value: string) =>
          value.replace(/^(?:KillSignal|KillMode|TimeoutStopSec)=.*\n/gm, "")
        if (current !== undefined && withoutStopSettings(current) === withoutStopSettings(renderR.data)) {
          stopSettingsOnly.add(entry.unit)
        }
        await filesystem.writeAtomic(path, renderR.data)
        summary.written.push(entry.unit)
        changed.add(entry.unit)
      }
      if (timerContent === undefined) {
        if (!migrating.has(entry.unit)) keep.delete(timerUnit)
      } else if (timerCurrent !== timerContent) {
        await filesystem.writeAtomic(timerPath, timerContent)
        summary.written.push(timerUnit)
        changed.add(timerUnit)
      } else {
        await filesystem.normalizeUnitMode(timerPath)
      }
    } catch (error) {
      summary.failures.push(`${entry.unit}: ${failureMessage(error)}`)
    }
  }

  // Preserve old definitions if a replacement could not be prepared, including
  // name conflicts and unmanaged destination files.
  for (const entry of [...listed.entries, ...listed.conflictEntries]) {
    if (summary.written.includes(entry.unit) || summary.unchanged.includes(entry.unit)) continue
    keep.add(`proj-${entry.unit}`)
    keep.add(`proj-${entry.unit.replace(/\.service$/, ".timer")}`)
  }
  const stale: string[] = []
  for (const name of existingNames) {
    if (keep.has(name)) continue
    try {
      const content = await filesystem.readPrefix(
        join(config.unitDirectory, name),
        Buffer.byteLength(managedServiceUnitMarker) + 1,
      )
      if (content === managedServiceUnitMarker || content === `${managedServiceUnitMarker}\n`) stale.push(name)
    } catch (error) {
      summary.failures.push(`${name}: ${failureMessage(error)}`)
    }
  }
  for (const unit of stale) {
    // Stop+disable before deletion so no enablement symlink dangles.
    const disableR = await managedServiceSystemctl(runner, ["disable", "--now", unit])
    if (!disableR.success) {
      summary.failures.push(`${unit}: ${disableR.errorMessage}`)
      continue
    }
    try {
      await filesystem.remove(join(config.unitDirectory, unit))
      summary.removed.push(unit)
    } catch (error) {
      summary.failures.push(`${unit}: ${failureMessage(error)}`)
    }
  }

  if (summary.written.length > 0 || summary.removed.length > 0) {
    const reloadR = await managedServiceSystemctl(runner, ["daemon-reload"])
    if (!reloadR.success) {
      summary.failures.push(`daemon-reload: ${reloadR.errorMessage}`)
      return createResult(summary)
    }
  }

  for (const unit of summary.removed) {
    // The stop above exits 143 on SIGTERM; clear the failed state so no
    // not-found ghost remains after the file is gone. Never-loaded units
    // fail here and are ignored.
    const resetR = await managedServiceSystemctl(runner, ["reset-failed", unit], true)
    if (!resetR.success) summary.failures.push(`${unit}: ${resetR.errorMessage}`)
  }

  for (const entry of listed.entries) {
    if (migrating.has(entry.unit)) continue
    const timerUnit = entry.unit.replace(/\.service$/, ".timer")
    if (entry.managed.schedule !== undefined) {
      if (!summary.written.includes(entry.unit) && !summary.unchanged.includes(entry.unit)) continue
      const timerChanged = changed.has(timerUnit)
      if (!timerChanged && !(options.startup === true && summary.unchanged.includes(entry.unit))) continue
      if (!entry.managed.autostart) {
        if (timerChanged) {
          const disabledR = await managedServiceSystemctl(runner, ["disable", "--now", timerUnit], true)
          if (!disabledR.success) summary.failures.push(`${timerUnit}: ${disabledR.errorMessage}`)
        }
        continue
      }
      const enabledR = await managedServiceSystemctl(runner, ["enable", "--now", timerUnit])
      if (!enabledR.success) summary.failures.push(`${timerUnit}: ${enabledR.errorMessage}`)
      else {
        // Restart an already-active changed timer to apply the new calendar.
        if (timerChanged && existingNames.includes(timerUnit)) {
          const restartR = await managedServiceSystemctl(runner, ["restart", timerUnit])
          if (!restartR.success) summary.failures.push(`${timerUnit}: ${restartR.errorMessage}`)
        }
        summary.started.push(timerUnit)
      }
      continue
    }
    const written = changed.has(entry.unit)
    if (stopSettingsOnly.has(entry.unit) && options.startup !== true) continue
    // Preserve unchanged runtime state except at daemon startup.
    if (!written && !(options.startup === true && summary.unchanged.includes(entry.unit))) continue
    if (!entry.managed.autostart) {
      // Not wanted at boot: drop the enablement of a changed definition but
      // never stop a unit an operator started by hand (`svc start`).
      if (!written) continue
      const disableR = await managedServiceSystemctl(runner, ["disable", entry.unit])
      if (!disableR.success) summary.failures.push(`${entry.unit}: ${disableR.errorMessage}`)
      continue
    }
    const enableR = await managedServiceSystemctl(runner, ["enable", entry.unit])
    if (!enableR.success) {
      summary.failures.push(`${entry.unit}: ${enableR.errorMessage}`)
      continue
    }
    // Changed definitions restart; unchanged definitions only start at startup.
    const startR = await managedServiceSystemctl(runner, [
      written && !stopSettingsOnly.has(entry.unit) ? "restart" : "start",
      entry.unit,
    ])
    if (!startR.success) summary.failures.push(`${entry.unit}: ${startR.errorMessage}`)
    else summary.started.push(entry.unit)
  }
  return createResult(summary)
}
