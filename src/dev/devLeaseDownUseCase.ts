import { createResult, createResultError, createResultErrorCode, type PromiseResult } from "#result"
import type { DevLeaseTracking } from "./DevLeaseTracking.js"
import type { DevProcessRunner } from "./DevProcessRunner.js"
import { devLeaseCleanup } from "./devLeaseCleanup.js"

export type DevLeaseDownResult = {
  project: string
  owner: string
  stopped: true
}

export function devLeaseDownUseCase(options: {
  user: string
  name: string
  serviceId?: string
  tracking: DevLeaseTracking
  runner: DevProcessRunner
}): PromiseResult<DevLeaseDownResult> {
  const op = "devLeaseDown"
  if (typeof options !== "object" || options === null) {
    return Promise.resolve(createResultError(op, "dev down options are required"))
  }
  return downInternal(options, op)
}

async function downInternal(
  options: {
    user: string
    name: string
    serviceId?: string
    tracking: DevLeaseTracking
    runner: DevProcessRunner
  },
  op: string,
): PromiseResult<DevLeaseDownResult> {
  if (options.tracking === undefined || options.runner === undefined) {
    return createResultError(op, "dev down dependencies are unavailable")
  }
  if (typeof options.user !== "string" || typeof options.name !== "string") {
    return createResultError(op, "dev down options are invalid")
  }
  const stateR = await options.tracking.read()
  if (!stateR.success) return stateR
  // One lease per project: without a service ID, the project's lease is
  // stopped whichever service started it.
  const existing = stateR.data.leases.find(
    (lease) =>
      lease.projectKey.owner === options.user &&
      lease.projectKey.name === options.name &&
      (options.serviceId === undefined || lease.serviceId === options.serviceId),
  )
  if (existing === undefined) {
    return createResultErrorCode(op, `dev server ${options.user}/${options.name} is not running`, "projects.not-found")
  }
  // Best-effort cleanup (stop + reset-failed): `dev down` in automation
  // finally-blocks must not leave the unit behind because it is stuck. A
  // surviving process keeps its loopback port bound, so the next `up` fails
  // loudly at health wait instead of silently shadowing it. Localhost-only:
  // no Caddy route exists, so no regenerate is needed.
  await devLeaseCleanup({ runner: options.runner, unit: existing.unit })
  const writeR = await options.tracking.write({
    version: 1,
    leases: stateR.data.leases.filter((lease) => lease !== existing),
  })
  if (!writeR.success) return writeR
  return createResult({ project: options.name, owner: options.user, stopped: true })
}
