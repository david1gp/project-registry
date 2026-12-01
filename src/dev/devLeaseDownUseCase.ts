import { lstat, realpath } from "node:fs/promises"
import { dirname, join } from "node:path"
import { createResult, createResultError, createResultErrorCode, type PromiseResult } from "#result"
import type { DevLeaseTracking } from "./DevLeaseTracking.js"
import type { DevRoot } from "./DevRoot.js"
import type { DevProjectFilesystem } from "./DevProjectFilesystem.js"
import { devLeaseDirectoriesResolve } from "./devLeaseDirectoriesResolve.js"
import type { DevProcessRunner } from "./DevProcessRunner.js"
import { devLeaseCleanup } from "./devLeaseCleanup.js"
import { devLeaseExclusive } from "./devLeaseExclusive.js"
import { devCheckoutRootResolve } from "./devCheckoutRootResolve.js"

export type DevLeaseDownResult = {
  project: string
  owner: string
  stopped: true
  directory: string
  instance: string
}

export function devLeaseDownUseCase(options: {
  user: string
  name: string
  serviceId?: string
  directory?: string
  directoryExplicit?: boolean
  uid?: number
  all?: boolean
  roots?: readonly DevRoot[]
  filesystem?: DevProjectFilesystem
  tracking: DevLeaseTracking
  runner: DevProcessRunner
}): PromiseResult<DevLeaseDownResult> {
  const op = "devLeaseDown"
  if (typeof options !== "object" || options === null) {
    return Promise.resolve(createResultError(op, "dev down options are required"))
  }
  return devLeaseExclusive(() => downInternal(options, op))
}

async function downInternal(
  options: {
    user: string
    name: string
    serviceId?: string
    directory?: string
    directoryExplicit?: boolean
    uid?: number
    all?: boolean
    roots?: readonly DevRoot[]
    filesystem?: DevProjectFilesystem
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
  if (options.directoryExplicit) {
    if (options.uid === undefined || options.directory === undefined)
      return createResultError(op, "dev directory validation is unavailable")
    const checkoutR = await devCheckoutRootResolve({
      roots: options.roots ?? [],
      user: options.user,
      project: options.name,
      uid: options.uid,
      directory: options.directory,
      directoryExplicit: true,
      ...(options.filesystem === undefined ? {} : { filesystem: options.filesystem }),
    })
    if (!checkoutR.success) return checkoutR
  }
  const stateR = await options.tracking.read()
  if (!stateR.success) return stateR
  const leases = await devLeaseDirectoriesResolve(stateR.data.leases, options.roots ?? [], options.filesystem)
  const candidates = leases.filter(
    (lease) =>
      lease.projectKey.owner === options.user &&
      lease.projectKey.name === options.name &&
      (options.serviceId === undefined || lease.serviceId === options.serviceId),
  )
  if (candidates.length === 0) {
    return createResultErrorCode(op, `dev server ${options.user}/${options.name} is not running`, "projects.not-found")
  }
  // Never run git on a caller-controlled checkout as the daemon: repository
  // configuration can execute programs. Walk towards the root instead, and
  // stop at nested repositories rather than selecting their parent's lease.
  let matching: (typeof candidates)[number] | undefined
  if (!options.all && options.directory !== undefined) {
    try {
      let directory = await realpath(options.directory)
      for (;;) {
        matching = candidates.find((lease) => lease.directory === directory)
        if (matching !== undefined) break
        const gitEntry = await lstat(join(directory, ".git")).then(
          () => true,
          () => false,
        )
        if (gitEntry) break
        const parent = dirname(directory)
        if (parent === directory) break
        directory = parent
      }
    } catch {
      /* An unrelated directory falls back to the single-lease rule. */
    }
  }
  if (!options.all && matching === undefined && candidates.length > 1) {
    return createResultErrorCode(
      op,
      `multiple dev leases for ${options.user}/${options.name}: ${candidates.map((lease) => lease.directory ?? "main").join(", ")}; specify a directory or use --all`,
      "projects.conflict",
    )
  }
  const selected = options.all ? candidates : [matching ?? candidates[0]!]
  const starting = selected.find((lease) => lease.state === "starting")
  if (starting !== undefined)
    return createResultErrorCode(
      op,
      `dev unit ${starting.unit} is starting; retry dev down shortly`,
      "projects.conflict",
    )
  // Best-effort cleanup (stop + reset-failed): `dev down` in automation
  // finally-blocks must not leave the unit behind because it is stuck. A
  // surviving process keeps its loopback port bound, so the next `up` fails
  // loudly at health wait instead of silently shadowing it. Localhost-only:
  // no Caddy route exists, so no regenerate is needed.
  for (const lease of selected) await devLeaseCleanup({ runner: options.runner, unit: lease.unit })
  const writeR = await options.tracking.write({
    version: 1,
    leases: leases.filter((lease) => !selected.includes(lease)),
  })
  if (!writeR.success) return writeR
  return createResult({
    project: options.name,
    owner: options.user,
    stopped: true,
    directory: selected[0]?.directory ?? "unknown",
    instance: selected[0]?.instance ?? "main",
  })
}
