import { join } from "node:path"
import { createResult, createResultError, type PromiseResult } from "#result"
import type { DevProcessRunner } from "../dev/DevProcessRunner.js"
import type { ManagedServiceFilesystem } from "./ManagedServiceFilesystem.js"
import { managedServiceSystemctl } from "./managedServiceSystemctl.js"

/** Transfer one legacy unit's state, retaining its files until cutover succeeds. */
export async function managedServiceRename(options: {
  unit: string
  timer: boolean
  directory: string
  runner: DevProcessRunner
  filesystem: ManagedServiceFilesystem
}): PromiseResult<void> {
  const op = "managedServiceRename"
  const { unit, timer, directory, runner, filesystem } = options
  const oldService = `proj-${unit}`
  const newControl = timer ? unit.replace(/\.service$/, ".timer") : unit
  const oldControl = `proj-${newControl}`
  const newFiles = timer ? [unit, newControl] : [unit]
  async function cleanup(): Promise<string[]> {
    const errors: string[] = []
    for (const name of newFiles) {
      try { await filesystem.remove(join(directory, name)) } catch (error) { errors.push(`${name}: ${String(error)}`) }
    }
    return errors
  }
  async function fail(message: string, restore: boolean): PromiseResult<void> {
    const errors: string[] = []
    if (restore) {
      const stopped = await managedServiceSystemctl(runner, ["stop", newControl])
      if (!stopped.success) errors.push(stopped.errorMessage)
      // Do not risk starting two copies if the new one could not be stopped.
      if (stopped.success) {
        const restarted = await managedServiceSystemctl(runner, ["start", oldControl])
        if (!restarted.success) errors.push(restarted.errorMessage)
      }
    }
    const disabled = await managedServiceSystemctl(runner, ["disable", newControl], true)
    if (!disabled.success) errors.push(disabled.errorMessage)
    errors.push(...await cleanup())
    return createResultError(op, [message, ...errors].join("; "))
  }
  const enabled = await managedServiceSystemctl(runner, ["is-enabled", oldControl], true)
  const active = await managedServiceSystemctl(runner, ["is-active", oldControl], true)
  if (!enabled.success || !active.success) return fail("could not read legacy unit state", false)
  const enabledState = enabled.data.stdout.trim()
  const activeState = active.data.stdout.trim()
  if (!["enabled", "enabled-runtime", "disabled", "static", "indirect", "generated", "transient"].includes(enabledState) ||
      !["active", "inactive", "failed"].includes(activeState)) return fail(`unexpected legacy state: ${enabledState}/${activeState}`, false)
  const wasEnabled = enabledState === "enabled" || enabledState === "enabled-runtime"
  const wasActive = activeState === "active"
  const reload = await managedServiceSystemctl(runner, ["daemon-reload"])
  if (!reload.success) return fail(reload.errorMessage, false)
  const stopped = await managedServiceSystemctl(runner, ["stop", oldControl])
  if (!stopped.success) return fail(stopped.errorMessage, false)
  const verified = await managedServiceSystemctl(runner, ["is-active", oldControl], true)
  if (!verified.success || !["inactive", "failed"].includes(verified.data.stdout.trim())) {
    return fail("legacy unit did not stop", wasActive)
  }
  if (timer) {
    const workerStopped = await managedServiceSystemctl(runner, ["stop", oldService])
    if (!workerStopped.success) return fail(workerStopped.errorMessage, wasActive)
    const workerState = await managedServiceSystemctl(runner, ["is-active", oldService], true)
    if (!workerState.success || !["inactive", "failed"].includes(workerState.data.stdout.trim()))
      return fail("legacy timer service did not stop", wasActive)
    try {
      if (!filesystem.copyStamp) return fail("timer stamp copying is unavailable", wasActive)
      await filesystem.copyStamp(`/var/lib/systemd/timers/stamp-${oldControl}`, `/var/lib/systemd/timers/stamp-${newControl}`)
    } catch (error) { return fail(`timer stamp copy failed: ${String(error)}`, wasActive) }
  }
  const enablement = await managedServiceSystemctl(runner, [wasEnabled ? "enable" : "disable", newControl])
  if (!enablement.success) return fail(enablement.errorMessage, wasActive)
  if (wasActive) {
    const result = await managedServiceSystemctl(runner, ["start", newControl])
    if (!result.success) return fail(result.errorMessage, true)
  }
  const disabled = await managedServiceSystemctl(runner, ["disable", oldControl])
  if (!disabled.success) return fail(disabled.errorMessage, wasActive)
  for (const name of timer ? [oldControl, oldService] : [oldService]) {
    try { await filesystem.remove(join(directory, name)) } catch (error) {
      return createResultError(op, `${name}: ${String(error)}`)
    }
    await managedServiceSystemctl(runner, ["reset-failed", name], true)
  }
  return createResult(undefined)
}
