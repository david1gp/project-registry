import { createResult, createResultError, type PromiseResult } from "#result"
import type { DevLeaseTracking } from "./DevLeaseTracking.js"
import type { DevProcessRunner } from "./DevProcessRunner.js"
import { devLeaseCleanup } from "./devLeaseCleanup.js"
import { devLeaseExclusive } from "./devLeaseExclusive.js"
import { devLeaseStartingGraceMs } from "./devLeaseStartingGraceMs.js"
import { devLeaseStartsInFlight } from "./devLeaseStartsInFlight.js"
import { devLeaseDefaultHealthTimeoutMs } from "./devLeaseUpUseCase.js"
import { devUnitAlive } from "./devUnitAlive.js"
import { devUnitList } from "./devUnitList.js"
import { devUnitNameMatch } from "./devUnitNameMatch.js"

export type DevLeaseReconcileResult = {
  changed: boolean
  removed: number
  activated: number
  swept: number
}

/**
 * Single reaper + startup-reconcile tick. Localhost-only: leases have no
 * hostname, no Caddy route, and no access log, so there is no activity
 * signal and no Caddy regenerate. For every tracked lease in order: a
 * `starting` reservation is preserved while in flight and until its health
 * deadline plus a grace period; stale reservations are stopped and removed. A `stopping` leftover or a dead
 * unit is stopped (best-effort) and dropped; an alive lease at or past its
 * hard expiry is stopped and dropped when expiry is enabled (the default).
 * Active, alive, unexpired leases are kept untouched.
 *
 * Expiry is hard: idempotent `up` re-runs never move `createdAt`, so
 * `lastSeenAt` never affects expiry. Persists only when something changed
 * (expiry or activation). The steady state stays write-free (this also
 * keeps concurrent `up` read-modify-write interleaves narrow).
 *
 * Every tick also sweeps orphaned dev units: loaded registry-shaped
 * (`dev-<user>-<project>[--<service>].service`) units with no tracked lease
 * are stopped and reset best-effort (reported as `swept`, no tracking
 * write). Cleanup is `stop` + `reset-failed` only — the registry starts
 * transient units (`systemd-run --collect`), so there are no unit files or
 * drop-ins to remove and no `daemon-reload` to run; unit output goes to the
 * journal, so there are no lease log files either (the journal is never
 * vacuumed).
 */
export function devLeaseReconcile(options: {
  tracking: DevLeaseTracking
  runner: DevProcessRunner
  clock?: () => number
  expiryEnabled?: boolean
}): PromiseResult<DevLeaseReconcileResult> {
  const op = "devLeaseReconcile"
  if (typeof options !== "object" || options === null) {
    return Promise.resolve(createResultError(op, "dev reconcile options are required"))
  }
  return devLeaseExclusive(() => reconcileInternal(options, op))
}

async function reconcileInternal(
  options: {
    tracking: DevLeaseTracking
    runner: DevProcessRunner
    clock?: () => number
    expiryEnabled?: boolean
  },
  op: string,
): PromiseResult<DevLeaseReconcileResult> {
  if (options.tracking === undefined || options.runner === undefined) {
    return createResultError(op, "dev reconcile dependencies are unavailable")
  }
  const clock = options.clock ?? Date.now
  const stateR = await options.tracking.read()
  if (!stateR.success) return stateR
  const now = clock()
  const leases = stateR.data.leases
  const trackedUnits = new Set(leases.map((lease) => lease.unit))
  const kept: typeof leases = []
  let removed = 0
  let activated = 0
  for (const lease of leases) {
    if (lease.state === "starting") {
      if (
        devLeaseStartsInFlight.has(lease.unit) ||
        now < (lease.startingDeadline ?? lease.createdAt + devLeaseDefaultHealthTimeoutMs) + devLeaseStartingGraceMs
      ) {
        kept.push(lease)
      } else {
        await devLeaseCleanup({ runner: options.runner, unit: lease.unit })
        const alive = await devUnitAlive({ runner: options.runner, unit: lease.unit })
        if (!alive.success || alive.data) kept.push(lease)
        else removed += 1
      }
      continue
    }
    if (lease.state === "stopping") {
      await devLeaseCleanup({ runner: options.runner, unit: lease.unit })
      removed += 1
      continue
    }
    const aliveR = await devUnitAlive({ runner: options.runner, unit: lease.unit })
    if (!aliveR.success) return aliveR
    if (!aliveR.data) {
      await devLeaseCleanup({ runner: options.runner, unit: lease.unit })
      removed += 1
      continue
    }
    if (options.expiryEnabled !== false && now >= lease.createdAt + lease.ttlMs) {
      await devLeaseCleanup({ runner: options.runner, unit: lease.unit })
      removed += 1
      continue
    }
    if (lease.state !== "active") {
      kept.push({ ...lease, state: "active", lastSeenAt: now })
      activated += 1
      continue
    }
    kept.push(lease)
  }
  // Leftover sweep: stop untracked registry-shaped units (crashed `up`
  // leftovers, record-write failures) so the 60s tick retries them. The
  // sweep is best-effort and touches no tracking state: an unreadable unit
  // list simply sweeps nothing this tick.
  let swept = 0
  const listR = await devUnitList({ runner: options.runner })
  if (listR.success) {
    for (const unit of listR.data.units) {
      if (trackedUnits.has(unit) || devLeaseStartsInFlight.has(unit)) continue
      const matchR = devUnitNameMatch(unit)
      if (!matchR.success || !matchR.data) continue
      // Names can overlap managed units. Only our transient units with the
      // description set by devUnitStart are safe to sweep.
      try {
        const metadata = await options.runner(
          "systemctl",
          ["show", unit, "--property=Transient", "--property=Description"],
          "",
        )
        if (!metadata.success || metadata.data.exitCode !== 0) continue
        const properties = metadata.data.stdout.split("\n")
        if (
          !properties.includes("Transient=yes") ||
          !properties.some(
            (line) => /^Description=project-registry dev [^/]+\//.test(line) && line.endsWith(`/${unit}`),
          )
        )
          continue
      } catch {
        continue
      }
      await devLeaseCleanup({ runner: options.runner, unit })
      swept += 1
    }
  }
  const changed = removed > 0 || activated > 0
  if (!changed) return createResult({ changed: false, removed: 0, activated: 0, swept })
  const writeR = await options.tracking.write({ version: 1, leases: kept })
  if (!writeR.success) return writeR
  return createResult({ changed: true, removed, activated, swept })
}
